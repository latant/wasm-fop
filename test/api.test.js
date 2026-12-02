// API behaviour of dist/fop.js: results, errors (FopError), events. Run: node --test test/
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const createFop = require('../dist/fop.js');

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
  assert.throws(() => fop.setFile('file:///x', 'not bytes'), TypeError);
  assert.throws(() => fop.setFile('', new Uint8Array(1)), TypeError);
  assert.throws(() => fop.transform({ input: 'file:///t.fo' }), TypeError);
  assert.throws(() => fop.transform(), TypeError);
  assert.throws(() => fop.setLogLevel('loud'), { name: 'FopError', message: /Unknown log level/ });
});

test('instance stays usable after errors', () => {
  assert.throws(() => render(new TextEncoder().encode('<broken')));
  const pdf = render(fo('<fo:block>again</fo:block>'));
  assert.equal(new TextDecoder().decode(pdf.subarray(0, 5)), '%PDF-');
});
