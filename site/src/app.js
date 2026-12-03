// wasm-fop playground: Monaco editor + in-browser XSL-FO → PDF rendering (engine in a Web Worker).
import * as monaco from 'monaco-lite';
import * as pdfjs from 'pdfjs-lite';

const asset = (p) => new URL(p, import.meta.url).href;
pdfjs.GlobalWorkerOptions.workerSrc = asset('./pdfjs/pdf.worker.min.mjs');

// No network during a render: FOP runs on files already in memory, and the preview uses one pdf.js worker for the
// page's lifetime plus pdf.js data files fetched once at page load (list written by scripts/build-site.js).
const pdfWorker = new pdfjs.PDFWorker();
const pdfData = fetch(asset('./pdfjs/preload.json')).then((r) => r.json()).then(async (manifest) => {
  const data = new Map();
  await Promise.all(Object.entries(manifest).flatMap(([kind, { dir, files }]) => files.map(async (f) => {
    const r = await fetch(asset(`./pdfjs/${dir}/${f}`));
    if (!r.ok) throw new Error(`pdf.js data ${dir}/${f}: HTTP ${r.status}`);
    data.set(`${kind}/${f}`, new Uint8Array(await r.arrayBuffer()));
  })));
  return data;
});
let pdfDataMap = new Map();
pdfData.then((m) => { pdfDataMap = m; }, (e) => console.error(e));
class MemoryDataFactory {
  async fetch({ kind, filename }) {
    const bytes = pdfDataMap.get(`${kind}/${filename}`);
    if (!bytes) throw new Error(`pdf.js data ${kind}/${filename} is not preloaded`);
    return bytes.slice();
  }
}

self.MonacoEnvironment = {
  getWorker: () => new Worker(new URL('./editor.worker.js', import.meta.url), { type: 'module' }),
};

const $ = (id) => document.getElementById(id);
const ui = {
  examples: $('exampleSelect'), importBtn: $('importBtn'), importInput: $('importInput'), newBtn: $('newBtn'),
  fileList: $('fileList'), editor: $('editor'), binaryView: $('binaryView'), editorPane: $('editorPane'),
  render: $('renderBtn'), mainDoc: $('mainDoc'), status: $('status'), download: $('downloadBtn'), open: $('openBtn'),
  pages: $('pages'), placeholder: $('previewPlaceholder'), messages: $('messages'), messageCount: $('messageCount'),
  messageList: $('messageList'),
};

const CONFIG_URI = 'file:///config.xconf';
const TEXT_EXT = /\.(fo|xml|xsl|xslt|xconf|conf|svg|txt|md|json|html|README)$/i;
const SKELETON = `<?xml version="1.0" encoding="UTF-8"?>
<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format">
  <fo:layout-master-set>
    <fo:simple-page-master master-name="A4" page-height="29.7cm" page-width="21cm" margin="2cm">
      <fo:region-body/>
    </fo:simple-page-master>
  </fo:layout-master-set>
  <fo:page-sequence master-reference="A4">
    <fo:flow flow-name="xsl-region-body">
      <fo:block font-family="Roboto" font-size="12pt">Hello, world!</fo:block>
    </fo:flow>
  </fo:page-sequence>
</fo:root>
`;

/** Workspace: uri → { uri, model (text) | bytes (binary) } */
const files = new Map();
let activeUri = null;
let mainUri = null;
let dirty = false;
let pdfUrl = null;
let lastResult = null;
let lastPdf = null;
let previewGeneration = 0;
let previewPages = 0;

// ---------- editor ----------
const editor = monaco.editor.create(ui.editor, {
  automaticLayout: true, minimap: { enabled: false }, fontSize: 13, tabSize: 2, wordWrap: 'off',
  scrollBeyondLastLine: false, renderWhitespace: 'selection', model: null,
});
editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => render());

