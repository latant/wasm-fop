// Build: Maven + GraalVM Web Image, then wrap the generated loader into dist/fop.js (CommonJS async factory).
// Replaces the manual post-build edit of fop.js. Usage: node build.js [--skip-native]
const { spawnSync } = require('child_process');
const { readFileSync, writeFileSync, copyFileSync, mkdirSync, rmSync, existsSync } = require('fs');

function run(cmd, args) {
  console.log(`$ ${cmd} ${args.join(' ')}`);
  const t = Date.now();
  const r = spawnSync(cmd, args, { stdio: 'inherit' });
  console.log(`exited ${r.status} in ${Date.now() - t} ms`);
  if (r.status !== 0) process.exit(1);
}

if (!process.argv.includes('--skip-native')) {
  // MVN overrides the Maven wrapper (e.g. MVN=mvn on CI runners that have Maven, so nothing is downloaded)
  run(process.env.MVN || (process.platform === 'win32' ? 'mvnw.cmd' : './mvnw'), ['-q', 'clean', 'package', 'native:compile',
    'dependency:build-classpath', '-Dmdep.outputFile=target/cp.txt']);
  // ~1.5 GB text form; keep with KEEP_WAT=1 to map wasm-function[N] in stack traces (scripts/wasm-trace.js)
  if (!process.env.KEEP_WAT) rmSync('target/fop.js.wat', { force: true });
}

// GraalVM emits a script that boots the VM with process.argv on load. We cut that bootstrap block off and
// wrap everything in a factory so the callbacks registered by FopMain land in closure-local variables.
let raw = readFileSync('target/fop.js', 'utf8').replace(/^'use strict';\n/, '');
const bootstrap = raw.lastIndexOf('\n(function() {\n/*');
if (bootstrap < 0 || !raw.slice(bootstrap).includes('GraalVM.run(load_cmd_args()')) {
  throw new Error('GraalVM loader layout changed: bootstrap block not found, update build.js');
}
raw = raw.slice(0, bootstrap);

// The loader always fetches config.wasm_path. Let callers pass the wasm themselves (bytes or a compiled
// WebAssembly.Module, option `wasm`): no fetch, and a new instance can start without any network access.
const loadWasm = 'const wasmPath = config.wasm_path || runtime.getCurrentFile() + ".wasm";\n    const file = await runtime.fetchData(wasmPath);\n    const result = await WebAssembly.instantiate(file, wasmImports);';
if (!raw.includes(loadWasm)) throw new Error('GraalVM loader layout changed: wasm loading not found, update build.js');
raw = raw.replace(loadWasm, `const source = config.wasm_source;
    let result;
    if (source instanceof WebAssembly.Module) {
      result = { instance: await WebAssembly.instantiate(source, wasmImports) };
    } else if (source !== undefined) {
      result = await WebAssembly.instantiate(source, wasmImports);
    } else {
      const wasmPath = config.wasm_path || runtime.getCurrentFile() + ".wasm";
      // Browsers: compile while downloading (and let the browser cache compiled code). Node reads a file path.
      const isNode = typeof process !== 'undefined' && !!(process.versions && process.versions.node);
      if (!isNode && typeof fetch === 'function' && typeof WebAssembly.instantiateStreaming === 'function') {
        const response = await fetch(wasmPath);
        if (!response.ok) throw new Error(\`could not load \${wasmPath}: HTTP \${response.status}\`);
        try {
          result = await WebAssembly.instantiateStreaming(response.clone(), wasmImports);
        } catch (e) {
          if (!(e instanceof TypeError)) throw e; // a server that does not send application/wasm
          result = await WebAssembly.instantiate(await response.arrayBuffer(), wasmImports);
        }
      } else if (isNode && typeof process.getBuiltinModule === 'function') {
        // Node reads the file itself: the loader's own Node path uses require(), which ES modules don't have
        // (it would fall back to fetch(), which can't read file: URLs). getBuiltinModule: no import bundlers follow.
        const fs = process.getBuiltinModule('fs/promises');
        const file = await fs.readFile(String(wasmPath).startsWith('file:') ? new URL(wasmPath) : wasmPath);
        result = await WebAssembly.instantiate(file, wasmImports);
      } else {
        result = await WebAssembly.instantiate(await runtime.fetchData(wasmPath), wasmImports);
      }
    }`);

