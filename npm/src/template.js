// wasm-fop/template: write XSL-FO with JSX or with the `fo` tagged template literal. Both produce FoNode values
// (escaped XML) that render() turns into a document string for fop.setFile().
// Plain JavaScript, no dependencies; bundled to dist/template.{mjs,cjs} by scripts/build-npm.js. Types: template.d.mts.

const FO_NS = 'http://www.w3.org/1999/XSL/Format';
const FOX_NS = 'http://xmlgraphics.apache.org/fop/extensions';
const SVG_NS = 'http://www.w3.org/2000/svg';
const XLINK_NS = 'http://www.w3.org/1999/xlink';

// Shared brand (Symbol.for), so nodes made by separately bundled copies of this module are still recognized.
const XML = Symbol.for('wasm-fop.xml');
const proto = { toString() { return this[XML]; } };
const node = (xml) => { const n = Object.create(proto); n[XML] = xml; return n; };
const isNode = (v) => v !== null && typeof v === 'object' && typeof v[XML] === 'string';

// XML 1.0 forbids most control characters and unpaired surrogates even when escaped: fail here with a clear message
// instead of a parser error far from the data.
const INVALID = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };

/** Escapes text for XML element content and attribute values. */
function escape(value) {
  const s = String(value);
  const bad = INVALID.exec(s);
  if (bad) {
    const code = bad[0].codePointAt(0).toString(16).toUpperCase().padStart(4, '0');
    throw new TypeError(`wasm-fop/template: character U+${code} is not allowed in XML (at index ${bad.index} of ${JSON.stringify(s.length > 60 ? s.slice(0, 60) + '…' : s)})`);
  }
  return s.replace(/[&<>"']/g, (c) => ESCAPES[c]);
}

function number(n, where) {
  if (typeof n === 'number' && !Number.isFinite(n)) throw new TypeError(`wasm-fop/template: ${where} got ${n}`);
  return String(n);
}

const NAME = /^[A-Za-z_][\w.\-]*(?::[A-Za-z_][\w.\-]*)?$/;

function describe(v) {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'an array';
  if (typeof v === 'object') return v.constructor && v.constructor !== Object ? `a ${v.constructor.name}` : 'a plain object';
  return typeof v;
}

/** Serializes a child: strings/numbers escaped, nodes as they are, arrays flattened, null/undefined/booleans dropped. */
function child(v, where) {
  if (v === null || v === undefined || typeof v === 'boolean') return '';
  if (typeof v === 'string') return escape(v);
  if (typeof v === 'number' || typeof v === 'bigint') return number(v, where);
  if (isNode(v)) return v[XML];
  if (Array.isArray(v)) { let s = ''; for (const c of v) s += child(c, where); return s; }
  if (typeof v.then === 'function') throw new TypeError(`wasm-fop/template: ${where} got a Promise; load the data first, components are synchronous`);
  throw new TypeError(`wasm-fop/template: ${where} got ${describe(v)}; use a string, a number, an element or an array of them`);
}

const isPlainObject = (v) => v !== null && typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null);

function attribute(tag, name, value) {
  if (value === null || value === undefined || value === false) return '';
  // Compound property as an object (JSX names can't contain dots):
  // keep-together={{ 'within-page': 'always' }} -> keep-together.within-page="always"
  if (isPlainObject(value) && !isNode(value)) {
    let s = '';
    for (const sub in value) s += attribute(tag, `${name}.${sub}`, value[sub]);
    return s;
  }
  if (!NAME.test(name)) throw new TypeError(`wasm-fop/template: <${tag}>: invalid attribute name ${JSON.stringify(name)}`);
  if (value === true) throw new TypeError(`wasm-fop/template: <${tag} ${name}>: XML has no boolean attributes; give a value`);
  if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'bigint') {
    throw new TypeError(`wasm-fop/template: <${tag} ${name}> got ${describe(value)}; use a string or a number`);
  }
  return ` ${name}="${typeof value === 'string' ? escape(value) : number(value, `<${tag} ${name}>`)}"`;
}

