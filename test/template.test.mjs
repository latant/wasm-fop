// wasm-fop/template: JSX runtime and fo`` tagged template (npm/src/template.js). JSX is written as the calls the
// compiler emits (jsx(type, props)), so this runs without a build step; scripts/npm-test.js compiles real TSX.
import test from 'node:test';
import assert from 'node:assert';
import { createRequire } from 'node:module';
import { jsx, jsxs, Fragment, h, fo, raw, render, isNode } from '../npm/src/template.js';

const FO_NS = 'xmlns:fo="http://www.w3.org/1999/XSL/Format"';
const FOX_NS = 'xmlns:fox="http://xmlgraphics.apache.org/fop/extensions"';

test('elements, attributes, children; empty elements self-close', () => {
  const n = jsxs('fo:block', { 'font-size': '12pt', 'space-after': 6, children: ['a', jsx('fo:inline', { 'font-weight': 'bold', children: 'b' }), jsx('fo:leader', {})] });
  assert.ok(isNode(n));
  assert.equal(String(n), '<fo:block font-size="12pt" space-after="6">a<fo:inline font-weight="bold">b</fo:inline><fo:leader/></fo:block>');
});

test('text and attribute values are escaped; trusted XML only through raw()', () => {
  const evil = `</fo:block><fo:block>"&'`;
  assert.equal(String(jsx('fo:block', { id: evil, children: evil })),
    '<fo:block id="&lt;/fo:block&gt;&lt;fo:block&gt;&quot;&amp;&apos;">&lt;/fo:block&gt;&lt;fo:block&gt;&quot;&amp;&apos;</fo:block>');
  assert.equal(String(fo`<fo:block color="${'"red"'}">${evil}</fo:block>`), '<fo:block color="&quot;red&quot;">&lt;/fo:block&gt;&lt;fo:block&gt;&quot;&amp;&apos;</fo:block>');
  assert.equal(String(jsx('fo:block', { children: raw('<fo:inline/>') })), '<fo:block><fo:inline/></fo:block>');
});

test('null, undefined and booleans render nothing; 0 renders; arrays and fragments flatten', () => {
  const n = jsx('fo:block', { children: [null, undefined, false, true, 0, ['x', ['y']], jsx(Fragment, { children: ['z', null] })] });
  assert.equal(String(n), '<fo:block>0xyz</fo:block>');
  assert.equal(String(jsx('fo:block', { id: null, color: undefined, 'font-size': false })), '<fo:block/>');
});

test('components are called with props; key is ignored', () => {
  const Row = ({ name, children }) => jsx('fo:table-row', { children: jsx('fo:table-cell', { children: jsxs('fo:block', { children: [name, children] }) }) });
  const out = String(jsx('fo:table-body', { children: ['a', 'b'].map((name) => jsx(Row, { name, children: '!' }, name)) }));
  assert.equal(out, '<fo:table-body><fo:table-row><fo:table-cell><fo:block>a!</fo:block></fo:table-cell></fo:table-row><fo:table-row><fo:table-cell><fo:block>b!</fo:block></fo:table-cell></fo:table-row></fo:table-body>');
  assert.equal(String(jsx(() => null, {})), '');
  assert.equal(String(h('fo:block', { color: 'red' }, 'a', h('fo:inline', null, 'b'))), '<fo:block color="red">a<fo:inline>b</fo:inline></fo:block>');
});

test('compound properties as objects (JSX names cannot contain dots)', () => {
  assert.equal(String(jsx('fo:block', { 'keep-together': { 'within-page': 'always' }, 'space-before': { minimum: '2pt', optimum: '4pt' } })),
    '<fo:block keep-together.within-page="always" space-before.minimum="2pt" space-before.optimum="4pt"/>');
});

test('namespaces: fo:/fox: on fo:root, SVG and xlink on <svg>, explicit ones kept', () => {
  assert.equal(String(jsx('fo:root', {})), `<fo:root ${FO_NS} ${FOX_NS}/>`);
  assert.equal(String(jsx('svg', { width: 10 })), '<svg xmlns="http://www.w3.org/2000/svg" width="10" xmlns:xlink="http://www.w3.org/1999/xlink"/>');
  assert.equal(String(jsx('fo:root', { 'xmlns:fo': 'http://www.w3.org/1999/XSL/Format', 'xmlns:fox': 'x' })), '<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format" xmlns:fox="x"/>');
});

test('render(): XML declaration; namespaces added to a fo:root written as fo``', () => {
  assert.equal(render(jsx('fo:root', {})), `<?xml version="1.0" encoding="UTF-8"?>\n<fo:root ${FO_NS} ${FOX_NS}/>`);
  assert.equal(render(fo`
    <fo:root><fo:layout-master-set/></fo:root>`), `<?xml version="1.0" encoding="UTF-8"?>\n<fo:root ${FO_NS} ${FOX_NS}><fo:layout-master-set/></fo:root>`);
  assert.equal(render(fo`<fo:root ${raw(FO_NS)}/>`), `<?xml version="1.0" encoding="UTF-8"?>\n<fo:root ${FOX_NS} ${FO_NS}/>`);
  assert.equal(render(fo`<?xml version="1.0"?><fo:root/>`), '<?xml version="1.0"?><fo:root/>', 'own declaration: left alone');
});