const FO_ELEMENTS = ['root', 'layout-master-set', 'simple-page-master', 'region-body', 'region-before', 'region-after',
  'region-start', 'region-end', 'page-sequence-master', 'single-page-master-reference', 'repeatable-page-master-reference',
  'repeatable-page-master-alternatives', 'conditional-page-master-reference', 'page-sequence', 'title', 'flow',
  'static-content', 'block', 'block-container', 'inline', 'inline-container', 'wrapper', 'character', 'leader',
  'page-number', 'page-number-citation', 'page-number-citation-last', 'external-graphic', 'instream-foreign-object',
  'basic-link', 'footnote', 'footnote-body', 'float', 'list-block', 'list-item', 'list-item-label', 'list-item-body',
  'table-and-caption', 'table', 'table-caption', 'table-column', 'table-header', 'table-footer', 'table-body',
  'table-row', 'table-cell', 'marker', 'retrieve-marker', 'retrieve-table-marker', 'bookmark-tree', 'bookmark',
  'bookmark-title', 'declarations', 'color-profile'];
const EMPTY_ELEMENTS = new Set(['region-body', 'region-before', 'region-after', 'region-start', 'region-end',
  'single-page-master-reference', 'repeatable-page-master-reference', 'conditional-page-master-reference',
  'page-number', 'page-number-citation', 'page-number-citation-last', 'external-graphic', 'table-column',
  'retrieve-marker', 'retrieve-table-marker', 'leader', 'character']);
monaco.languages.registerCompletionItemProvider('xml', {
  triggerCharacters: ['<'],
  provideCompletionItems(model, position) {
    const word = model.getWordUntilPosition(position);
    const before = model.getValueInRange({ startLineNumber: position.lineNumber, startColumn: Math.max(1, word.startColumn - 1),
      endLineNumber: position.lineNumber, endColumn: word.startColumn });
    if (before !== '<' && !/^fo:?/.test(word.word)) return { suggestions: [] };
    const range = { startLineNumber: position.lineNumber, endLineNumber: position.lineNumber,
      startColumn: word.startColumn, endColumn: word.endColumn };
    return {
      suggestions: FO_ELEMENTS.map((el) => ({
        label: `fo:${el}`, kind: monaco.languages.CompletionItemKind.Class, range,
        insertText: EMPTY_ELEMENTS.has(el) ? `fo:${el} $0/>` : `fo:${el}>$0</fo:${el}>`,
        insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
        documentation: `XSL-FO <fo:${el}>`,
      })),
    };
  },
});

