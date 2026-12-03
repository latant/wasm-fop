// End-to-end test of the showcase site (site/dist) in real browsers (Playwright: Chromium, Firefox, WebKit).
//  1. page loads, Monaco editor + engine worker start, the welcome document renders automatically
//  2. every example is loaded and rendered through the playground (one via the real <select>), the PDFs are
//     written to examples/**/X-site-<browser>.pdf and pixel-compared against the JVM output (scripts/compare.sh)
//     each example is then rendered once more with request tracking: a render must make no network request,
//     also not when the engine was stopped (idle) and has to restart
//  3. error flow: broken FO → error message with line link in the messages panel, click jumps to the line
//  4. import flow: file input with an .fo + image, render via Ctrl/Cmd+Enter, no error events
//  5. docs page: links to the GitHub repo and the Apache FOP documentation
//  6. no uncaught page errors
// Requires: npm run build (dist/), npm run test:jvm (*-jvm.pdf references). Builds the site itself.
//   node scripts/site-test.js [chromium firefox webkit]
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { serve } = require('./serve-static');

const root = path.resolve(__dirname, '..');
const examples = path.join(root, 'examples');
const shots = path.join(root, 'target/site-test');

function check(cond, msg) {
  if (!cond) throw new Error(msg);
}

async function testBrowser(pw, name, base) {
  const browser = await pw[name].launch();
  try {
    return await runFlows(browser, name, base);
  } finally {
    await browser.close(); // also on failure, otherwise the open browser keeps the process alive
  }
}

