// Browser regression: render every example inside real browsers (Playwright: Chromium, Firefox, WebKit) with
// dist/fop.mjs, write examples/**/X-<browser>.pdf, then pixel-compare against X-jvm.pdf via scripts/compare.sh.
//   node scripts/browser-test.js                 all browsers
//   node scripts/browser-test.js chromium        one browser
//   node scripts/browser-test.js --serve         only serve http://localhost:8080/test/browser/ for manual testing
// Requires: npm run build, npm run test:jvm (for the *-jvm.pdf references), `pnpm exec playwright install`.
const http = require('http');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const examples = path.join(root, 'examples');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json' };

const walk = (d) => fs.readdirSync(d).sort().flatMap((f) => {
  const p = path.join(d, f);
  return fs.statSync(p).isDirectory() ? walk(p) : [p];
});

function serve(port) {
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (url === '/__manifest.json') {
      const list = walk(examples).filter((f) => !f.endsWith('.pdf')).map((f) => path.relative(examples, f).split(path.sep).join('/'));
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify(list));
    }
    const file = path.join(root, url.endsWith('/') ? url + 'index.html' : url);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); return res.end('not found');
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve(server)));
}

(async () => {
  const args = process.argv.slice(2);
  const port = 8080;
  const server = await serve(port);
  const pageUrl = `http://127.0.0.1:${port}/test/browser/`;
  if (args.includes('--serve')) { console.log(`serving ${pageUrl}`); return; }

  const pw = require('playwright');
  const browsers = args.length ? args : ['chromium', 'firefox', 'webkit'];
  let failed = false;
  for (const name of browsers) {
    const browser = await pw[name].launch();
    const page = await browser.newPage();
    const consoleLog = [];
    page.on('console', (m) => consoleLog.push(m.text()));
    page.on('pageerror', (e) => consoleLog.push('pageerror: ' + e.message));
    const t = Date.now();
    await page.goto(pageUrl);
    await page.waitForFunction(() => window.__done === true, null, { timeout: 15 * 60 * 1000, polling: 500 });
    const { results, fatal, ua, errorCheck } = await page.evaluate(() => ({ results: window.__results, fatal: window.__fatal, ua: navigator.userAgent, errorCheck: window.__errorCheck }));
    await browser.close();
    fs.writeFileSync(path.join(root, `target/browser-${name}.log`), consoleLog.join('\n'));
    if (fatal) { console.log(`${name}: FATAL ${fatal}`); failed = true; continue; }
    let ok = 0;
    for (const r of results) {
      if (!r.ok) { console.log(`${name}: FAIL ${r.name}: ${r.error}`); failed = true; continue; }
      ok++;
      fs.writeFileSync(path.join(examples, r.name.replace(/\.fo$/, `-${name}.pdf`)), Buffer.from(r.pdf, 'base64'));
    }
    console.log(`${name}: rendered ${ok}/${results.length} in ${Date.now() - t} ms (${ua})`);
    if (!errorCheck || !errorCheck.ok) { console.log(`${name}: FAIL error reporting: ${JSON.stringify(errorCheck)}`); failed = true; }
    else console.log(`${name}: error reporting ok (${errorCheck.message})`);
    const cmp = spawnSync(path.join(root, 'scripts/compare.sh'), { cwd: root, env: { ...process.env, W: name, OUT: `target/compare-${name}` }, encoding: 'utf8' });
    process.stdout.write(cmp.stdout.split('\n').filter((l) => !/ same +IDENTICAL$| DIFF +IDENTICAL$/.test(l)).join('\n'));
    if (cmp.status !== 0) failed = true;
  }
  server.close();
  process.exitCode = failed ? 1 : 0;
})().catch((e) => { console.error(e); process.exitCode = 1; });
