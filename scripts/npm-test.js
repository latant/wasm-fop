// Tests the packed npm package (target/npm/wasm-fop-<version>.tgz) the way users get it: installed into a fresh
// project, nothing from this repository on the path.
//  1. Node: require('wasm-fop') and import 'wasm-fop' (default wasm load and wasm as bytes) render a PDF, FopError is exported, default config works
//  2. TypeScript: the bundled types compile for ESM and CommonJS consumers (strict, node16 resolution)
//  3. Browsers (Chromium, Firefox, WebKit): the package's fop.mjs imported straight from a static server, as from a
//     CDN (wasm found next to the module), on the page and in a module Web Worker; template.mjs with fo``
//  4. Vite production build of an app that imports 'wasm-fop' (the wasm must be emitted and found) and renders a JSX
//     document (jsxImportSource wasm-fop)
//  5. wasm-fop/template: a TSX invoice type-checks (strict; wrong element, attribute and value types are errors),
//     compiles with esbuild and with tsc, renders to a PDF in Node; fo`` from CommonJS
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
      const sizes = [];
      // default (wasm found next to fop.mjs, as in the README) and wasm passed as bytes
      for (const options of [undefined, { wasm: readFileSync(new URL(import.meta.resolve('wasm-fop/fop.js.wasm'))) }]) {
        const fop = await createFop(options);
        fop.setFile('doc.fo', readFileSync('doc.fo'));
        const pdf = fop.transform({ input: 'doc.fo' });
        if (new TextDecoder().decode(pdf.subarray(0, 5)) !== '%PDF-') throw new Error('not a PDF');
        sizes.push(pdf.length);
      }
      console.log(sizes.join(', '));`);
    return `${execFileSync(process.execPath, ['esm.mjs'], { cwd: dir, encoding: 'utf8' }).trim()} bytes, default load + wasm passed as bytes`;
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

  // 5. Templates (JSX and fo``)
  results.push(await step('template', () => {
    const w = (file, src) => fs.writeFileSync(path.join(dir, file), src);
    w('invoice.tsx', `import createFop from 'wasm-fop';
      import { render, fo, type FoChild } from 'wasm-fop/template';
      type Line = { name: string; qty: number; price: number };
      const Cell = ({ children, align }: { children: FoChild; align?: 'start' | 'end' }) =>
        <fo:table-cell padding="2pt" border-bottom="0.5pt solid #ccc"><fo:block text-align={align}>{children}</fo:block></fo:table-cell>;
      const Invoice = ({ no, lines }: { no: string; lines: Line[] }) => (
        <fo:root>
          <fo:layout-master-set>
            <fo:simple-page-master master-name="A4" page-width="210mm" page-height="297mm" margin="2cm">
              <fo:region-body margin-bottom="1cm"/><fo:region-after extent="1cm"/>
            </fo:simple-page-master>
          </fo:layout-master-set>
          <fo:page-sequence master-reference="A4">
            <fo:static-content flow-name="xsl-region-after">
              <fo:block text-align="end" font-size="8pt">Page <fo:page-number/> of <fo:page-number-citation ref-id="end"/></fo:block>
            </fo:static-content>
            <fo:flow flow-name="xsl-region-body" font-family="Helvetica" font-size="10pt">
              <fo:block font-size="18pt" space-after="6pt" fox:alt-text="Invoice title">Invoice {no}</fo:block>
              <fo:table width="100%" table-layout="fixed">
                <fo:table-column column-width="proportional-column-width(3)"/><fo:table-column column-width="proportional-column-width(1)"/>
                <fo:table-header><fo:table-row font-weight="bold"><Cell>Item</Cell><Cell align="end">Total</Cell></fo:table-row></fo:table-header>
                <fo:table-body>
                  {lines.map((l) => <fo:table-row key={l.name} keep-together={{ 'within-page': 'always' }}>
                    <Cell>{l.name}</Cell><Cell align="end">{(l.qty * l.price).toFixed(2)}</Cell></fo:table-row>)}
                </fo:table-body>
              </fo:table>
              {fo\`<fo:block space-before="6pt">\${'Thanks & bye <3'}</fo:block>\`}
              <fo:block id="end"/>
            </fo:flow>
          </fo:page-sequence>
        </fo:root>
      );
      // type errors, never run (the runtime would throw for e3 as well)
      export const typeErrors = () => [
        // @ts-expect-error unknown element
        <fo:blok/>,
        // @ts-expect-error camelCase is not an XSL-FO property
        <fo:block fontSize="12pt"/>,
        // @ts-expect-error objects are not content
        <fo:block>{{ a: 1 }}</fo:block>,
        // @ts-expect-error unknown compound component
        <fo:block keep-together={{ 'within-pag': 'always' }}/>,
      ];
      const lines = Array.from({ length: 80 }, (_, i) => ({ name: \`Item \${i} <special> & "quoted"\`, qty: i + 1, price: 1.5 }));
      const fop = await createFop();
      fop.setFile('invoice.fo', render(<Invoice no="2026-001" lines={lines}/>));
      const events: string[] = [];
      const pdf = fop.transform({ input: 'invoice.fo', failOnError: true, onEvent: (e) => { events.push(e.id); } });
      if (new TextDecoder().decode(pdf.subarray(0, 5)) !== '%PDF-') throw new Error('not a PDF');
      if (events.length) throw new Error('events: ' + events.join(', '));
      const pages = new TextDecoder('latin1').decode(pdf).match(/\\/Type \\/Page\\b/g)?.length;
      console.log(\`\${pdf.length} bytes, \${pages} pages\`);
      `);
    w('tsconfig.tsx.json', JSON.stringify({ compilerOptions: { strict: true, module: 'nodenext', moduleResolution: 'nodenext', target: 'es2022',
      jsx: 'react-jsx', jsxImportSource: 'wasm-fop', skipLibCheck: false, types: [], outDir: 'tsc-out' }, files: ['invoice.tsx'] }));
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ ...JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')), type: 'module' }));
    execFileSync(bin('tsc'), ['-p', 'tsconfig.tsx.json'], { cwd: dir, encoding: 'utf8' });           // type-check and emit
    const viaTsc = execFileSync(process.execPath, ['tsc-out/invoice.js'], { cwd: dir, encoding: 'utf8' }).trim();
    execFileSync(bin('esbuild'), ['invoice.tsx', '--jsx=automatic', '--jsx-import-source=wasm-fop', '--format=esm', '--outfile=invoice-esbuild.mjs', '--log-level=warning'], { cwd: dir });
    const viaEsbuild = execFileSync(process.execPath, ['invoice-esbuild.mjs'], { cwd: dir, encoding: 'utf8' }).trim();
    if (viaTsc !== viaEsbuild || !/ [2-9] pages$/.test(viaTsc)) throw new Error(`tsc: ${viaTsc}, esbuild: ${viaEsbuild}`);
    w('tpl.cjs', `const { fo, render } = require('wasm-fop/template');
      const x = render(fo\`<fo:root><fo:block>\${'<&>'}</fo:block></fo:root>\`);
      if (!x.includes('xmlns:fo=') || !x.includes('&lt;&amp;&gt;')) throw new Error(x);`);
    execFileSync(process.execPath, ['tpl.cjs'], { cwd: dir });
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'consumer', private: true, version: '1.0.0' }));
    return `TSX invoice (${viaTsc}) via tsc and esbuild, type errors caught, fo\`\` from CommonJS`;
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
    const { fo: t, render } = await import('/node_modules/wasm-fop/dist/template.mjs');
    fop.setFile('tpl.fo', render(t\`<fo:root><fo:layout-master-set><fo:simple-page-master master-name="p"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>
      <fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body"><fo:block>\${'fo\`\` & <escaping>'}</fo:block></fo:flow></fo:page-sequence></fo:root>\`));
    const tpl = fop.transform({ input: 'tpl.fo', failOnError: true }).length;
    window.__result = { page, inWorker, tpl };
  </script>`);
  fs.writeFileSync(path.join(dir, 'cdn/worker.js'), `import createFop from '/node_modules/wasm-fop/dist/fop.mjs';
    const ready = createFop(); // handler first: messages that arrive while the engine loads must not be lost
    self.onmessage = async ({ data }) => { const fop = await ready; fop.setFile('doc.fo', data); self.postMessage(fop.transform({ input: 'doc.fo' }).length); };`);
  fs.mkdirSync(path.join(dir, 'vite-app'));
  fs.writeFileSync(path.join(dir, 'vite-app/index.html'), '<!doctype html><script type="module" src="./main.js"></script>');
  fs.writeFileSync(path.join(dir, 'vite-app/main.js'), `import createFop from 'wasm-fop';
    import { render } from 'wasm-fop/template';
    import fo from '../doc.fo?raw';
    import { Doc } from './doc.jsx';
    const fop = await createFop();
    fop.setFile('doc.fo', fo);
    fop.setFile('jsx.fo', render(Doc({ title: 'JSX & <Vite>' })));
    window.__result = { page: fop.transform({ input: 'doc.fo' }).length, jsx: fop.transform({ input: 'jsx.fo', failOnError: true }).length };`);
  fs.writeFileSync(path.join(dir, 'vite-app/doc.jsx'), `/** @jsxImportSource wasm-fop */
    export const Doc = ({ title }) => (
      <fo:root>
        <fo:layout-master-set><fo:simple-page-master master-name="p"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>
        <fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body"><fo:block font-weight="bold">{title}</fo:block></fo:flow></fo:page-sequence>
      </fo:root>);`);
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
          if (!r || !(r.page > 1000) || (label === 'cdn-style' ? !(r.inWorker > 1000 && r.tpl > 1000) : !(r.jsx > 1000))) throw new Error(`${label}: ${JSON.stringify(r)} ${errors.join(' | ')}`);
          out.push(label === 'cdn-style' ? 'cdn-style page + worker + fo``' : 'vite build + JSX');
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