// ---------- workspace ----------
const isText = (uri) => TEXT_EXT.test(uri);
const displayName = (uri) => uri.replace(/^file:\/\/\//, '');
const languageFor = (uri) => (/\.(fo|xml|xsl|xslt|xconf|conf|svg|html)$/i.test(uri) ? 'xml' : 'plaintext');

/** Encoding from the XML declaration (default UTF-8). Many FOP examples are ISO-8859-1. */
function xmlEncoding(bytes) {
  const head = new TextDecoder('ascii').decode(bytes.subarray(0, 200));
  const m = head.match(/^\s*<\?xml[^>]*\bencoding\s*=\s*["']([A-Za-z0-9._-]+)["']/);
  return m ? m[1] : 'utf-8';
}

function addFile(uri, bytes) {
  const old = files.get(uri);
  if (old?.model) old.model.dispose();
  if (isText(uri)) {
    const encoding = xmlEncoding(bytes);
    let text;
    try {
      text = new TextDecoder(encoding).decode(bytes);
    } catch {
      text = new TextDecoder().decode(bytes); // unknown label: fall back to UTF-8
    }
    const model = monaco.editor.createModel(text, languageFor(uri), monaco.Uri.parse(uri));
    // Unedited files are sent with their original bytes (exact). Edited files are sent as UTF-8, with the
    // XML declaration rewritten to say so (TextEncoder can only produce UTF-8).
    const file = { uri, model, original: bytes, version: model.getAlternativeVersionId(), encoding };
    model.onDidChangeContent(() => { dirty = true; if (engineReady && !engine) startEngine().then(scheduleIdleStop, () => {}); });
    files.set(uri, file);
  } else {
    files.set(uri, { uri, bytes });
  }
}

function removeFile(uri) {
  const f = files.get(uri);
  if (!f) return;
  f.model?.dispose();
  files.delete(uri);
  if (mainUri === uri) mainUri = [...files.keys()].find((u) => u.endsWith('.fo')) ?? null;
  if (activeUri === uri) open(mainUri ?? files.keys().next().value ?? null);
  refresh();
}

function clearWorkspace() {
  for (const f of files.values()) f.model?.dispose();
  files.clear();
  activeUri = mainUri = null;
}

function open(uri) {
  activeUri = uri;
  const f = uri ? files.get(uri) : null;
  if (f?.model) {
    ui.binaryView.hidden = true;
    editor.setModel(f.model);
    if (uri.endsWith('.fo')) mainUri = uri;
  } else {
    editor.setModel(null);
    ui.binaryView.hidden = false;
    ui.binaryView.replaceChildren();
    if (f) {
      const p = document.createElement('p');
      p.innerHTML = `<strong>${escapeHtml(displayName(uri))}</strong>: binary file, ${(f.bytes.length / 1024).toFixed(1)} KB.<br>` +
        `Reference it from the document or config as <code>${escapeHtml(uri)}</code>.`;
      ui.binaryView.append(p);
      const mime = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', bmp: 'image/bmp', svg: 'image/svg+xml' }[uri.split('.').pop().toLowerCase()];
      if (mime) {
        const img = document.createElement('img');
        img.src = URL.createObjectURL(new Blob([f.bytes], { type: mime }));
        img.alt = displayName(uri);
        ui.binaryView.append(img);
      }
    }
  }
  refresh();
}

function refresh() {
  ui.fileList.replaceChildren();
  const uris = [...files.keys()].sort((a, b) => {
    const rank = (u) => (u === mainUri ? 0 : u.endsWith('.fo') ? 1 : isText(u) ? 2 : 3);
    return rank(a) - rank(b) || a.localeCompare(b);
  });
  let lastGroup = null;
  for (const uri of uris) {
    const group = uri.endsWith('.fo') ? 'Documents' : isText(uri) ? 'Config & text' : 'Fonts & images';
    if (group !== lastGroup) {
      const g = document.createElement('li');
      g.className = 'group';
      g.textContent = group;
      ui.fileList.append(g);
      lastGroup = group;
    }
    const li = document.createElement('li');
    li.className = uri === activeUri ? 'active' : '';
    li.title = uri;
    li.dataset.uri = uri;
    const name = document.createElement('span');
    name.className = 'name' + (isText(uri) ? '' : ' binary');
    name.textContent = displayName(uri);
    li.append(name);
    if (uri === mainUri) {
      const b = document.createElement('span');
      b.className = 'badge';
      b.textContent = 'main';
      li.append(b);
    }
    const del = document.createElement('button');
    del.className = 'del';
    del.type = 'button';
    del.title = `Delete ${displayName(uri)}`;
    del.textContent = '×';
    del.onclick = (e) => { e.stopPropagation(); if (confirm(`Delete ${displayName(uri)}?`)) removeFile(uri); };
    li.append(del);
    li.onclick = () => open(uri);
    ui.fileList.append(li);
  }
  ui.mainDoc.textContent = mainUri ? `main: ${displayName(mainUri)}` : 'no .fo document';
  ui.render.disabled = !engineReady || !mainUri;
}

// ---------- examples ----------
let manifest = { documents: [], resources: [] };
const resourceCache = new Map();
async function fetchBytes(path) {
  if (!resourceCache.has(path)) {
    resourceCache.set(path, fetch(`examples/${path}`).then((r) => {
      if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
      return r.arrayBuffer();
    }).then((b) => new Uint8Array(b)));
  }
  return resourceCache.get(path);
}

async function loadManifest() {
  manifest = await (await fetch('examples/manifest.json')).json();
  const groups = new Map();
  for (const d of manifest.documents) {
    if (!groups.has(d.group)) groups.set(d.group, []);
    groups.get(d.group).push(d);
  }
  const order = ['showcase', ...[...groups.keys()].filter((g) => g !== 'showcase').sort()];
  for (const g of order) {
    if (!groups.has(g)) continue;
    const og = document.createElement('optgroup');
    og.label = g;
    for (const d of groups.get(g)) {
      const o = document.createElement('option');
      o.value = d.path;
      o.textContent = d.name;
      og.append(o);
    }
    ui.examples.append(og);
  }
}

/** Replace the workspace with an example document plus all shared resources (config, fonts, images). */
async function loadExample(path) {
  setStatus(`Loading example ${path}…`);
  const [doc, ...res] = await Promise.all([fetchBytes(path), ...manifest.resources.map((r) => fetchBytes(r.path))]);
  clearWorkspace();
  manifest.resources.forEach((r, i) => addFile('file:///' + r.path, res[i]));
  const uri = 'file:///' + path;
  addFile(uri, doc);
  mainUri = uri;
  open(uri);
  dirty = false;
  ui.examples.value = path;
  history.replaceState(null, '', '#example=' + encodeURIComponent(path));
  setStatus(engineReady ? 'Example loaded' : 'Example loaded, engine still loading…');
  if (engineReady) return render();
}

ui.examples.onchange = () => {
  const path = ui.examples.value;
  if (!path) return;
  if (dirty && !confirm('Loading an example replaces the workspace and discards your edits. Continue?')) {
    ui.examples.value = '';
    return;
  }
  loadExample(path);
};

// ---------- import / new ----------
async function importFiles(list) {
  let firstFo = null;
  for (const file of list) {
    const uri = 'file:///' + file.name;
    addFile(uri, new Uint8Array(await file.arrayBuffer()));
    if (uri.endsWith('.fo') && !firstFo) firstFo = uri;
  }
  dirty = true;
  if (firstFo) { mainUri = firstFo; open(firstFo); } else refresh();
  setStatus(`Imported ${list.length} file(s) as file:///<name>`);
}
ui.importBtn.onclick = () => ui.importInput.click();
ui.importInput.onchange = () => { importFiles([...ui.importInput.files]); ui.importInput.value = ''; };
ui.editorPane.addEventListener('dragover', (e) => { e.preventDefault(); ui.editorPane.classList.add('dragover'); });
ui.editorPane.addEventListener('dragleave', () => ui.editorPane.classList.remove('dragover'));
ui.editorPane.addEventListener('drop', (e) => {
  e.preventDefault();
  ui.editorPane.classList.remove('dragover');
  if (e.dataTransfer?.files?.length) importFiles([...e.dataTransfer.files]);
});
ui.newBtn.onclick = () => {
  const name = prompt('File name (e.g. letter.fo):', 'untitled.fo');
  if (!name) return;
  const uri = 'file:///' + name.replace(/^\/+/, '');
  addFile(uri, new TextEncoder().encode(uri.endsWith('.fo') ? SKELETON : ''));
  dirty = true;
  open(uri);
};

// ---------- engine ----------
// The wasm bytes and the worker script are fetched once at page load and kept in memory (about 29 MB). The engine
// worker holds the compiled code and the Java heap (several hundred MB), so it is stopped after ENGINE_IDLE_MS
// without rendering and started again from memory (no network) when you edit or render.
const ENGINE_IDLE_MS = 60000;
const engineAssets = Promise.all([
  fetch(asset('./engine/fop.js.wasm')).then((r) => { if (!r.ok) throw new Error(`engine: HTTP ${r.status}`); return r.arrayBuffer(); }),
  fetch(asset('./fop-worker.js')).then((r) => { if (!r.ok) throw new Error(`engine worker: HTTP ${r.status}`); return r.blob(); }),
]).then(([wasm, script]) => ({ wasm, url: URL.createObjectURL(new Blob([script], { type: 'text/javascript' })) }));
let engineReady = false; // assets loaded and the first engine started: rendering is possible
let engine = null;       // { worker, ready: Promise } while running
let engineStarts = 0;
let idleTimer = null;
let seq = 0;
const pending = new Map();

function startEngine() {
  if (engine) return engine.ready;
  const current = {};
  current.ready = engineAssets.then(({ wasm, url }) => new Promise((resolve, reject) => {
    if (engine !== current) return reject(new Error('engine stopped'));
    const worker = new Worker(url, { type: 'module' });
    current.worker = worker;
    worker.onmessage = ({ data }) => {
      if (data.type === 'ready') {
        engineStarts++;
        if (!engineReady) {
          engineReady = true;
          setStatus(`Engine ready (${(data.ms / 1000).toFixed(1)} s)`, 'ok');
          refresh();
        }
        resolve();
      } else if (data.type === 'fatal') {
        reject(new Error(data.message));
      } else if (data.type === 'result') {
        pending.get(data.id)?.(data);
        pending.delete(data.id);
      }
    };
    worker.onerror = (e) => reject(new Error(e.message || 'engine worker error'));
    worker.postMessage({ type: 'init', wasm }); // a copy: the page keeps its bytes for the next start
  }));
  current.ready.catch((e) => {
    if (engine !== current) return; // stopped while starting
    engine = null;
    setStatus('Engine failed to load: ' + e.message, 'error');
    showMessages([{ severity: 'ERROR', message: 'Engine failed to load: ' + e.message }]);
  });
  engine = current;
  return current.ready;
}

function stopEngine() {
  clearTimeout(idleTimer);
  if (!engine || !engine.worker || pending.size) return false; // nothing to stop, still starting, or rendering
  engine.worker?.terminate();
  engine = null;
  return true;
}

function scheduleIdleStop() {
  clearTimeout(idleTimer);
  idleTimer = setTimeout(() => { if (stopEngine()) setStatus('Engine paused to free memory; it restarts when you edit or render'); }, ENGINE_IDLE_MS);
}
const readyPromise = startEngine().then(() => scheduleIdleStop(), () => {});

function fileBytes(f) {
  if (!f.model) return f.bytes.slice();
  if (f.model.getAlternativeVersionId() === f.version) return f.original.slice();
  let text = f.model.getValue();
  if (!/^utf-?8$/i.test(f.encoding)) {
    text = text.replace(/^(\s*<\?xml[^>]*\bencoding\s*=\s*["'])[A-Za-z0-9._-]+(["'])/, '$1UTF-8$2');
  }
  return new TextEncoder().encode(text);
}

async function render() {
  if (!engineReady || !mainUri) return null;
  if (!files.has(CONFIG_URI)) {
    showMessages([{ severity: 'ERROR', message: `No ${CONFIG_URI} in the workspace. Load an example or create one (see Documentation).` }]);
    return null;
  }
  ui.render.disabled = true;
  clearTimeout(idleTimer);
  if (!engine) setStatus('Starting engine…');
  try {
    await startEngine();
  } catch {
    ui.render.disabled = false;
    return null;
  }
  setStatus('Rendering…');
  const payload = [...files.values()].map((f) => ({ uri: f.uri, bytes: fileBytes(f).buffer }));
  const id = ++seq;
  const result = await new Promise((resolve) => {
    pending.set(id, resolve);
    engine.worker.postMessage({ id, type: 'render', files: payload, input: mainUri, config: CONFIG_URI }, payload.map((p) => p.bytes));
  });
  scheduleIdleStop();
  lastResult = result;
  ui.render.disabled = false;
  markErrors(result);
  ui.pages.classList.toggle('stale', !result.ok); // keep the last good PDF visible, but dimmed
  ui.pages.title = result.ok ? '' : 'Last successful render (the current document has errors)';
  if (result.ok) {
    const pdf = new Uint8Array(result.pdf);
    if (pdfUrl) URL.revokeObjectURL(pdfUrl);
    pdfUrl = URL.createObjectURL(new Blob([pdf], { type: 'application/pdf' }));
    lastPdf = pdf;
    try {
      await renderPreview(pdf);
    } catch (e) {
      result.events.push({ severity: 'WARN', id: 'preview', message: `Preview failed (${e.message || e}); use Open or Download.` });
    }
    ui.open.href = pdfUrl;
    ui.open.hidden = false;
    ui.download.href = pdfUrl;
    ui.download.download = displayName(mainUri).split('/').pop().replace(/\.fo$/, '') + '.pdf';
    ui.download.hidden = false;
    const pages = (new TextDecoder('latin1').decode(pdf).match(/\/Type\s*\/Page[^s]/g) || []).length;
    const warn = result.events.filter((e) => e.severity !== 'INFO').length;
    setStatus(`Rendered in ${result.ms} ms: ${pages} page(s), ${(pdf.length / 1024).toFixed(0)} KB` +
      (warn ? `, ${warn} message(s)` : ''), 'ok');
    showMessages(result.events);
  } else {
    setStatus('Render failed: see messages', 'error');
    // FOP also reports the failure as a FATAL event with the same text; show it once
    const events = result.events.filter((e) => !result.error.message.includes(e.message));
    showMessages([{ severity: 'ERROR', message: result.error.message, line: result.error.line, column: result.error.column,
      detail: result.error.type }, ...events]);
  }
  return result;
}
ui.render.onclick = () => render();
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); render(); }
});

// ---------- preview (pdf.js: same look in every browser, also where no built-in PDF viewer exists) ----------
async function renderPreview(pdf) {
  const generation = ++previewGeneration;
  await pdfData.catch(() => {});
  const task = pdfjs.getDocument({
    data: pdf.slice(), worker: pdfWorker, useWorkerFetch: false, BinaryDataFactory: MemoryDataFactory,
  });
  const doc = await task.promise;
  const width = Math.max(200, ui.pages.clientWidth - 32);
  const dpr = window.devicePixelRatio || 1;
  const canvases = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const base = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: width / base.width });
    const canvas = document.createElement('canvas');
    canvas.width = Math.floor(viewport.width * dpr);
    canvas.height = Math.floor(viewport.height * dpr);
    canvas.style.width = `${Math.floor(viewport.width)}px`;
    canvas.style.height = `${Math.floor(viewport.height)}px`;
    canvas.setAttribute('aria-label', `Page ${n} of ${doc.numPages}`);
    await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport, transform: dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : null }).promise;
    if (generation !== previewGeneration) { task.destroy(); return; } // a newer render superseded this one
    canvases.push(canvas);
  }
  task.destroy();
  const scroll = ui.pages.scrollTop;
  ui.pages.replaceChildren(...canvases);
  ui.pages.scrollTop = scroll;
  ui.placeholder.hidden = true;
  previewPages = canvases.length;
}
let resizeTimer;
new ResizeObserver(() => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (lastPdf) renderPreview(lastPdf); }, 200);
}).observe(ui.pages);