async function runFlows(browser, name, base) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true });
  const page = await context.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));
  page.on('dialog', (d) => d.accept());
  // a render (FOP + pdf.js preview) must not touch the network; requests while `rendering` are failures
  let rendering = null;
  const renderRequests = [];
  // blob:/data: URLs are in-memory (Chromium reports the engine worker's blob: script as a request); not network
  page.on('request', (r) => { if (rendering && !/^(blob|data):/.test(r.url())) renderRequests.push(`${rendering}: ${r.method()} ${r.url()}`); });
  const t0 = Date.now();

  // 1. load + welcome render
  await page.goto(base + '/');
  await page.waitForFunction(() => window.__playground?.ready && window.__playground.lastResult, null, { timeout: 180000 });
  const first = await page.evaluate(() => ({ ok: window.__playground.lastResult.ok, main: window.__playground.mainUri }));
  check(first.ok && first.main === 'file:///showcase/welcome.fo', `welcome render failed: ${JSON.stringify(first)}`);
  check(await page.locator('.monaco-editor').count() > 0, 'Monaco editor not present');
  await page.waitForFunction(() => window.__playground.previewPages > 0, null, { timeout: 30000 });
  const preview = await page.evaluate(() => {
    const canvases = [...document.querySelectorAll('#pages canvas')];
    const c = canvases[0];
    const px = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    let ink = 0;
    for (let i = 0; i < px.length; i += 4) if (px[i] < 200 || px[i + 1] < 200 || px[i + 2] < 200) ink++;
    const pdfPages = (new TextDecoder('latin1').decode(new Uint8Array(window.__playground.lastResult.pdf)).match(/\/Type\s*\/Page[^s]/g) || []).length;
    return { pages: canvases.length, pdfPages, ink, placeholderHidden: document.querySelector('#previewPlaceholder').hidden };
  });
  check(preview.pages > 0 && preview.pages === preview.pdfPages, `preview shows ${preview.pages} pages, PDF has ${preview.pdfPages}`);
  check(preview.ink > 1000, `preview canvas looks blank (${preview.ink} dark pixels)`);
  check(preview.placeholderHidden, 'placeholder still visible after render');
  check(await page.locator('#downloadBtn').isVisible() && await page.locator('#openBtn').isVisible(), 'download/open hidden after render');
  await page.screenshot({ path: path.join(shots, `${name}-welcome.png`) });
  const startup = Date.now() - t0;

  // 2. all examples (first one through the real dropdown)
  const manifest = await page.evaluate(() => fetch('examples/manifest.json').then((r) => r.json()));
  await page.selectOption('#exampleSelect', 'tables/borders.fo');
  await page.waitForFunction(() => window.__playground.mainUri === 'file:///tables/borders.fo' && !document.querySelector('#renderBtn').disabled
    && /Rendered/.test(document.querySelector('#status').textContent), null, { timeout: 60000 });
  let rendered = 0;
  for (const doc of manifest.documents) {
    const r = await page.evaluate(async (p) => {
      const res = await window.__playground.loadExample(p);
      if (!res || !res.ok) return { ok: false, error: res && res.error };
      const b = new Uint8Array(res.pdf);
      let s = '';
      for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
      return { ok: true, pdf: btoa(s) };
    }, doc.path);
    check(r.ok, `${doc.path}: render failed in the playground: ${JSON.stringify(r.error)}`);
    rendering = doc.path; // render the loaded workspace again: FOP and preview only, no loading
    const again = await page.evaluate(async () => (await window.__playground.render()).ok);
    rendering = null;
    check(again, `${doc.path}: second render failed`);
    fs.writeFileSync(path.join(examples, doc.path.replace(/\.fo$/, `-site-${name}.pdf`)), Buffer.from(r.pdf, 'base64'));
    rendered++;
  }

  // 2a. idle engine stop: the next render restarts the engine from memory (wasm bytes + blob: worker), no network
  rendering = 'render after engine stop';
  const recycle = await page.evaluate(async () => {
    const p = window.__playground;
    const starts = p.engineStarts;
    const stopped = p.stopEngine();
    const res = await p.render();
    return { stopped, ok: !!(res && res.ok), restarted: p.engineStarts === starts + 1, running: p.engineRunning };
  });
  rendering = null;
  check(recycle.stopped && recycle.ok && recycle.restarted && recycle.running, `engine restart failed: ${JSON.stringify(recycle)}`);
  check(renderRequests.length === 0, `network requests during renders:\n  ${renderRequests.slice(0, 10).join('\n  ')}`);

  // 2b. non-UTF-8 document edited in the editor: re-encoded as UTF-8, characters must survive
  const latin1 = await page.evaluate(async () => {
    await window.__playground.loadExample('advanced/bleed-and-crop-marks.fo');
    const m = window.__playground.files.get(window.__playground.mainUri).model;
    const decoded = m.getValue().includes('Pepé Le Pew');
    m.setValue(m.getValue().replace('Pepé Le Pew', 'Pepé Le Pew édité'));
    const res = await window.__playground.render();
    // content streams are compressed: inflate every FlateDecode stream (DecompressionStream, in all 3 browsers)
    const bytes = new Uint8Array(res.pdf);
    const raw = new TextDecoder('latin1').decode(bytes);
    let pdf = raw;
    for (const m of raw.matchAll(/\/FlateDecode[^]*?>>\s*stream\r?\n/g)) {
      const start = m.index + m[0].length;
      let end = raw.indexOf('endstream', start);
      while (end > start && (raw[end - 1] === '\n' || raw[end - 1] === '\r')) end--; // EOL before endstream
      const data = bytes.subarray(start, end);
      try {
        const out = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
        pdf += new TextDecoder('latin1').decode(out);
      } catch { /* not this stream */ }
    }
    return { decoded, ok: res.ok, text: pdf.includes('Pep\\351 Le Pew \\351dit\\351') };
  });
  check(latin1.decoded && latin1.ok && latin1.text, `ISO-8859-1 document edit lost characters: ${JSON.stringify(latin1)}`);

  // 3. error flow
  await page.evaluate(() => window.__playground.loadExample('basic/simple.fo'));
  await page.evaluate(() => {
    const m = window.__playground.files.get(window.__playground.mainUri).model;
    m.setValue('<?xml version="1.0"?>\n<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format">\n\n  <fo:flow flow-name="x"/>\n</fo:root>\n');
  });
  await page.click('#renderBtn');
  await page.waitForSelector('#messageList li.error', { timeout: 60000 });
  const errText = await page.textContent('#messageList li.error');
  check(/not a valid child/.test(errText) && /line 4/.test(errText), `unexpected error message: ${errText}`);
  check(await page.locator('#messageList li.error').count() === 1, 'error shown more than once');
  check(await page.getAttribute('#messages', 'open') !== null, 'messages panel not opened on error');
  await page.click('#messageList li.error a');
  const line = await page.evaluate(() => window.__playground.editor.getPosition().lineNumber);
  check(line === 4, `line link jumped to ${line}`);
  const markers = await page.evaluate(() => window.__playground.monaco.editor.getModelMarkers({ owner: 'fop' }).length);
  check(markers > 0, 'no editor markers for the error');
  await page.screenshot({ path: path.join(shots, `${name}-error.png`) });

  // 4. import flow
  const imported = fs.readFileSync(path.join(examples, 'image-formats/asf-logo_png.fo'), 'utf8').replace('file:///graphics/asf-logo.png', 'file:///my-logo.png');
  await page.setInputFiles('#importInput', [
    { name: 'my-logo.png', mimeType: 'image/png', buffer: fs.readFileSync(path.join(examples, 'graphics/asf-logo.png')) },
    { name: 'imported.fo', mimeType: 'application/xml', buffer: Buffer.from(imported) },
  ]);
  await page.waitForFunction(() => window.__playground.mainUri === 'file:///imported.fo', null, { timeout: 10000 });
  await page.click('.monaco-editor');
  await page.keyboard.press(name === 'webkit' || process.platform === 'darwin' ? 'Meta+Enter' : 'Control+Enter');
  await page.waitForFunction(() => window.__playground.lastResult && window.__playground.lastResult.ok
    && /Rendered/.test(document.querySelector('#status').textContent) && document.querySelector('#mainDoc').textContent.includes('imported.fo'),
  null, { timeout: 60000 });
  const importErrors = await page.evaluate(() => window.__playground.lastResult.events.filter((e) => e.severity !== 'WARN').length);
  check(importErrors === 0, `import render reported ${importErrors} error event(s)`);

  // 5. docs page
  await page.goto(base + '/docs.html');
  const links = await page.$$eval('a', (as) => as.map((a) => a.href));
  check(links.some((h) => h.startsWith('https://github.com/latant/wasm-fop')), 'docs: no GitHub link');
  check(links.some((h) => h.startsWith('https://xmlgraphics.apache.org/fop/')), 'docs: no Apache FOP link');
  for (const id of ['quick-start', 'resources', 'api', 'errors', 'templates', 'playground', 'constraints', 'fop-docs', 'landscape']) {
    check(await page.locator('#' + id).count() === 1, `docs: section #${id} missing`);
  }

  check(pageErrors.length === 0, `uncaught page errors: ${pageErrors.join(' | ')}`);
  return { rendered, startup };
}

