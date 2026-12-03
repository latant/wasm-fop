// Tests the packed npm package (target/npm/wasm-fop-<version>.tgz) the way users get it: installed into a fresh
// project, nothing from this repository on the path.
//  1. Node: require('wasm-fop') and import 'wasm-fop' render a PDF, FopError is exported, default config works
//  2. TypeScript: the bundled types compile for ESM and CommonJS consumers (strict, node16 resolution)
//  3. Browsers (Chromium, Firefox, WebKit): the package's fop.mjs imported straight from a static server, as from a
//     CDN (wasm found next to the module), on the page and in a module Web Worker
//  4. Vite production build of an app that imports 'wasm-fop' (the wasm must be emitted and found)
// Run after node scripts/build-npm.js:   node scripts/npm-test.js [chromium firefox webkit]
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { serve } = require('./serve-static');

const root = path.resolve(__dirname, '..');
const version = JSON.parse(fs.readFileSync(path.join(root, 'npm/package.json'), 'utf8')).version;
const tarball = path.join(root, `target/npm/wasm-fop-${version}.tgz`);
if (!fs.existsSync(tarball)) throw new Error(`${tarball} missing: run node scripts/build-npm.js`);
const bin = (name) => path.join(root, 'node_modules/.bin', name);

const FO = `<?xml version="1.0"?>
<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format">
  <fo:layout-master-set><fo:simple-page-master master-name="p" page-width="10cm" page-height="5cm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>
  <fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body"><fo:block font-family="Helvetica">Hello from the npm package</fo:block></fo:flow></fo:page-sequence>
</fo:root>`;

function step(name, fn) {
  return Promise.resolve().then(fn).then(
    (detail) => { console.log(`npm/${name}: ok${detail ? ` (${detail})` : ''}`); return true; },
    (e) => { console.log(`npm/${name}: FAIL ${[e.message, e.stdout, e.stderr].filter(Boolean).join('\n').split('\n').slice(0, 12).join('\n  ')}`); return false; });
}

