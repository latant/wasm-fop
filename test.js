// Wasm harness. Mirrors FopJavaMain: files under examples/ are registered as file:///<path relative to examples/>,
// every *.fo is rendered to *-js.pdf. Usage: node test.js [filter]
const { readFileSync, writeFileSync, readdirSync, statSync } = require('fs');
const path = require('path');
const FOP = require('./dist/fop.js');

const root = 'examples';
const walk = d => readdirSync(d).sort().flatMap(f => {
  const p = path.join(d, f);
  return statSync(p).isDirectory() ? walk(p) : [p];
});
const uri = p => 'file:///' + path.relative(root, p).split(path.sep).join('/');

(async () => {
  const fop = await FOP();
  const files = walk(root).filter(f => !f.endsWith('.pdf'));
  for (const f of files) fop.setFile(uri(f), new Uint8Array(readFileSync(f)));
  const only = process.argv[2];
  let failed = 0;
  for (const f of files.filter(f => f.endsWith('.fo') && (!only || f.includes(only)))) {
    const t = Date.now();
    try {
      writeFileSync(f.replace(/\.fo$/, '-js.pdf'), fop.transform({ input: uri(f), config: 'file:///config.xconf' }));
      console.log(`OK   ${f} ${Date.now() - t}ms`);
    } catch (e) {
      failed++;
      console.log(`FAIL ${f}: ${e && e.message}`);
    }
  }
  process.exitCode = failed ? 1 : 0;
})().catch(e => { console.error(e); process.exitCode = 1; });