// One factory body, emitted as CommonJS (Node) and as an ES module (browsers, bundlers).
const factory = (defaultWasmPath) => `
/** Error thrown by wasm-fop. type/causes describe the Java exception chain; events are FOP's warnings/errors. */
class FopError extends Error {
  constructor(message, details = {}) {
    super(message, details.cause !== undefined ? { cause: details.cause } : undefined);
    this.name = 'FopError';
    this.type = details.type ?? null;          // most specific Java exception class
    this.line = details.line > 0 ? details.line : null;
    this.column = details.column > 0 ? details.column : null;
    this.causes = details.causes ?? [];        // [{ type, message }], outermost first
    this.events = details.events ?? [];        // [{ severity, id, message, cause }]
  }
}

async function createFop(options = {}) {
let FOP_RESULT, FOP_ERROR, FOP_EVENTS, FOP_FILE_SETTER, FOP_FILE_REMOVER, FOP_FILES_CLEARER, FOP_TRANSFORMER,
  FOP_LOG_LEVEL_SETTER;
` + raw + `
const config = new GraalVM.Config();
// default path only when no bytes/module are given (inside a blob: worker import.meta.url can't resolve it)
const wasmPath = options.wasmPath ?? (options.wasm === undefined ? ${defaultWasmPath} : undefined);
if (wasmPath) config.wasm_path = String(wasmPath);
if (options.wasm !== undefined) {
  const w = options.wasm;
  if (!(w instanceof WebAssembly.Module || w instanceof ArrayBuffer || ArrayBuffer.isView(w))) {
    throw new TypeError('createFop: options.wasm must be a WebAssembly.Module, an ArrayBuffer or a typed array');
  }
  config.wasm_source = w;
}
const vm = await GraalVM.run([], config);

// Bytes cross the boundary as Latin-1 strings (1 char = 1 byte). Do NOT use TextDecoder('iso-8859-1'):
// per the WHATWG Encoding spec that label means windows-1252 and corrupts bytes 0x80-0x9F.
function bytesToLatin1(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return s;
}
function latin1ToBytes(s) {
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** Call into Java; Java reports failures via FOP_ERROR (JSON), anything else (wasm trap, OOM) is wrapped. */
function call(what, fn, events = []) {
  FOP_ERROR = undefined;
  try {
    fn();
  } catch (e) {
    throw new FopError(\`\${what} failed: internal error: \${e && e.message || e}\`, { cause: e, events });
  }
  if (FOP_ERROR !== undefined) {
    const info = JSON.parse(FOP_ERROR);
    FOP_ERROR = undefined;
    throw new FopError(info.message, { ...info, events });
  }
}
const requireString = (name, v) => {
  if (typeof v !== 'string' || v === '') throw new TypeError(\`\${name} must be a non-empty string (a URI like file:///doc.fo)\`);
};
// 'doc.fo' and '/img/a.png' mean file:///doc.fo and file:///img/a.png (the default config's base is file:///)
const toUri = (name, v) => {
  requireString(name, v);
  return /^[a-z][a-z0-9+.-]*:/i.test(v) ? v : 'file:///' + v.replace(/^\\/+/, '');
};
const toBytes = (data) => {
  if (data instanceof Uint8Array) return data;
  if (typeof data === 'string') return new TextEncoder().encode(data);
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  throw new TypeError('data must be a Uint8Array, an ArrayBuffer, a typed array or a string (stored as UTF-8)');
};
// Used when transform() gets no config: resources under file:///, no system fonts (only the 14 standard PDF fonts
// unless you configure your own), compressed streams (FOP's default) and no sRGB output intent.
const DEFAULT_CONFIG_URI = 'file:///.wasm-fop/default.xconf';
const DEFAULT_CONFIG = '<?xml version="1.0"?><fop version="1.0"><base>file:///</base><font-base>file:///</font-base>' +
  '<use-cache>false</use-cache><renderers><renderer mime="application/pdf">' +
  '<disable-srgb-colorspace>true</disable-srgb-colorspace>' +
  '</renderer></renderers></fop>';

const fop = {
  vm,
  FopError,
  /**
   * Register a resource (FO input, config, font, image) under a URI, e.g. file:///graphics/logo.png
   * (or 'graphics/logo.png'). data: Uint8Array, ArrayBuffer, typed array, or a string (stored as UTF-8).
   */
  setFile(uri, data) {
    const u = toUri('uri', uri);
    const bytes = toBytes(data);
    call('setFile', () => FOP_FILE_SETTER({ name: u, content: bytesToLatin1(bytes) }));
  },
  removeFile(uri) { const u = toUri('uri', uri); call('removeFile', () => FOP_FILE_REMOVER(u)); },
  clearFiles() { call('clearFiles', () => FOP_FILES_CLEARER()); },
  /** Java-side console logging: 'off' (default), 'error', 'warn', 'info', 'debug' (also prints stack traces). */
  setLogLevel(level) { requireString('level', level); call('setLogLevel', () => FOP_LOG_LEVEL_SETTER(level)); },
  /**
   * Render to PDF. opts = { input, config?, onEvent?, failOnError? }.
   *  input/config: URIs registered with setFile. Without config, a built-in default is used (see DEFAULT_CONFIG).
   *  onEvent(event): called for each FOP warning/error ({ severity: 'WARN'|'ERROR'|'FATAL', id, message, line, column, cause }).
   *  failOnError: throw a FopError if FOP reported any ERROR/FATAL event (e.g. a missing image) instead of
   *               returning a PDF that silently lacks that content.
   * Returns the PDF as Uint8Array; throws FopError on failure.
   */
  transform(opts) {
    if (opts === null || typeof opts !== 'object') throw new TypeError('transform expects { input, config? }');
    const { onEvent, failOnError = false } = opts;
    const input = toUri('input', opts.input);
    let configUri;
    if (opts.config === undefined) {
      configUri = DEFAULT_CONFIG_URI;
      call('setFile', () => FOP_FILE_SETTER({ name: configUri, content: DEFAULT_CONFIG }));
    } else {
      configUri = toUri('config', opts.config);
    }
    FOP_RESULT = undefined;
    FOP_EVENTS = undefined;
    let error;
    try {
      call('transform', () => FOP_TRANSFORMER({ input, config: configUri }));
    } catch (e) {
      error = e;
    }
    const events = FOP_EVENTS !== undefined ? JSON.parse(FOP_EVENTS) : [];
    const result = FOP_RESULT;
    FOP_RESULT = FOP_EVENTS = undefined;
    if (typeof onEvent === 'function') for (const ev of events) onEvent(ev);
    if (error) { error.events = events; throw error; }
    const errors = events.filter((ev) => ev.severity === 'ERROR' || ev.severity === 'FATAL');
    if (failOnError && errors.length) {
      throw new FopError(errors.map((ev) => ev.message).join('\\n'), { type: 'event:' + errors[0].id, line: errors[0].line, column: errors[0].column, events });
    }
    if (typeof result !== 'string') throw new FopError('transform produced no output', { events });
    return latin1ToBytes(result);
  },
};
if (options.logLevel) fop.setLogLevel(options.logLevel);
return fop;
}
`;

