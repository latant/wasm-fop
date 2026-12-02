// Build the showcase site into site/dist:
//   - app.js/app.css: playground UI + Monaco editor (ESM build, only the XML language), bundled with esbuild
//   - editor.worker.js: Monaco's editor worker
//   - fop-worker.js + engine/fop.mjs + engine/fop.js.wasm: the wasm-fop engine, run in a module Web Worker
//   - examples/: the repository's examples (+ manifest.json) loadable from the UI
// Requires a built dist/ (npm run build). Usage: node scripts/build-site.js
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '..');
const src = path.join(root, 'site');
const out = path.join(src, 'dist');
const examples = path.join(root, 'examples');

for (const f of ['dist/fop.mjs', 'dist/fop.js.wasm']) {
  if (!fs.existsSync(path.join(root, f))) throw new Error(`${f} missing: run npm run build first`);
}

const walk = (d) => fs.readdirSync(d).sort().flatMap((f) => {
  const p = path.join(d, f);
  return fs.statSync(p).isDirectory() ? walk(p) : [p];
});
const rel = (p) => path.relative(examples, p).split(path.sep).join('/');

(async () => {
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(path.join(out, 'engine'), { recursive: true });

  // Monaco: editor.main.js minus all bundled languages and the LSP client, plus XML only.
  const monacoDir = fs.realpathSync(path.join(root, 'node_modules/monaco-editor'));
  const main = fs.readFileSync(path.join(monacoDir, 'esm/vs/editor/editor.main.js'), 'utf8');
  // absolute paths: monaco's package.json "exports" does not allow deep imports by package name
  const vs = path.join(monacoDir, 'esm/vs/').split(path.sep).join('/');
  const lite = main.split('\n')
    .filter((l) => !/languages\/|lsp|__src_languages/.test(l))
    .map((l) => l.replace(/(from |import )'\.\//, `$1'${vs}editor/`).replace(/(from |import )'\.\.\//, `$1'${vs}`))
    .concat([`import '${vs}languages/definitions/xml/register.js';`])
    .join('\n');
  const liteEntry = path.join(root, 'target', 'monaco-lite.js');
  fs.mkdirSync(path.dirname(liteEntry), { recursive: true });
  fs.writeFileSync(liteEntry, lite);

  const pdfjsDir = fs.realpathSync(path.join(root, 'node_modules/pdfjs-dist'));
  const common = { bundle: true, minify: true, format: 'esm', target: 'es2022', legalComments: 'none', logLevel: 'warning',
    loader: { '.ttf': 'file' }, nodePaths: [path.join(root, 'node_modules')] };
  await esbuild.build({ ...common, entryPoints: { app: path.join(src, 'src/app.js') }, outdir: out,
    alias: { 'monaco-lite': liteEntry, 'pdfjs-lite': path.join(pdfjsDir, 'build/pdf.min.mjs') } });
  // pdf.js (preview): worker + data files it loads on demand
  fs.mkdirSync(path.join(out, 'pdfjs'), { recursive: true });
  fs.copyFileSync(path.join(pdfjsDir, 'build/pdf.worker.min.mjs'), path.join(out, 'pdfjs/pdf.worker.min.mjs'));
  for (const d of ['standard_fonts', 'cmaps', 'wasm', 'iccs']) {
    if (fs.existsSync(path.join(pdfjsDir, d))) fs.cpSync(path.join(pdfjsDir, d), path.join(out, 'pdfjs', d), { recursive: true });
  }
  await esbuild.build({ ...common, entryPoints: { 'editor.worker': path.join(monacoDir, 'esm/vs/editor/editor.worker.js') }, outdir: out });

  // static pages and the engine worker (not bundled: it imports the engine module as-is)
  for (const f of ['index.html', 'docs.html', 'src/fop-worker.js', 'src/style.css', 'src/favicon.svg']) {
    fs.copyFileSync(path.join(src, f), path.join(out, path.basename(f)));
  }
  fs.copyFileSync(path.join(root, 'dist/fop.mjs'), path.join(out, 'engine/fop.mjs'));
  fs.copyFileSync(path.join(root, 'dist/fop.js.wasm'), path.join(out, 'engine/fop.js.wasm'));

  // examples + manifest. Shared resources loaded with every example: the config, root-level fonts and the
  // images the examples reference (XSLT sources, READMEs etc. are left out).
  const isResource = (r) => r === 'config.xconf' || /^[^/]+\.(ttf|otf)$/i.test(r) || r.startsWith('graphics/');
  const files = walk(examples).filter((f) => !f.endsWith('.pdf') && !path.basename(f).startsWith('.'));
  for (const f of files.filter((f) => f.endsWith('.fo') || isResource(rel(f)))) {
    const dst = path.join(out, 'examples', rel(f));
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(f, dst);
  }
  const documents = files.filter((f) => f.endsWith('.fo')).map((f) => {
    const r = rel(f);
    const group = r.includes('/') ? r.split('/')[0] : 'misc';
    return { path: r, group, name: path.basename(r, '.fo') };
  });
  const resources = files.map(rel).filter(isResource).map((r) => ({ path: r, size: fs.statSync(path.join(examples, r)).size }));
  fs.writeFileSync(path.join(out, 'examples/manifest.json'), JSON.stringify({ documents, resources }, null, 1));

  const size = (f) => (fs.statSync(path.join(out, f)).size / 1e6).toFixed(2) + ' MB';
  console.log(`site/dist: app.js ${size('app.js')}, app.css ${size('app.css')}, editor.worker.js ${size('editor.worker.js')}, ` +
    `engine ${size('engine/fop.js.wasm')}, ${documents.length} example documents, ${resources.length} resources`);
})().catch((e) => { console.error(e); process.exitCode = 1; });