(async () => {
  const build = spawnSync(process.execPath, [path.join(__dirname, 'build-site.js')], { cwd: root, stdio: 'inherit' });
  if (build.status !== 0) process.exit(1);
  fs.mkdirSync(shots, { recursive: true });
  const server = await serve(path.join(root, 'site/dist'), 8092);
  const pw = require('playwright');
  const browsers = process.argv.slice(2).length ? process.argv.slice(2) : ['chromium', 'firefox', 'webkit'];
  let failed = false;
  for (const name of browsers) {
    try {
      const { rendered, startup } = await testBrowser(pw, name, 'http://127.0.0.1:8092');
      console.log(`site/${name}: ok (welcome rendered ${startup} ms after load, ${rendered} examples, error and import flows, docs)`);
      const cmp = spawnSync(path.join(root, 'scripts/compare.sh'), { cwd: root, encoding: 'utf8',
        env: { ...process.env, W: `site-${name}`, OUT: `target/compare-site-${name}` } });
      process.stdout.write(cmp.stdout.split('\n').filter((l) => !/ (same|DIFF) +IDENTICAL$/.test(l)).join('\n'));
      if (cmp.status !== 0) failed = true;
    } catch (e) {
      console.log(`site/${name}: FAIL ${e.message}`);
      failed = true;
    }
  }
  server.close();
  process.exitCode = failed ? 1 : 0;
})();
