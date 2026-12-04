// Every example document, rewritten with wasm-fop/template, must give the same PDF as the original .fo file.
// For each examples/**/*.fo (parsed by scripts/FoToJson.java, so entities and CDATA resolve as FOP sees them):
//   jsx: a JSX module (compiled by esbuild, jsxImportSource wasm-fop). Text and attribute values are exact string
//        expressions, compound properties are objects (keep-together={{ 'within-page': … }}), fo:block goes
//        through a component with prop spreads, and the standard fo:/fox:/SVG namespace declarations are left out
//        (the runtime adds them).
//   tpl: an fo`` module. Every attribute value and text is an interpolated string (escaped by the tag), every
//        element is a nested fo`` inside an array, and fo:root has no namespace declarations (render() adds them).
// Each is rendered under the original file's URI, next to it as X-jsx.pdf / X-tpl.pdf. Checks here: the PDF bytes
// equal X-js.pdf (the original .fo through the same engine; timestamps and /ID normalized). verify.sh then
// pixel-compares both against the JVM with scripts/compare.sh (W=jsx, W=tpl).
// Run after test.js (needs the X-js.pdf files):   node scripts/template-examples.js [filter]
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const examples = path.join(root, 'examples');
const work = path.join(root, 'target/template-examples');
const template = path.join(root, 'npm/src/template.js');
const FO_NS = 'http://www.w3.org/1999/XSL/Format';
const FOX_NS = 'http://xmlgraphics.apache.org/fop/extensions';
const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

const walk = (d) => fs.readdirSync(d).sort().flatMap((f) => {
  const p = path.join(d, f);
  return fs.statSync(p).isDirectory() ? walk(p) : [p];
});
const uri = (p) => 'file:///' + path.relative(examples, p).split(path.sep).join('/');
const lit = (s) => JSON.stringify(s); // a JS string literal with exactly this content

// declarations the runtime writes itself: leave them out so that path is exercised
function implicitNamespaces(node) {
  const drop = node.n === 'fo:root' ? { 'xmlns:fo': FO_NS, 'xmlns:fox': FOX_NS }
    : node.n === 'svg' ? { xmlns: SVG_NS, 'xmlns:xlink': XLINK_NS } : {};
  return node.a.filter(([k, v]) => drop[k] !== v);
}

// ---- JSX ----
function jsxAttributes(node) {
  const attrs = implicitNamespaces(node);
  const plain = new Set(attrs.filter(([k]) => !k.includes('.')).map(([k]) => k));
  const out = [];
  const compound = new Map(); // base -> [[component, value]]
  const spread = [];
  for (const [k, v] of attrs) {
    if (!k.includes('.')) { out.push(`${k}={${lit(v)}}`); continue; }
    const [base, ...rest] = k.split('.');
    if (plain.has(base)) spread.push([k, v]); // base given too: a spread keeps both
    else { if (!compound.has(base)) compound.set(base, []); compound.get(base).push([rest.join('.'), v]); }
  }
  for (const [base, comps] of compound) out.push(`${base}={{ ${comps.map(([c, v]) => `${lit(c)}: ${lit(v)}`).join(', ')} }}`);
  if (spread.length) out.push(`{...{ ${spread.map(([k, v]) => `${lit(k)}: ${lit(v)}`).join(', ')} }}`);
  return out;
}

function jsx(node, depth = 0) {
  if (typeof node === 'string') return `{${lit(node)}}`;
  if (!/^[a-z][\w-]*(:[\w-]+)?$/.test(node.n)) throw new Error(`element name not usable as a JSX intrinsic: ${node.n}`);
  const children = node.c.map((c) => jsx(c, depth + 1)).join('');
  if (node.n === 'fo:block') {
    // through a component: all attributes (dotted names as they are) as one spread object
    const props = implicitNamespaces(node).map(([k, v]) => `${lit(k)}: ${lit(v)}`).join(', ');
    return children ? `<Block {...{ ${props} }}>${children}</Block>` : `<Block {...{ ${props} }}/>`;
  }
  const attrs = jsxAttributes(node);
  const open = [node.n, ...attrs].join(' ');
  return children ? `<${open}>${children}</${node.n}>` : `<${open}/>`;
}

// ---- fo`` ----
function tpl(node) {
  if (typeof node === 'string') return lit(node);
  const attrs = (node.n === 'fo:root' ? implicitNamespaces(node) : node.a).map(([k, v]) => ` ${k}="\${${lit(v)}}"`).join('');
  if (!node.c.length) return `fo\`<${node.n}${attrs}/>\``;
  return `fo\`<${node.n}${attrs}>\${[${node.c.map(tpl).join(', ')}]}</${node.n}>\``;
}