// ---------- messages ----------
function showMessages(list) {
  ui.messageList.replaceChildren();
  let errors = 0;
  let warns = 0;
  for (const m of list) {
    const li = document.createElement('li');
    const sev = m.severity === 'ERROR' || m.severity === 'FATAL' ? 'error' : m.severity === 'WARN' ? 'warn' : 'info';
    if (sev === 'error') errors++; else if (sev === 'warn') warns++;
    li.className = sev;
    const text = `${m.severity ?? 'INFO'}  ${m.message}${m.detail ? `  [${m.detail}]` : ''}`;
    if (m.line) {
      const a = document.createElement('a');
      a.textContent = `line ${m.line}${m.column ? ':' + m.column : ''}`;
      a.title = 'Show in editor';
      a.onclick = () => reveal(m.line, m.column);
      li.append(a, document.createTextNode('  ' + text));
    } else {
      li.textContent = text;
    }
    ui.messageList.append(li);
  }
  ui.messageCount.textContent = String(list.length);
  ui.messageCount.className = 'count' + (errors ? ' has-error' : warns ? ' has-warn' : '');
  ui.messages.open = errors > 0 || (list.length > 0 && ui.messages.open);
}

function reveal(line, column = 1) {
  if (mainUri && activeUri !== mainUri) open(mainUri);
  editor.revealLineInCenter(line);
  editor.setPosition({ lineNumber: line, column: column || 1 });
  editor.focus();
}

