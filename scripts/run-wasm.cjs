// Like test.js, but loads target/fop.js and also registers each file without the "examples/" prefix,
// because the .fo files reference images as file:///graphics/... (same mapping as FopJavaMain).
const { readFileSync, writeFileSync, readdirSync, statSync } = require('fs');
const FOP = require('../target/fop.js');
const walk = d => readdirSync(d).flatMap(f => statSync(`${d}/${f}`).isDirectory() ? walk(`${d}/${f}`) : [`${d}/${f}`]);
(async () => {
  const fop = await FOP();
  const files = walk('examples').filter(f => !/-(js|jvm)\.pdf$/.test(f));
  for (const f of files) {
    const bytes = new Uint8Array(readFileSync(f));
    fop.setFile(`file:///${f}`, bytes);
    fop.setFile(`file:///${f.replace(/^examples\//, '')}`, bytes);
  }
  const only = process.argv[2];
  for (const f of files.filter(f => f.endsWith('.fo') && (!only || f.includes(only)))) {
    const out = f.replace(/\.fo$/, '-js.pdf');
    const t = Date.now();
    try {
      writeFileSync(out, fop.transform({ input: `file:///${f}`, config: 'file:///examples/config.xconf' }));
      console.log(`OK   ${f} ${Date.now() - t}ms`);
    } catch (e) { console.log(`FAIL ${f}: ${e && e.message}`); }
  }
})();
