// Memory footprint of the engine in Node and of the showcase site in Chromium, Firefox and WebKit.
// Not part of verify (numbers vary by ±10% between runs); run it after changes that may affect size or memory.
//   node scripts/measure-memory.js [node] [chromium firefox webkit]
// Requires dist/ (npm run build) and builds site/dist itself.
// Metric: on macOS the physical footprint (what Activity Monitor shows: dirty memory, without freed-but-reusable
// pages, which RSS keeps counting until the OS needs them); elsewhere RSS. Node: median of 3 runs. Browsers: summed
// over every process the browser started (found by the Playwright install path and started after the launch, because
// WebKit's content processes on macOS are XPC services, not child processes). Subtract the "blank page" row.
const fs = require('fs');
const path = require('path');
const { execFileSync, spawnSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const MB = (kb) => Math.round(kb / 1024);

function nodeRun() {
  const code = `
    const fs = require('fs'), path = require('path');
    const ex = ${JSON.stringify(path.join(root, 'examples'))};
    const { execFileSync } = require('child_process');
    const rss = () => {
      global.gc();
      if (process.platform !== 'darwin') return Math.round(process.memoryUsage().rss / 1048576);
      const out = execFileSync('footprint', ['-f', 'bytes', '-p', String(process.pid)], { encoding: 'utf8' });
      return Math.round(Number(out.match(/Footprint: (\\d+) B/)[1]) / 1048576);
    };
    (async () => {
      const out = { baseline: rss() };
      const fop = await require(${JSON.stringify(path.join(root, 'dist/fop.js'))})();
      out.loaded = rss();
      const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
      const files = walk(ex).filter((f) => !/\\.pdf$/.test(f));
      for (const f of files) fop.setFile('file:///' + path.relative(ex, f).split(path.sep).join('/'), fs.readFileSync(f));
      const docs = files.filter((f) => f.endsWith('.fo')).map((f) => 'file:///' + path.relative(ex, f).split(path.sep).join('/'));
      const render = (u) => { try { fop.transform({ input: u, config: 'file:///config.xconf' }); } catch {} };
      render('file:///showcase/welcome.fo'); out.first = rss();
      const t = Date.now(); for (const u of docs) render(u); out.ms = Date.now() - t; out.all = rss();
      for (let i = 0; i < 2; i++) for (const u of docs) render(u); out.again = rss();
      console.log(JSON.stringify(out));
    })();`;
  return JSON.parse(execFileSync(process.execPath, ['--expose-gc', '-e', code], { encoding: 'utf8' }).trim());
}

function measureNode() {
  const runs = [nodeRun(), nodeRun(), nodeRun()];
  const med = (k) => runs.map((r) => r[k]).sort((a, b) => a - b)[1];
  return [
    ['Node: baseline', med('baseline')], ['Node: engine loaded', med('loaded')], ['Node: after first render', med('first')],
    ['Node: after all examples', med('all')], ['Node: after 2 more rounds', med('again')], ['Node: time for all examples (ms)', med('ms')],
  ];
}

function browserRss(installDir, ignore) {
  const out = execFileSync('ps', ['-axo', 'pid=,rss=,command='], { encoding: 'utf8' });
  let kb = 0;
  const pids = [];
  for (const line of out.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/);
    if (m && m[3].includes(installDir) && !ignore.has(m[1])) { kb += Number(m[2]); pids.push(m[1]); }
  }
  if (process.platform !== 'darwin') return MB(kb);
  let bytes = 0;
  for (const pid of pids) {
    try {
      const fp = execFileSync('footprint', ['-f', 'bytes', '-p', pid], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      bytes += Number((fp.match(/Footprint: (\d+) B/) || [, 0])[1]);
    } catch { /* process exited meanwhile */ }
  }
  return Math.round(bytes / 1048576);
}

async function measureBrowser(pw, name, base) {
  const installDir = 'ms-playwright' + path.sep; // one browser at a time: every new process from the Playwright install
  const before = new Set(execFileSync('ps', ['-axo', 'pid='], { encoding: 'utf8' }).split('\n').map((s) => s.trim()).filter(Boolean));
  const browser = await pw[name].launch();
  const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  const settle = () => new Promise((r) => setTimeout(r, 1500));
  const rows = [];
  const snap = async (label) => { await settle(); rows.push([`${name}: ${label}`, browserRss(installDir, before)]); };
  await page.goto('about:blank'); await snap('blank page');
  await page.goto(base + '/');
  await page.waitForFunction(() => window.__playground?.lastResult && window.__playground.previewPages > 0, null, { timeout: 180000 });
  await snap('playground, welcome rendered');
  const manifest = await page.evaluate(() => fetch('examples/manifest.json').then((r) => r.json()));
  for (let round = 1; round <= 2; round++) {
    for (const doc of manifest.documents) await page.evaluate((p) => window.__playground.loadExample(p), doc.path);
    await snap(round === 1 ? `after all ${manifest.documents.length} examples` : 'after a second round');
  }
  // what the idle stop gives back (the site stops the engine after 60 s without rendering)
  const stopped = await page.evaluate(() => window.__playground.stopEngine());
  if (!stopped) throw new Error(`${name}: engine could not be stopped`);
  // browsers free a terminated worker's memory only after a GC and return pages to the OS lazily; give them time
  await new Promise((r) => setTimeout(r, 30000));
  await snap('engine stopped (idle), 30 s later');
  await page.evaluate(() => window.__playground.render());
  await snap('restarted, one render');
  await browser.close();
  return rows;
}

(async () => {
  const args = process.argv.slice(2);
  const browsers = args.filter((a) => a !== 'node');
  const doNode = args.length === 0 || args.includes('node');
  const targets = args.length === 0 ? ['chromium', 'firefox', 'webkit'] : browsers;
  const rows = [];
  if (doNode) rows.push(...measureNode());
  if (targets.length) {
    if (spawnSync(process.execPath, [path.join(__dirname, 'build-site.js')], { cwd: root, stdio: 'inherit' }).status !== 0) process.exit(1);
    const { serve } = require('./serve-static');
    const server = await serve(path.join(root, 'site/dist'), 8096);
    const pw = require('playwright');
    for (const name of targets) rows.push(...await measureBrowser(pw, name, 'http://127.0.0.1:8096'));
    server.close();
  }
  const wasm = fs.statSync(path.join(root, 'dist/fop.js.wasm')).size;
  console.log(`\ndist/fop.js.wasm: ${(wasm / 1e6).toFixed(1)} MB  (${process.platform}/${process.arch}, node ${process.version})`);
  for (const [k, v] of rows) console.log(`${k.padEnd(44)} ${String(v).padStart(6)}${/ms\)$/.test(k) ? '' : ' MB'}`);
})();