mkdirSync('dist', { recursive: true });
// Node: the loader finds <this file>.wasm via __filename. Browser: wasm URL relative to the module (import.meta.url),
// because document.currentScript is gone by the time the async factory runs.
writeFileSync('dist/fop.js', "'use strict';\n" + factory('undefined') + 'module.exports = createFop;\nmodule.exports.createFop = createFop;\nmodule.exports.default = createFop;\nmodule.exports.FopError = FopError;\n');
writeFileSync('dist/fop.mjs', factory("new URL('./fop.js.wasm', import.meta.url).href") + 'export default createFop;\nexport { createFop, FopError };\n');
// Binaryen's optimizer on the Web Image output: about 11% smaller (brotli 7.0 -> 6.1 MB), 10-20% faster renders,
// about 200 MB less memory in Node after many renders, identical PDFs. Explicit feature list (what Web Image emits), so a newer Binaryen can't introduce wasm features
// that browsers don't support yet. Skipped for KEEP_WAT=1 (scripts/wasm-trace.js maps function indices through the
// unoptimized .wat) and with WASM_OPT=0.
const WASM_FEATURES = ['gc', 'reference-types', 'exception-handling', 'bulk-memory', 'nontrapping-float-to-int',
  'sign-ext', 'mutable-globals', 'multivalue'];
if (process.env.KEEP_WAT || process.env.WASM_OPT === '0') {
  console.log('wasm-opt skipped (KEEP_WAT or WASM_OPT=0): dist/fop.js.wasm is the unoptimized Web Image output');
  copyFileSync('target/fop.js.wasm', 'dist/fop.js.wasm'); // loader resolves <script>.wasm next to itself
} else {
  // -ocimfs 1000: don't inline large single-caller functions. Binaryen otherwise merges the image-heap setup chunks
  // (-H:ImageHeapObjectsPerFunction) back into one huge function: +130 MB after loading in Node.
  run(process.platform === 'win32' ? 'wasm-opt.exe' : 'wasm-opt', ['-O2', '-ocimfs', '1000', ...WASM_FEATURES.map((f) => `--enable-${f}`),
    'target/fop.js.wasm', '-o', 'dist/fop.js.wasm']);
}
console.log('wrote dist/fop.js (CommonJS), dist/fop.mjs (ES module), dist/fop.js.wasm');