function element(type, props, key) {
  if (typeof type === 'function') {
    const out = type(props ?? {});
    if (out && typeof out.then === 'function') throw new TypeError(`wasm-fop/template: component ${type.name || '(anonymous)'} returned a Promise; load the data first, components are synchronous`);
    return node(child(out, `component ${type.name || '(anonymous)'}`));
  }
  if (typeof type !== 'string' || !NAME.test(type)) throw new TypeError(`wasm-fop/template: invalid element ${JSON.stringify(type)}`);
  let attrs = '';
  let children;
  const declared = new Set();
  for (const name in props) {
    if (name === 'children') { children = props.children; continue; }
    if (name === 'key') continue;
    if (name.startsWith('xmlns')) declared.add(name);
    attrs += attribute(type, name, props[name]);
  }
  // Namespace declarations the author should not have to write: fo: (and fox:) on fo:root, SVG on <svg>.
  if (type === 'fo:root') {
    if (!declared.has('xmlns:fo')) attrs = ` xmlns:fo="${FO_NS}"` + attrs;
    if (!declared.has('xmlns:fox')) attrs += ` xmlns:fox="${FOX_NS}"`;
  } else if (type === 'svg') {
    if (!declared.has('xmlns')) attrs = ` xmlns="${SVG_NS}"` + attrs;
    if (!declared.has('xmlns:xlink')) attrs += ` xmlns:xlink="${XLINK_NS}"`;
  }
  const content = child(children, `<${type}>`);
  return node(content === '' ? `<${type}${attrs}/>` : `<${type}${attrs}>${content}</${type}>`);
}

/** JSX automatic runtime entry points (jsxImportSource: "wasm-fop"). */
export const jsx = (type, props, key) => element(type, props, key);
export const jsxs = jsx;
export const jsxDEV = (type, props, key) => element(type, props, key);
/** <>...</>: children without a wrapping element. */
export function Fragment(props) { return node(child(props?.children, 'Fragment')); }
/** Classic runtime (/** @jsx h *\/ pragma): h(type, props, ...children). */
export function h(type, props, ...children) {
  return element(type, children.length ? { ...props, children } : { ...props });
}

/**
 * Tagged template: fo`<fo:block>${name}</fo:block>`. Interpolated strings and numbers are escaped (safe in element
 * content and in quoted attribute values), nested fo`` results and JSX elements are inserted as they are, arrays are
 * joined, null/undefined/false are dropped.
 */
export function fo(strings, ...values) {
  if (!Array.isArray(strings) || !Array.isArray(strings.raw)) throw new TypeError('wasm-fop/template: fo is a tag: fo`<fo:block>…</fo:block>`');
  let s = strings[0];
  for (let i = 0; i < values.length; i++) s += child(values[i], `fo\`\` value \${${i}}`) + strings[i + 1];
  return node(s);
}

/** Inserts trusted XML as it is (no escaping): raw('<fo:inline>…</fo:inline>'). Never pass user data. */
export function raw(xml) {
  if (typeof xml !== 'string') throw new TypeError('wasm-fop/template: raw() takes a string');
  return node(xml);
}

/**
 * The document as a string for fop.setFile(): XML declaration, then the content. A fo:root written in an fo``
 * template gets its namespace declarations here when it has none.
 */
export function render(content) {
  let xml = child(content, 'render()').trimStart();
  if (xml.startsWith('<?xml')) return xml;
  const root = /^<fo:root(?=[\s/>])([^>]*)>/.exec(xml);
  if (root) {
    let decl = '';
    if (!/\sxmlns:fo\s*=/.test(root[1])) decl += ` xmlns:fo="${FO_NS}"`;
    if (!/\sxmlns:fox\s*=/.test(root[1])) decl += ` xmlns:fox="${FOX_NS}"`;
    xml = '<fo:root' + decl + xml.slice('<fo:root'.length);
  }
  return '<?xml version="1.0" encoding="UTF-8"?>\n' + xml;
}

/** True for values made by JSX, fo``, raw() or Fragment. */
export { isNode };