test('fo`` nests, joins arrays, mixes with JSX', () => {
  const items = ['a', 'b<'];
  assert.equal(String(fo`<fo:list-block>${items.map((i) => fo`<fo:list-item>${i}</fo:list-item>`)}</fo:list-block>`),
    '<fo:list-block><fo:list-item>a</fo:list-item><fo:list-item>b&lt;</fo:list-item></fo:list-block>');
  assert.equal(String(fo`<fo:block>${jsx('fo:inline', { children: 1 })}${null}${false}${0}</fo:block>`), '<fo:block><fo:inline>1</fo:inline>0</fo:block>');
  assert.equal(String(jsx('fo:block', { children: fo`<fo:inline/>` })), '<fo:block><fo:inline/></fo:block>');
});

test('mistakes fail loudly with the place named', () => {
  assert.throws(() => jsx('fo:block', { children: { a: 1 } }), /<fo:block> got a plain object/);
  assert.throws(() => jsx('fo:block', { children: new Date() }), /<fo:block> got a Date/);
  assert.throws(() => jsx('fo:block', { children: Promise.resolve() }), /got a Promise/);
  assert.throws(() => jsx(async function Invoice() { return null; }, {}), /component Invoice returned a Promise/);
  assert.throws(() => jsx('fo:block', { 'font-size': ['1'] }), /<fo:block font-size> got an array/);
  assert.throws(() => jsx('fo:block', { 'font-size': true }), /no boolean attributes/);
  assert.throws(() => jsx('fo:block', { 'font size': '1' }), /invalid attribute name/);
  assert.throws(() => jsx('fo:block', { 'font-size': NaN }), /got NaN/);
  assert.throws(() => jsx('fo:bl ock', {}), /invalid element/);
  assert.throws(() => jsx('fo:block', { children: 'a\u0001b' }), /U\+0001 is not allowed in XML/);
  assert.throws(() => jsx('fo:block', { children: '\uD800' }), /U\+D800/);
  assert.throws(() => fo('<fo:block/>'), /fo is a tag/);
  assert.equal(String(jsx('fo:block', { children: 'tab\there 😀' })), '<fo:block>tab\there 😀</fo:block>', 'tabs and astral characters are fine');
});

test('nodes from separately bundled copies are recognized (ESM and CommonJS builds)', () => {
  const require = createRequire(import.meta.url);
  let cjs;
  try { cjs = require('../npm/dist/template.cjs'); } catch { return; } // built by scripts/build-npm.js; npm-test covers it too
  assert.equal(String(jsx('fo:block', { children: cjs.fo`<fo:inline/>` })), '<fo:block><fo:inline/></fo:block>');
  assert.equal(String(cjs.jsx('fo:block', { children: fo`<fo:inline/>` })), '<fo:block><fo:inline/></fo:block>');
});

test('a JSX document renders to a PDF with wasm-fop', async () => {
  const require = createRequire(import.meta.url);
  const createFop = require('../dist/fop.js');
  const fop = await createFop({ logLevel: 'off' });
  const lines = [{ name: 'Widget & <Co>', total: 3 }, { name: 'Gadget', total: 4.5 }];
  const doc = jsxs('fo:root', { children: [
    jsx('fo:layout-master-set', { children: jsx('fo:simple-page-master', { 'master-name': 'A4', 'page-width': '210mm', 'page-height': '297mm', margin: '2cm', children: jsx('fo:region-body', {}) }) }),
    jsx('fo:page-sequence', { 'master-reference': 'A4', children: jsx('fo:flow', { 'flow-name': 'xsl-region-body', children: [
      jsx('fo:block', { 'font-size': '18pt', 'fox:alt-text': 'Title', children: 'Invoice' }),
      lines.map((l) => jsx('fo:block', { 'keep-together': { 'within-page': 'always' }, children: [l.name, ': ', l.total.toFixed(2)] })),
      jsx('fo:block', { children: jsx('fo:instream-foreign-object', { children: jsx('svg', { width: '10pt', height: '10pt', children: jsx('rect', { width: 10, height: 10, fill: 'red' }) }) }) }),
    ] }) }),
  ] });
  fop.setFile('invoice.fo', render(doc));
  const events = [];
  const pdf = fop.transform({ input: 'invoice.fo', onEvent: (e) => events.push(e), failOnError: true });
  assert.equal(new TextDecoder().decode(pdf.subarray(0, 5)), '%PDF-');
  assert.deepEqual(events.filter((e) => e.severity !== 'INFO').map((e) => e.id), []);
});
