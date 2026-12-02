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
  run('./mvnw', ['-q', 'clean', 'package', 'native:compile',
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

// One factory body, emitted as CommonJS (Node) and as an ES module (browsers, bundlers).
const factory = (defaultWasmPath) => `
async function createFop(options = {}) {
let FOP_RESULT, FOP_FILE_SETTER, FOP_FILE_REMOVER, FOP_FILES_CLEARER, FOP_TRANSFORMER;
` + raw + `
const config = new GraalVM.Config();
const wasmPath = options.wasmPath ?? ${defaultWasmPath};
if (wasmPath) config.wasm_path = String(wasmPath);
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

return {
  vm,
  /** Register a resource (FO input, config, font, image) under a URI, e.g. file:///graphics/logo.png */
  setFile(uri, bytes) { FOP_FILE_SETTER({ name: uri, content: bytesToLatin1(bytes) }); },
  removeFile(uri) { FOP_FILE_REMOVER(uri); },
  clearFiles() { FOP_FILES_CLEARER(); },
  /** Render. opts = { input: uri of .fo, config: uri of fop.xconf }. Returns the PDF as Uint8Array. */
  transform(opts) {
    FOP_RESULT = undefined;
    FOP_TRANSFORMER(opts);
    const result = FOP_RESULT;
    FOP_RESULT = undefined;
    if (typeof result !== 'string') throw new Error('FOP transform failed (see stderr for the Java stack trace)');
    return latin1ToBytes(result);
  },
};
};
`;

mkdirSync('dist', { recursive: true });
// Node: the loader finds <this file>.wasm via __filename. Browser: wasm URL relative to the module (import.meta.url),
// because document.currentScript is gone by the time the async factory runs.
writeFileSync('dist/fop.js', "'use strict';\n" + factory('undefined') + 'module.exports = createFop;\n');
writeFileSync('dist/fop.mjs', factory("new URL('./fop.js.wasm', import.meta.url).href") + 'export default createFop;\n');
copyFileSync('target/fop.js.wasm', 'dist/fop.js.wasm'); // loader resolves <script>.wasm next to itself
console.log('wrote dist/fop.js (CommonJS), dist/fop.mjs (ES module), dist/fop.js.wasm');