// PDF bytes with the creation date and the document /ID normalized (as scripts/compare.sh does)
const normalize = (buf) => buf.toString('latin1')
  .replace(/\((D:\d{14}[^)]*)\)/g, '(D:0)')
  .replace(/<(dc:date|xmp:CreateDate|xmp:ModifyDate|xmp:MetadataDate)>[^<]*</g, '<$1><')
  .replace(/\/ID \[<[0-9A-F]+> <[0-9A-F]+>\]/g, '/ID []');

(async () => {
  const only = process.argv[2];
  const files = walk(examples).filter((f) => !f.endsWith('.pdf'));
  const fos = files.filter((f) => f.endsWith('.fo') && (!only || f.includes(only)));
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });

  const java = path.join(process.env.JAVA_HOME || '', 'bin', process.platform === 'win32' ? 'java.exe' : 'java');
  const trees = JSON.parse(execFileSync(java, [path.join(__dirname, 'FoToJson.java'), ...fos], { encoding: 'utf8', maxBuffer: 1 << 28 }));

  // generate: one JSX and one fo`` module per example, plus an index of each
  const jsxIndex = [];
  const tplIndex = [];
  fos.forEach((f, i) => {
    const tree = trees[f];
    fs.writeFileSync(path.join(work, `doc${i}.jsx`), `// ${path.relative(root, f)}
const Block = ({ children, ...props }) => <fo:block {...props}>{children}</fo:block>;
export default ${jsx(tree)};
`);
    fs.writeFileSync(path.join(work, `doc${i}.tpl.mjs`), `// ${path.relative(root, f)}
import { fo } from ${lit(template)};
export default ${tpl(tree)};
`);
    jsxIndex.push(`import d${i} from './doc${i}.jsx';`);
    tplIndex.push(`import d${i} from './doc${i}.tpl.mjs';`);
  });
  const list = fos.map((_, i) => `d${i}`).join(', ');
  fs.writeFileSync(path.join(work, 'jsx-index.jsx'), `${jsxIndex.join('\n')}\nexport default [${list}];\n`);
  fs.writeFileSync(path.join(work, 'tpl-index.mjs'), `${tplIndex.join('\n')}\nexport default [${list}];\n`);
  // JSX: compiled the way an app would compile it; the runtime is the package source (npm/src)
  await esbuild.build({
    entryPoints: [path.join(work, 'jsx-index.jsx')], outfile: path.join(work, 'jsx-bundle.mjs'), bundle: true, format: 'esm',
    platform: 'node', jsx: 'automatic', jsxImportSource: 'wasm-fop', logLevel: 'warning',
    alias: { 'wasm-fop/jsx-runtime': path.join(root, 'npm/src/jsx-runtime.js') },
  });

  const { render } = await import(template);
  const variants = {
    jsx: (await import(path.join(work, 'jsx-bundle.mjs'))).default,
    tpl: (await import(path.join(work, 'tpl-index.mjs'))).default,
  };

  const fop = await require(path.join(root, 'dist/fop.js'))();
  for (const f of files) fop.setFile(uri(f), new Uint8Array(fs.readFileSync(f)));
  let failed = 0;
  for (const [name, docs] of Object.entries(variants)) {
    let same = 0;
    const differ = [];
    for (const [i, f] of fos.entries()) {
      try {
        const xml = render(docs[i]);
        fs.writeFileSync(path.join(work, `doc${i}.${name}.fo`), xml);
        fop.setFile(uri(f), xml);              // same URI as the original: same base for relative resources
        const pdf = Buffer.from(fop.transform({ input: uri(f), config: 'file:///config.xconf' }));
        fs.writeFileSync(f.replace(/\.fo$/, `-${name}.pdf`), pdf);
        const js = f.replace(/\.fo$/, '-js.pdf');
        if (!fs.existsSync(js)) throw new Error(`${path.relative(root, js)} missing: run node test.js first`);
        if (normalize(pdf) === normalize(fs.readFileSync(js))) same++;
        else differ.push(path.relative(examples, f));
      } catch (e) {
        failed++;
        console.log(`FAIL [${name}] ${path.relative(root, f)}: ${e && e.message}`);
      } finally {
        fop.setFile(uri(f), new Uint8Array(fs.readFileSync(f)));
      }
    }
    if (differ.length) { failed++; console.log(`FAIL [${name}] PDF bytes differ from the plain .fo render: ${differ.join(', ')}`); }
    console.log(`[${name}] ${same}/${fos.length} examples: PDF identical to the plain .fo render (sources in ${path.relative(root, work)})`);
  }
  process.exitCode = failed ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
