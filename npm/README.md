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

const fop = await createFop();          // loads the 28 MB engine (7 MB with brotli), about 0.35 s after download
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
  <base>file:///</base>
  <font-base>file:///</font-base>
  <use-cache>false</use-cache>
  <renderers>
    <renderer mime="application/pdf">
      <disable-srgb-colorspace>true</disable-srgb-colorspace>
      <filterList><value>null</value></filterList>   <!-- required: no stream compression in wasm yet -->
      <fonts>
        <font embed-url="fonts/Roboto.ttf" kerning="yes" embedAsType="truetype">
          <font-triplet name="Roboto" style="normal" weight="normal"/>
        </font>
      </fonts>
    </renderer>
  </renderers>
</fop>
```

Without `config`, a built-in default is used: the 14 standard PDF fonts (Helvetica, Times, Courier, ...) and the
settings above.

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
import createFop from 'https://cdn.jsdelivr.net/npm/wasm-fop@0.1.1/dist/fop.mjs';
const fop = await createFop();          // fetches fop.js.wasm from the same CDN directory
```

Pin an exact version: `fop.mjs` and `fop.js.wasm` must come from the same release, and CDNs cache version ranges
(`@0.1`) per file.

Browsers need WasmGC and Wasm exception handling: Chrome/Edge 119+, Firefox 120+, Safari 18.2+. If you serve the
files yourself, serve `.wasm` as `application/wasm` (and compressed, it shrinks from 28 MB to 7 MB with brotli).

## API

| Call | |
|---|---|
| `await createFop(options?)` | Load the engine. Options: `wasmPath` (URL/path of `fop.js.wasm`), `wasm` (the engine as bytes or a compiled `WebAssembly.Module`, then nothing is fetched), `logLevel`. One instance per thread; reuse it. |
| `fop.setFile(uri, data)` | Register or replace a resource. |
| `fop.removeFile(uri)`, `fop.clearFiles()` | Remove one or all resources. |
| `fop.transform({ input, config?, onEvent?, failOnError? })` | Render to PDF (`Uint8Array`). Throws `FopError`. |
| `fop.setLogLevel(level)` | Java console logging: `'off'` (default), `'error'`, `'warn'`, `'info'`, `'debug'`. |

TypeScript types are included.

## Good to know

- **Input:** XSL-FO only. External DTDs, entities and stylesheets are never loaded; run XSLT before calling wasm-fop.
- **Output:** PDF only, with uncompressed streams for now (larger files than stock FOP).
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