function markErrors(result) {
  for (const f of files.values()) if (f.model) monaco.editor.setModelMarkers(f.model, 'fop', []);
  const model = files.get(mainUri)?.model;
  if (!model) return;
  const items = [...(result.ok ? [] : [{ severity: 'ERROR', message: result.error.message, line: result.error.line, column: result.error.column }]),
    ...result.events];
  monaco.editor.setModelMarkers(model, 'fop', items.filter((m) => m.line).map((m) => ({
    severity: m.severity === 'WARN' ? monaco.MarkerSeverity.Warning : monaco.MarkerSeverity.Error,
    message: m.message, startLineNumber: m.line, endLineNumber: m.line,
    startColumn: Math.max(1, (m.column || 1) - 1), endColumn: (m.column || 1) + 1,
  })));
}

function setStatus(text, kind = '') {
  ui.status.textContent = text;
  ui.status.className = 'status' + (kind ? ' ' + kind : '');
}
function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ---------- start ----------
(async () => {
  await loadManifest();
  const fromHash = decodeURIComponent((location.hash.match(/example=([^&]+)/) || [])[1] || '');
  const start = manifest.documents.some((d) => d.path === fromHash) ? fromHash : 'showcase/welcome.fo';
  const loaded = loadExample(start);
  await readyPromise;
  await loaded;
  if (!lastResult) await render();
})();

// Hooks for automated tests (scripts/site-test.js)
window.__playground = {
  monaco, editor, files,
  get ready() { return engineReady; },
  get engineRunning() { return !!engine; },
  get engineStarts() { return engineStarts; },
  stopEngine,
  get lastResult() { return lastResult; },
  get mainUri() { return mainUri; },
  get previewPages() { return previewPages; },
  loadExample, render, open,
};