(async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wasm-fop-npm-'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'consumer', private: true, version: '1.0.0' }));
  execFileSync('npm', ['install', '--no-audit', '--no-fund', '--silent', tarball], { cwd: dir, stdio: 'inherit' });
  fs.writeFileSync(path.join(dir, 'doc.fo'), FO);
  const results = [];

  // 1. Node
  results.push(await step('node-cjs', () => {
    fs.writeFileSync(path.join(dir, 'cjs.cjs'), `
      const createFop = require('wasm-fop');
      const { FopError } = require('wasm-fop');
      if (typeof createFop.createFop !== 'function' || createFop.default !== createFop || typeof FopError !== 'function') throw new Error('CommonJS exports');
      (async () => {
        const fop = await createFop();
        fop.setFile('doc.fo', require('fs').readFileSync('doc.fo', 'utf8'));
        const pdf = fop.transform({ input: 'doc.fo' });
        if (new TextDecoder().decode(pdf.subarray(0, 5)) !== '%PDF-') throw new Error('not a PDF');
        try { fop.transform({ input: 'missing.fo' }); throw new Error('no error'); } catch (e) { if (!(e instanceof FopError)) throw e; }
        console.log(pdf.length);
      })().catch((e) => { console.error(e); process.exit(1); });`);
    return `${execFileSync(process.execPath, ['cjs.cjs'], { cwd: dir, encoding: 'utf8' }).trim()} bytes`;
  }));
  results.push(await step('node-esm', () => {
    fs.writeFileSync(path.join(dir, 'esm.mjs'), `
      import createFop, { FopError, createFop as named } from 'wasm-fop';
      import { readFileSync } from 'node:fs';
      if (named !== createFop || typeof FopError !== 'function') throw new Error('ESM exports');
      const fop = await createFop({ wasm: readFileSync(new URL(import.meta.resolve('wasm-fop/fop.js.wasm'))) });
      fop.setFile('doc.fo', readFileSync('doc.fo'));
      const pdf = fop.transform({ input: 'doc.fo' });
      if (new TextDecoder().decode(pdf.subarray(0, 5)) !== '%PDF-') throw new Error('not a PDF');
      console.log(pdf.length);`);
    return `${execFileSync(process.execPath, ['esm.mjs'], { cwd: dir, encoding: 'utf8' }).trim()} bytes, wasm passed as bytes`;
  }));

  // 2. TypeScript
  results.push(await step('types', () => {
    const ts = (file, src) => fs.writeFileSync(path.join(dir, file), src);
    ts('esm.mts', `import createFop, { FopError, type Fop, type FopEvent } from 'wasm-fop';
      const fop: Fop = await createFop({ logLevel: 'off' });
      fop.setFile('a.fo', 'x'); fop.setFile('b.png', new Uint8Array(1));
      const pdf: Uint8Array = fop.transform({ input: 'a.fo', onEvent: (e: FopEvent) => e.severity, failOnError: true });
      const err = new Error() as unknown; if (err instanceof FopError) { const l: number | null = err.line; }
      // @ts-expect-error input is required
      fop.transform({});
      export { pdf };`);
    ts('cjs.cts', `import createFop = require('wasm-fop');
      const p: Promise<createFop.Fop> = createFop();
      const e: typeof createFop.FopError = createFop.FopError;
      export = { p, e };`);
    ts('tsconfig.json', JSON.stringify({ compilerOptions: { strict: true, noEmit: true, module: 'node16', moduleResolution: 'node16', target: 'es2022', skipLibCheck: false, types: [] }, files: ['esm.mts', 'cjs.cts'] }));
    execFileSync(bin('tsc'), ['-p', dir], { cwd: dir, encoding: 'utf8' });
    return 'ESM + CommonJS, strict';
  }));

  // 3 + 4. Browsers: CDN-style (package files served statically) and a Vite production build
  fs.mkdirSync(path.join(dir, 'cdn'));
  fs.writeFileSync(path.join(dir, 'cdn/index.html'), `<!doctype html><script type="module">
    import createFop from '/node_modules/wasm-fop/dist/fop.mjs';
    const fo = await (await fetch('/doc.fo')).text();
    const fop = await createFop();
    fop.setFile('doc.fo', fo);
    const page = fop.transform({ input: 'doc.fo' }).length;
    const worker = new Worker('/cdn/worker.js', { type: 'module' });
    const inWorker = await new Promise((resolve) => { worker.onmessage = (e) => resolve(e.data); worker.postMessage(fo); });
    window.__result = { page, inWorker };
  </script>`);
  fs.writeFileSync(path.join(dir, 'cdn/worker.js'), `import createFop from '/node_modules/wasm-fop/dist/fop.mjs';
    const ready = createFop(); // handler first: messages that arrive while the engine loads must not be lost
    self.onmessage = async ({ data }) => { const fop = await ready; fop.setFile('doc.fo', data); self.postMessage(fop.transform({ input: 'doc.fo' }).length); };`);
  fs.mkdirSync(path.join(dir, 'vite-app'));
  fs.writeFileSync(path.join(dir, 'vite-app/index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
  fs.writeFileSync(path.join(dir, 'vite-app/main.js'), `import createFop from 'wasm-fop';
    import fo from '../doc.fo?raw';
    const fop = await createFop();
    fop.setFile('doc.fo', fo);
    window.__result = { page: fop.transform({ input: 'doc.fo' }).length };`);
  results.push(await step('vite-build', () => {
    execFileSync(bin('vite'), ['build', '--target', 'esnext', '--logLevel', 'error', '--outDir', path.join(dir, 'vite-dist'), '--base', './'],
      { cwd: path.join(dir, 'vite-app'), encoding: 'utf8', env: { ...process.env, NODE_PATH: path.join(dir, 'node_modules') } });
    const wasm = fs.readdirSync(path.join(dir, 'vite-dist/assets')).find((f) => f.endsWith('.wasm'));
    if (!wasm) throw new Error('no .wasm emitted');
    return `emitted assets/${wasm}`;
  }));

  const server = await serve(dir, 8099);
  const pw = require('playwright');
  const browsers = process.argv.slice(2).length ? process.argv.slice(2) : ['chromium', 'firefox', 'webkit'];
  for (const name of browsers) {
    results.push(await step(`browser-${name}`, async () => {
      const browser = await pw[name].launch();
      try {
        const out = [];
        for (const [label, url] of [['cdn-style', '/cdn/index.html'], ['vite', '/vite-dist/index.html']]) {
          const page = await browser.newPage();
          const errors = [];
          page.on('pageerror', (e) => errors.push(e.message));
          page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
          page.on('requestfailed', (r) => errors.push(`${r.url()}: ${r.failure()?.errorText}`));
          page.on('response', (r) => { if (r.status() >= 400) errors.push(`${r.status()} ${r.url()}`); });
          await page.goto(`http://127.0.0.1:8099${url}`);
          await page.waitForFunction(() => window.__result, null, { timeout: 120000 }).catch(() => {});
          const r = await page.evaluate(() => window.__result);
          if (!r || !(r.page > 1000) || (label === 'cdn-style' && !(r.inWorker > 1000))) throw new Error(`${label}: ${JSON.stringify(r)} ${errors.join(' | ')}`);
          out.push(label === 'cdn-style' ? 'cdn-style page + worker' : 'vite build');
          await page.close();
        }
        return out.join(', ');
      } finally {
        await browser.close();
      }
    }));
  }
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
  process.exitCode = results.every(Boolean) ? 0 : 1;
})();
