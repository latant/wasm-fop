# wasm-fop

**A typesetting engine, not a screenshot.** [Apache FOP](https://xmlgraphics.apache.org/fop/) 2.11 compiled to
WebAssembly: XSL-FO to PDF in the browser and in Node, with no JVM and no server. FOP's own layout engine runs
unmodified, and the output is pixel-identical to FOP on the JVM (checked on 66 test documents in Node, Chromium,
Firefox and WebKit).

[Playground and documentation](https://latant.github.io/wasm-fop/) · [Source](https://github.com/latant/wasm-fop)

```sh
npm install wasm-fop
```

## Usage

```js
import createFop from 'wasm-fop';      // Node: also const createFop = require('wasm-fop')

const fop = await createFop();          // loads the 24 MB engine (6 MB with brotli), about 0.3 s after download
fop.setFile('doc.fo', `<?xml version="1.0"?>
<fo:root xmlns:fo="http://www.w3.org/1999/XSL/Format">
  <fo:layout-master-set>
    <fo:simple-page-master master-name="A4" page-width="210mm" page-height="297mm" margin="2cm">
      <fo:region-body/>
    </fo:simple-page-master>
  </fo:layout-master-set>
  <fo:page-sequence master-reference="A4">
    <fo:flow flow-name="xsl-region-body">
      <fo:block font-family="Helvetica" font-size="24pt">Hello, PDF</fo:block>
    </fo:flow>
  </fo:page-sequence>
</fo:root>`);
const pdf = fop.transform({ input: 'doc.fo' });   // Uint8Array
```

Everything the document uses is supplied by you: wasm-fop never reads the file system or the network.

```js
fop.setFile('config.xconf', configBytes);         // fonts are declared in a FOP configuration
fop.setFile('fonts/Roboto.ttf', fontBytes);       // Uint8Array, ArrayBuffer or string (UTF-8)
fop.setFile('graphics/logo.png', pngBytes);       // <fo:external-graphic src="graphics/logo.png"/>
const pdf = fop.transform({ input: 'doc.fo', config: 'config.xconf' });
```

Names without a scheme mean `file:///<name>`. A minimal configuration with an embedded font:

```xml
<fop version="1.0">
  <renderers>
    <renderer mime="application/pdf">
      <disable-srgb-colorspace>true</disable-srgb-colorspace>
      <fonts>
        <font embed-url="fonts/Roboto.ttf" kerning="yes" embedAsType="truetype">
          <font-triplet name="Roboto" style="normal" weight="normal"/>
        </font>
      </fonts>
    </renderer>
  </renderers>
</fop>
```

Relative URIs in the configuration resolve against `file:///` like the names given to `setFile` (a `<base>` changes
that), and FOP's font cache is always off (there is no disk to keep it on). Without `config`, a built-in default is
used: the 14 standard PDF fonts (Helvetica, Times, Courier, ...) and the settings above.

### Templates: JSX and the fo tag

Write documents as components, like server-side React, but with XSL-FO elements: `wasm-fop/template` has a JSX
runtime and a tagged template literal. Both escape every string you put in, so data can't break the markup.

```tsx
// tsconfig.json: "jsx": "react-jsx", "jsxImportSource": "wasm-fop"   (or a /** @jsxImportSource wasm-fop */ comment)
import createFop from 'wasm-fop';
import { render } from 'wasm-fop/template';

const Line = ({ item }: { item: Item }) => (
  <fo:table-row keep-together={{ 'within-page': 'always' }}>
    <fo:table-cell><fo:block>{item.name}</fo:block></fo:table-cell>
    <fo:table-cell><fo:block text-align="end">{item.total.toFixed(2)}</fo:block></fo:table-cell>
  </fo:table-row>
);

const Invoice = ({ invoice }: { invoice: Invoice }) => (
  <fo:root>
    <fo:layout-master-set>
      <fo:simple-page-master master-name="A4" page-width="210mm" page-height="297mm" margin="2cm">
        <fo:region-body margin-bottom="1cm"/>
        <fo:region-after extent="1cm"/>
      </fo:simple-page-master>
    </fo:layout-master-set>
    <fo:page-sequence master-reference="A4">
      <fo:static-content flow-name="xsl-region-after">
        <fo:block text-align="end">Page <fo:page-number/> of <fo:page-number-citation ref-id="end"/></fo:block>
      </fo:static-content>
      <fo:flow flow-name="xsl-region-body" font-family="Helvetica">
        <fo:block font-size="18pt" space-after="6pt">Invoice {invoice.no}</fo:block>
        <fo:table width="100%" table-layout="fixed">
          <fo:table-header>…</fo:table-header>            {/* repeated on every page */}
          <fo:table-body>{invoice.items.map((item) => <Line item={item}/>)}</fo:table-body>
        </fo:table>
        <fo:block id="end"/>
      </fo:flow>
    </fo:page-sequence>
  </fo:root>
);

const fop = await createFop();
fop.setFile('invoice.fo', render(<Invoice invoice={invoice}/>));
const pdf = fop.transform({ input: 'invoice.fo' });
```

- **The element and property names are XSL-FO's**, so the [XSL 1.1 specification](https://www.w3.org/TR/xsl11/), FOP's
  documentation and existing examples apply as they are. The types are generated from FOP's own tables: all
  elements and properties, with keyword completion and a link to the specification section where there is one. Unknown
  elements, camelCase names, wrong value types and objects used as content are compile errors. TypeScript does not
  check *hyphenated* attribute names, so a typo like `font-sise` compiles, and FOP then reports an `invalidProperty`
  event.
- **Compound properties** (`keep-together.within-page`, `space-before.optimum`, ...) are objects in JSX, which
  doesn't allow dots in names: `space-before={{ minimum: '4pt', optimum: '6pt' }}`.
- **Namespaces are added for you**: `fo:` and `fox:` (FOP extensions such as `fox:alt-text`) on `fo:root`, SVG and
  `xlink` on `<svg>` inside `fo:instream-foreign-object`.
- **Components are plain synchronous functions**: no hooks, state or context. Load data first, then render.
  `null`, `undefined` and booleans render nothing, so `{cond && <fo:block/>}` works. `key` is accepted and ignored.
- **Mistakes fail loudly**: objects, Promises, `NaN` or characters XML can't contain (such as U+0001) throw a
  `TypeError` that names the element or attribute.
- Tested with TypeScript, esbuild and Vite. Babel needs `runtime: 'automatic'`, `importSource: 'wasm-fop'` and
  `throwIfNamespace: false` (it rejects `fo:` names by default). For a classic `jsxFactory`, use `h` and `Fragment`
  from `wasm-fop/template`.

Without a build step, use the `fo` tag. Interpolated values are escaped, and nested `fo` templates and arrays are
inserted as they are:

```js
import { fo, raw, render } from 'wasm-fop/template';

const rows = items.map((i) => fo`<fo:table-row><fo:table-cell><fo:block>${i.name}</fo:block></fo:table-cell></fo:table-row>`);
fop.setFile('list.fo', render(fo`
  <fo:root>
    …<fo:table-body>${rows}</fo:table-body>…
  </fo:root>`));
// raw('<fo:inline>…</fo:inline>') inserts trusted XML without escaping: never pass user data to it
```

`render(node)` returns the document string: an XML declaration, and the `fo:`/`fox:` namespace declarations on a
`fo:root` written without them. JSX elements and `fo` templates can be mixed freely.

### Errors and events

```js
import createFop, { FopError } from 'wasm-fop';

try {
  const pdf = fop.transform({
    input: 'doc.fo',
    onEvent: (e) => console.warn(e.severity, e.message, e.line), // FOP warnings: missing image, overflow, ...
    failOnError: true,                                             // throw instead of a PDF with content missing
  });
} catch (e) {
  if (e instanceof FopError) console.error(e.message, e.line, e.column, e.type, e.causes);
}
```

### Browser

`transform` is synchronous, so run it in a Web Worker to keep the page responsive:

```js
// fop-worker.js (module worker)
import createFop from 'wasm-fop';
const ready = createFop();               // set onmessage right away: messages sent while loading are not lost
self.onmessage = async ({ data }) => {
  const fop = await ready;
  for (const [name, bytes] of Object.entries(data.files)) fop.setFile(name, bytes);
  const pdf = fop.transform({ input: data.input, config: data.config });
  self.postMessage(pdf, [pdf.buffer]);
};
```

Bundlers that support `new URL('./file', import.meta.url)` (Vite, webpack 5, Parcel, Rollup with a URL plugin) emit
`fop.js.wasm` automatically. Without a bundler, load it straight from a CDN:

```js
import createFop from 'https://cdn.jsdelivr.net/npm/wasm-fop@0.2.1/dist/fop.mjs';
import { fo, render } from 'https://cdn.jsdelivr.net/npm/wasm-fop@0.2.1/dist/template.mjs';
const fop = await createFop();          // fetches fop.js.wasm from the same CDN directory
```

Pin an exact version: `fop.mjs` and `fop.js.wasm` must come from the same release, and CDNs cache version ranges
(`@0.1`) per file.

Needs WasmGC and Wasm exception handling with exnref: Node 24.15+, Deno 2.3.2+, Chrome/Edge 137+, Firefox 131+,
Safari 18.4+. If you serve the files yourself, serve `.wasm` as `application/wasm` (and compressed, it shrinks from 24 MB to 6 MB with brotli).

## API

| Call | |
|---|---|
| `await createFop(options?)` | Load the engine. Options: `wasmPath` (URL/path of `fop.js.wasm`), `wasm` (the engine as bytes or a compiled `WebAssembly.Module`, then nothing is fetched), `logLevel`. One instance per thread; reuse it. |
| `fop.setFile(uri, data)` | Register or replace a resource. |
| `fop.removeFile(uri)`, `fop.clearFiles()` | Remove one or all resources. |
| `fop.transform({ input, config?, onEvent?, failOnError? })` | Render to PDF (`Uint8Array`). Throws `FopError`. |
| `fop.setLogLevel(level)` | Java console logging: `'off'` (default), `'error'`, `'warn'`, `'info'`, `'debug'`. |
| `render(node)`, ``fo`…` ``, `raw(xml)`, `h`, `Fragment` | From `wasm-fop/template`: see [Templates](#templates-jsx-and-the-fo-tag). JSX runtime: `wasm-fop/jsx-runtime`. |

TypeScript types are included.

## Good to know

- **Input:** XSL-FO only. External DTDs, entities and stylesheets are never loaded; run XSLT before calling wasm-fop.
- **Output:** PDF only (compressed streams, like stock FOP).
- **Fonts:** embedded TrueType/OpenType fonts from your configuration, plus the 14 standard PDF fonts. No system fonts.
- **Memory:** an instance uses a few hundred MB while rendering, mostly code the JavaScript engine compiles from the
  wasm. To give it back, end the worker that holds it; keep the wasm bytes and pass them as `wasm` to start again
  without network.
- **Same as FOP:** the XSL-FO you write and the PDF you get are those of Apache FOP 2.11, so
  [FOP's documentation](https://xmlgraphics.apache.org/fop/2.11/) applies.

## License

Apache-2.0. The engine contains compiled code from Apache FOP, Batik, XML Graphics Commons and other Apache
projects, JZlib (BSD) and the OpenJDK class library (GPLv2 with Classpath Exception); see
[THIRD-PARTY-NOTICES.md](THIRD-PARTY-NOTICES.md).
