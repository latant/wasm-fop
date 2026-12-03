// API behaviour of dist/fop.js: results, errors (FopError), events. Run: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const createFop = require('../dist/fop.js');
const zlib = require('zlib');

/** PDF as text with every FlateDecode stream inflated (content streams are compressed). */
const pdfText = (pdf) => {
  const s = Buffer.from(pdf).toString('latin1');
  let out = s;
  for (const m of s.matchAll(/\/FlateDecode[^]*?>>\s*stream\r?\n/g)) {
    const start = m.index + m[0].length;
    const end = s.indexOf('endstream', start);
    try { out += zlib.inflateSync(Buffer.from(s.slice(start, end).replace(/\r?\n$/, ''), 'latin1')).toString('latin1'); } catch { /* not this stream */ }
  }
  return out;
};

const config = fs.readFileSync('examples/config.xconf');
const fo = (body, extra = '') => new TextEncoder().encode(`<?xml version="1.0"?>${extra}
<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format">
  <fo:layout-master-set><fo:simple-page-master master-name="p" page-width="10cm" page-height="10cm"><fo:region-body/></fo:simple-page-master></fo:layout-master-set>
  <fo:page-sequence master-reference="p"><fo:flow flow-name="xsl-region-body">${body}</fo:flow></fo:page-sequence>
</fo:root>`);

let fop;
test.before(async () => {
  fop = await createFop();
  fop.setFile('file:///config.xconf', config);
  fop.setFile('file:///graphics/fop.jpg', fs.readFileSync('examples/graphics/fop.jpg'));
});
const render = (bytes, opts = {}) => {
  fop.setFile('file:///t.fo', bytes);
  return fop.transform({ input: 'file:///t.fo', config: 'file:///config.xconf', ...opts });
};

test('renders a PDF', () => {
  const pdf = render(fo('<fo:block>Hello</fo:block><fo:block><fo:external-graphic src="file:///graphics/fop.jpg"/></fo:block>'));
  assert.equal(new TextDecoder().decode(pdf.subarray(0, 5)), '%PDF-');
});

test('malformed XML: FopError with parser message and position', () => {
  assert.throws(() => render(new TextEncoder().encode('<?xml version="1.0"?>\n<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format">\n  <oops>\n</fo:root>')), (e) => {
    assert.equal(e.name, 'FopError');
    assert.ok(e instanceof createFop.FopError);
    assert.match(e.message, /oops/);
    assert.equal(e.type, 'org.xml.sax.SAXParseException');
    assert.equal(e.line, 4);
    assert.ok(e.causes.length >= 1);
    return true;
  });
});

test('invalid FO structure: FopError from FOP validation', () => {
  assert.throws(() => render(fo('<fo:flow flow-name="x"/>')), (e) => {
    assert.equal(e.name, 'FopError');
    assert.match(e.message, /^file:\/\/\/t\.fo:4:\d+: "fo:flow" is not a valid child/);
    assert.match(e.type, /ValidationException/);
    assert.equal(e.line, 4);
    assert.ok(e.column > 0);
    return true;
  });
});

test('missing input / config: clear FopError', () => {
  assert.throws(() => fop.transform({ input: 'file:///nope.fo', config: 'file:///config.xconf' }),
    { name: 'FopError', message: 'Input document not registered: file:///nope.fo' });
  fop.setFile('file:///t.fo', fo('<fo:block/>'));
  assert.throws(() => fop.transform({ input: 'file:///t.fo', config: 'file:///missing.xconf' }),
    { name: 'FopError', message: 'Configuration not registered: file:///missing.xconf' });
});

test('missing image: event by default, FopError with failOnError', () => {
  const doc = fo('<fo:block><fo:external-graphic src="file:///graphics/missing.png"/></fo:block>');
  const seen = [];
  const pdf = render(doc, { onEvent: (ev) => seen.push(ev) });
  assert.ok(pdf.length > 0);
  const ev = seen.find((e) => e.id.endsWith('imageNotFound'));
  assert.ok(ev, JSON.stringify(seen));
  assert.equal(ev.severity, 'ERROR');
  assert.match(ev.message, /missing\.png/);
  assert.equal(ev.line, 4);
  assert.throws(() => render(doc, { failOnError: true }), (e) => {
    assert.equal(e.name, 'FopError');
    assert.match(e.message, /missing\.png/);
    assert.ok(e.events.length >= 1);
    return true;
  });
});

test('external entity is not loaded, reported as warning event', () => {
  const seen = [];
  render(fo('<fo:block>&ext;</fo:block>', '<!DOCTYPE fo:root [<!ENTITY ext SYSTEM "file:///etc/passwd">]>'), { onEvent: (e) => seen.push(e) });
  const ev = seen.find((e) => e.id === 'xml.externalEntityIgnored');
  assert.ok(ev, JSON.stringify(seen));
  assert.equal(ev.severity, 'WARN');
});

test('argument validation: TypeError before entering wasm', () => {
  assert.throws(() => fop.setFile('file:///x', 42), TypeError);
  assert.throws(() => fop.setFile('', new Uint8Array(1)), TypeError);
  assert.throws(() => fop.transform({ input: 42 }), TypeError);
  assert.throws(() => fop.transform(), TypeError);
  assert.throws(() => fop.setLogLevel('loud'), { name: 'FopError', message: /Unknown log level/ });
});

test('instance stays usable after errors', () => {
  assert.throws(() => render(new TextEncoder().encode('<broken')));
  const pdf = render(fo('<fo:block>again</fo:block>'));
  assert.equal(new TextDecoder().decode(pdf.subarray(0, 5)), '%PDF-');
});

test('createFop({ wasm }): starts from bytes or a compiled module, no file access needed', async () => {
  const bytes = fs.readFileSync('dist/fop.js.wasm');
  const module = await WebAssembly.compile(bytes);
  for (const wasm of [bytes, new Uint8Array(bytes).buffer, module]) {
    const other = await createFop({ wasm, wasmPath: 'file:///nonexistent/fop.js.wasm' });
    other.setFile('file:///config.xconf', config);
    other.setFile('file:///t.fo', fo('<fo:block>Hi</fo:block>'));
    const pdf = other.transform({ input: 'file:///t.fo', config: 'file:///config.xconf' });
    assert.equal(new TextDecoder().decode(pdf.subarray(0, 5)), '%PDF-');
  }
  await assert.rejects(() => createFop({ wasm: 'fop.js.wasm' }), TypeError);
});

test('conveniences: string data, bare file names, built-in default config', () => {
  fop.setFile('plain.fo', new TextDecoder().decode(fo('<fo:block font-family="Helvetica">Grüße</fo:block>')));
  fop.setFile('/raw.bin', new Uint16Array([1, 2]).buffer);
  const events = [];
  const pdf = fop.transform({ input: 'plain.fo', onEvent: (e) => events.push(e) }); // no config: default
  const text = pdfText(pdf);
  assert.equal(text.slice(0, 5), '%PDF-');
  assert.match(text, /Gr\\374\\337e|Grüße/);                                     // UTF-8 string decoded correctly
  assert.match(text, /FlateDecode/);                                            // default config compresses, like FOP
  assert.equal(events.filter((e) => e.severity !== 'WARN').length, 0);
  assert.throws(() => fop.transform({ input: 'missing.fo' }), { name: 'FopError', message: /file:\/\/\/missing\.fo/ });
  fop.removeFile('plain.fo');
  assert.throws(() => fop.transform({ input: 'file:///plain.fo' }), { name: 'FopError' });
});

test('resources added, replaced or reconfigured between renders take effect', () => {
  const doc = fo('<fo:block><fo:external-graphic src="file:///swap.png"/></fo:block>');
  const run = () => { const events = []; const pdf = render(doc, { onEvent: (e) => events.push(e) }); return { pdf: new TextDecoder('latin1').decode(pdf), events }; };
  fop.removeFile('file:///swap.png');
  const missing = run();
  assert.ok(missing.events.some((e) => /imageNotFound/.test(e.id)), 'missing image reported');
  fop.setFile('file:///swap.png', fs.readFileSync('examples/graphics/asf-logo.png'));
  const added = run();
  assert.ok(!added.events.some((e) => /imageNotFound/.test(e.id)), 'image added later is found');
  const size = (s) => (s.match(/\/Width (\d+)/) || [])[1];
  fop.setFile('file:///swap.png', fs.readFileSync('examples/graphics/asf-logo-nt.png'));
  fop.setFile('file:///swap.png', fs.readFileSync('examples/graphics/asf-logo.png'));     // same bytes again: no-op
  const same = run();
  assert.equal(size(same.pdf), size(added.pdf));
  fop.setFile('file:///swap.png', fs.readFileSync('examples/graphics/fop.jpg').subarray(0)); // different image
  fop.setFile('file:///swap.png', new Uint8Array(fs.readFileSync('examples/graphics/page.gif')));
  const replaced = run();
  assert.notEqual(size(replaced.pdf), size(added.pdf), 'replaced image is used');
  // config change: a font triplet only the new config defines
  fop.setFile('file:///Roboto.ttf', fs.readFileSync('examples/Roboto.ttf'));
  const robotoDoc = fo('<fo:block font-family="Roboto">Font</fo:block>');
  fop.setFile('file:///plain.xconf', '<fop version="1.0"><base>file:///</base><renderers><renderer mime="application/pdf"><filterList><value>null</value></filterList></renderer></renderers></fop>');
  const withoutFont = (() => { const ev = []; fop.setFile('file:///t.fo', robotoDoc); fop.transform({ input: 'file:///t.fo', config: 'file:///plain.xconf', onEvent: (e) => ev.push(e) }); return ev; })();
  assert.ok(withoutFont.some((e) => /fontSubstituted/.test(e.id)), 'no Roboto without font config');
  fop.setFile('file:///plain.xconf', new TextDecoder().decode(config));
  const ev2 = []; const pdf = new TextDecoder('latin1').decode(fop.transform({ input: 'file:///t.fo', config: 'file:///plain.xconf', onEvent: (e) => ev2.push(e) }));
  assert.ok(!ev2.some((e) => /fontSubstituted/.test(e.id)) && /Roboto/.test(pdf), 'changed config takes effect');
});

test('minimal font config: relative embed-url, no <base>, no <use-cache>', () => {
  fop.setFile('fonts/Roboto.ttf', fs.readFileSync('examples/Roboto.ttf'));
  fop.setFile('min.xconf', '<fop version="1.0"><renderers><renderer mime="application/pdf"><fonts>' +
    '<font embed-url="fonts/Roboto.ttf"><font-triplet name="Roboto" style="normal" weight="normal"/></font>' +
    '</fonts></renderer></renderers></fop>');
  fop.setFile('min.fo', fo('<fo:block font-family="Roboto">Font</fo:block>'));
  const events = [];
  const pdf = new TextDecoder('latin1').decode(fop.transform({ input: 'min.fo', config: 'min.xconf', onEvent: (e) => events.push(e) }));
  assert.ok(!events.some((e) => /fontSubstituted/.test(e.id)), JSON.stringify(events));
  assert.match(pdf, /Roboto/);
});
