# wasm-fop: Apache FOP compiled to WebAssembly

This project compiles [Apache FOP](https://xmlgraphics.apache.org/fop/) 2.11 (XSL-FO → PDF) to WebAssembly with the
GraalVM Native Image **Web Image** backend (`--tool:svm-wasm`). The goal is reliable PDF rendering from JavaScript
(Node and browser) with no JVM and no server.

**Try it in your browser: [latant.github.io/wasm-fop](https://latant.github.io/wasm-fop/)**: playground (edit XSL-FO,
render to PDF locally, no server) and [documentation](https://latant.github.io/wasm-fop/docs.html).

## A typesetting engine, not a screenshot

**Made for documents.** HTML was designed for scrolling screens, so turning it into pages means working around the medium: print dialogs,
canvas snapshots, page-break heuristics. XSL-FO was designed for the page. Apache FOP has typeset invoices, contracts,
manuals and statements for over two decades, with Knuth-style line breaking, keeps and widows, tables that break
cleanly across pages, running headers and page references. wasm-fop brings that engine to the browser unchanged: the
same input gives the same PDF in every browser, in Node and on the JVM.

The trade-off is verbosity: XSL-FO is explicit markup, not shorthand. In return it is an open W3C standard, documented
in depth by the specification, FOP's own documentation and two decades of examples. That makes it predictable to
write, for people and for coding agents alike.

**Status (2026-12-02, Oracle GraalVM 25.6.5.1, FOP 2.11):** all **65/65** test documents render in wasm, in
**Node and in Chromium, Firefox and WebKit**. In every runtime they are **pixel-identical** to stock FOP on the JVM.
55/65 are also byte-identical once timestamps are removed (see [Verification](#verification)).

## Install

```bash
npm install wasm-fop
```

Or straight from a CDN in the browser, no install:
`import createFop from 'https://cdn.jsdelivr.net/npm/wasm-fop@0.2.1/dist/fop.mjs'` (also on unpkg and esm.sh; the
wasm is loaded from the same place). Pin an exact version: the JS and the wasm must come from the same release, and
CDNs cache version ranges per file. The package (`npm/`, built by `scripts/build-npm.js`) contains the engine, ESM and
CommonJS entry points, TypeScript types and the licenses of everything compiled in. Its README is
[npm/README.md](npm/README.md).

## Usage

Node (CommonJS, `dist/fop.js`):

```js
const createFop = require('./dist/fop.js');
const fop = await createFop();                       // ~0.3 s: loads and instantiates the 24 MB wasm
fop.setFile('file:///config.xconf', configBytes);    // Uint8Array
fop.setFile('file:///Roboto.ttf', fontBytes);
fop.setFile('file:///graphics/logo.png', pngBytes);
fop.setFile('file:///doc.fo', foBytes);
const pdf = fop.transform({ input: 'file:///doc.fo', config: 'file:///config.xconf' }); // Uint8Array
fop.removeFile('file:///doc.fo'); fop.clearFiles();
```

Browser (ES module, `dist/fop.mjs`; `fop.js.wasm` is loaded from the same directory, or pass `{ wasmPath }`, or the
engine itself as `{ wasm }`: bytes or a compiled `WebAssembly.Module`, then nothing is fetched):

```html
<script type="module">
  import createFop from './dist/fop.mjs';
  const fop = await createFop();          // or createFop({ wasmPath: '/assets/fop.js.wasm' })
  fop.setFile('file:///doc.fo', new Uint8Array(await (await fetch('doc.fo')).arrayBuffer()));
  // ... config, fonts, images ...
  const pdf = fop.transform({ input: 'file:///doc.fo', config: 'file:///config.xconf' });
</script>
```

The wasm build needs WasmGC and exception handling with exnref (Wasm 3.0): Chrome/Edge 137+, Firefox 131+, Safari 18.4+.
Serve `.wasm` as `application/wasm`.

### Errors and events

```js
const { FopError } = require('./dist/fop.js');      // ESM: import createFop, { FopError } from './dist/fop.mjs'
try {
  const pdf = fop.transform({
    input: 'file:///doc.fo', config: 'file:///config.xconf',
    onEvent: (ev) => console.warn(ev.severity, ev.message),  // FOP warnings/errors: { severity, id, message, line, column, cause }
    failOnError: true,                                       // throw instead of returning a PDF that lacks content
  });
} catch (e) {
  if (e instanceof FopError) {
    // e.message: 'file:///doc.fo:12:7: "fo:flow" is not a valid child of "fo:root"! (See position 12:7)'
    // e.type:    'org.apache.fop.fo.ValidationException'   e.line / e.column: 12 / 7
    // e.causes:  Java cause chain [{ type, message }],     e.events: FOP events up to the failure
  }
}
fop.setLogLevel('debug');   // Java console logging: 'off' (default), 'error', 'warn', 'info', 'debug' (+ stack traces)
```

- Every failure becomes a `FopError`, never an opaque Java object: malformed XML (parser message, line/column),
  invalid FO (FOP validation message with position), unregistered input/config/resources, and internal errors
  (cause attached). Bad arguments throw `TypeError` before anything reaches wasm.
- FOP itself reports many problems as *events* and carries on: a missing image, an unknown font (substituted), content
  overflowing its container. Those arrive through `onEvent`. With `failOnError: true`, any `ERROR`/`FATAL` event
  makes `transform` throw instead of returning a PDF with content silently missing. The default (`false`) matches
  FOP's own behaviour.
- External entities are never loaded (strict mode). Each one shows up as a `WARN` event `xml.externalEntityIgnored`.
- The instance stays usable after an error.

Every resource is addressed by URI in an in-memory file map. URIs in the FO document and in the config (font
`embed-url`, `external-graphic src`, …) must match the URIs passed to `setFile`. The examples use the `examples/`
directory as the root, for example `examples/graphics/fop.jpg` → `file:///graphics/fop.jpg`.

### Templates: JSX and the fo tag

`wasm-fop/template` writes XSL-FO the way server-side React writes HTML: components, props, `map`, TypeScript.
The tags are XSL-FO's, so the specification and FOP's documentation apply 1:1. Strings are escaped, and the types
come from FOP's own element and property tables (scripts/gen-fo-types.js):

```tsx
/** @jsxImportSource wasm-fop */
import { render, fo } from 'wasm-fop/template';
const Row = ({ item }) => (
  <fo:table-row keep-together={{ 'within-page': 'always' }}>      {/* compound property: keep-together.within-page */}
    <fo:table-cell><fo:block>{item.name}</fo:block></fo:table-cell>
  </fo:table-row>);
fop.setFile('doc.fo', render(<fo:root>…<fo:table-body>{items.map((item) => <Row item={item}/>)}</fo:table-body>…</fo:root>));
// no build step: render(fo`<fo:root>…<fo:block>${name}</fo:block>…</fo:root>`)
```

Compared with React + headless Chrome: no browser to run, and the page model is native (running headers, page X of
Y, repeated table headers, keeps, footnotes). Details are in the [package README](npm/README.md#templates-jsx-and-the-fo-tag).

## Showcase site (playground)

`site/` is a static showcase. On the left is a Monaco editor with a workspace of files (examples, import, drag and
drop, new file). On the right, **Render** (Ctrl/Cmd+Enter) produces the PDF in the browser, in a Web Worker with
`dist/fop.mjs`, shown with pdf.js, with Open and Download buttons. Errors and FOP events are listed with clickable
line numbers and also marked in the editor. A documentation page covers usage, URIs, config, errors and events,
and differences from FOP on the JVM, and links to the Apache FOP 2.11 docs, the XSL-FO spec and this repository.

Live: **https://latant.github.io/wasm-fop/**. Every push to `main` rebuilds and publishes it
(`.github/workflows/pages.yml`: pinned GraalVM and Binaryen as in `docker/Dockerfile`, `npm run build && npm run site`,
`actions/deploy-pages`). The workflow only builds and deploys; verification stays local (`npm run verify`).

No server is involved in rendering, and a render makes **no network request**. The engine works on the files in
memory. The preview uses one pdf.js worker for the page's lifetime, and its data files (standard fonts, image and
colour decoders, listed in `pdfjs/preload.json`) are fetched once at page load and handed to pdf.js from memory.
Network requests happen only at page load and when an example is picked (to download its files).

The engine worker is stopped after 60 s without rendering, which gives back its memory (compiled code and Java
heap, several hundred MB, see [Memory](#memory)). The page keeps the wasm bytes (24 MB) and the bundled worker
script (`fop-worker.js`, started from a `blob:` URL), so the restart on the next edit or render also needs no network.

```bash
npm run build && npm run site       # → site/dist (static files, deployable as-is; engine 24 MB, app 4.6 MB)
npm run site:serve                  # http://127.0.0.1:8090/
```

`site/dist` is plain static files and can be hosted anywhere that serves `.wasm` as `application/wasm`.
`scripts/site-test.js` (part of `npm run verify`) drives the built site in Chromium, Firefox and WebKit:
- visible preview
- every example loaded and rendered through the UI, pixel-compared against the JVM
- every example rendered a second time with request tracking: any network request during a render fails the test,
  also after the engine was stopped (idle) and has to restart
- an ISO-8859-1 document edited and re-rendered
- the error flow (message, line link, editor marker) and the import flow
- the docs page

## Design decisions (and why)

| Decision | Where | Why |
|---|---|---|
| **Full embed: every resource is supplied by the caller** | `FopImpl.files`, `createResourceResolver()` | Same output on every host, and no filesystem or network access. Fonts, images and config are passed in as bytes. The resolver refuses writes. |
| **Strict security: XML is only document structure** | `FopImpl.doTransform` (commit `dbaf958` "make it safer") | No external DTD, schema or stylesheet, `FEATURE_SECURE_PROCESSING`, and every external entity resolves to an empty string. There is no XSLT: the input must already be FO. |
| **No system fonts** | `*FontManager*`, `GraphicsEnvironment`, `FontConfiguration` substitutions, `<use-cache>false</use-cache>` | Fonts come only from TTFs registered in the config, so the output cannot depend on the machine. |
| **PDF compression with a pure-Java zlib** | `PureJavaDeflater` + `Deflater_Substitutions` (jzlib) | Web Image stubs `Deflater`'s natives. Compressed streams are FOP's default and make PDFs about 3.4x smaller (66 examples). jzlib is a port of zlib: most streams are byte-identical to the JDK's, the rest decode to the same content. |
| **No sRGB output intent** | `config.xconf` `<disable-srgb-colorspace>true</disable-srgb-colorspace>` | Chosen 2026-12-02. The old `PDFICCStream` stub wrote an empty, invalid ICC stream. Since `PureJavaCMM` exists, re-enabling the output intent is now possible. |
| **Native AWT/Java2D hooks stubbed** | `src/main/java/substitutions/*` | Wasm has no JNI. Each `initIDs()`, `loadLibrary`, `Toolkit` and similar entry point that reached native code is replaced by a no-op. The rest of the class stays real, so any other native method still fails loudly. |
| **Pure-Java colour management** | `wasmsupport.PureJavaCMM`, installed in `FopMain` | Plugs into the JDK's `sun.java2d.cmm` extension point instead of LittleCMS (C). It keeps raw ICC bytes and parses header and tags. It replaced three stubs (`ICC_Profile`, `LCMS`, `PDFICCStream`) that made every raster image with a colour profile fail with an NPE. |
| **Pure-Java inflate** | `substitutions.Inflater_Substitutions` → `wasmsupport.PureJavaInflater` (jzlib) | Web Image stubs zlib, including `Inflater.<clinit>`, so PNG decoding was impossible. A class-level substitution replaces `java.util.zip.Inflater`. It is unit-tested against the JDK. |
| **Marlin without off-heap memory** | `substitutions.OffHeapArray_Substitutions`, `--initialize-at-build-time=sun.java2d.marlin.MarlinCache` | SVG strokes use Marlin's *stroker* (Java arrays), but creating Marlin's renderer context mallocs, and WasmGC has no unmanaged memory. Buffers are never allocated, and real rasterization throws. |
| **Errors as data, not exceptions, across the boundary** | `FopMain.guarded`, `errorJson`, `eventsJson`; `FopError` in `build.js` | Java exceptions thrown into JS arrive as opaque proxies without a message. Java catches everything and passes JSON; JS throws a `FopError`. Input is streamed with SAX, not via a DOM, so FOP knows source positions. |
| **Always headless, always UTC** | `GraphicsEnvironment_Substitutions`, `FopMain` | `-Djava.awt.headless` and the default time zone otherwise come from the machine that *built* the image. Headless removes the need for platform AWT (no macOS/X11/Windows stubs). UTC makes PDF dates the same whoever builds it. |
| **Same `FopImpl` and harness layout on JVM and wasm** | `FopJavaMain` (JVM), `FopMain` + `test.js` (wasm) | Enables a 1:1 output comparison. |
| **Bytes cross JS↔Java as Latin-1 strings** | `FopMain`, `build.js` wrapper | Web Image has no `byte[]`↔`Uint8Array` coercion. A Latin-1 string carries exactly one byte per char. Do not use `TextDecoder('iso-8859-1')` for this: it is windows-1252 and corrupts bytes 0x80–0x9F. |
| **JS API exposed by setting globals from `main()`** | `FopMain` `@JS("FOP_… = func;")` | Web Image still has no `@JS.Export`. `build.js` scopes those names inside a factory closure. |

## Layout

```
pom.xml                         FOP 2.11 + jzlib, Java 25, native-maven-plugin (--tool:svm-wasm)
build.js                        mvn package native:compile → dist/fop.js (CJS), dist/fop.mjs (ESM), dist/fop.js.wasm
test.js                         Node wasm harness: examples/**/*.fo → *-js.pdf
test/browser/index.html         browser wasm harness (also usable manually: npm run serve)
CLAUDE.md                       working rules for AI-assisted sessions (always verify with npm run verify)
src/main/java/FopImpl.java      the renderer: in-memory files + hardened XML + FOP → PDF bytes
src/main/java/FopMain.java      wasm entry: installs PureJavaCMM, registers the JS callbacks
src/main/java/FopJavaMain.java  JVM reference harness: examples/**/*.fo → *-jvm.pdf
src/main/java/substitutions/    GraalVM @Substitute replacements for native code paths
src/main/java/wasmsupport/      pure-Java replacements (PureJavaCMM, PureJavaInflater)
src/main/java/FopErrorScenarios.java  error/event paths for the metadata agent
src/test/java/                  JUnit: PureJavaInflater vs java.util.zip
test/api.test.js                API tests on the wasm build: FopError, events, failOnError, argument checks
test/template.test.mjs          wasm-fop/template: JSX runtime and fo`` tag (escaping, namespaces, errors, a render)
scripts/template-examples.js    all examples as JSX and fo`` (parsed by scripts/FoToJson.java) → *-jsx.pdf, *-tpl.pdf
npm/                            the npm package: README, package.json, types; src/ = template + JSX runtime sources
scripts/build-npm.js            assembles and packs npm/ ; scripts/npm-test.js tests the tarball (Node, TS, TSX, Vite, browsers)
scripts/gen-fo-types.js         npm/template.d.mts from FOP's element/property tables (scripts/FoSchemaDump.java)
docker/Dockerfile               Linux build + verify environment (pinned GraalVM, Binaryen, Node, browsers)
src/main/resources/META-INF/native-image/
  reachability-metadata.json    generated by scripts/gen-metadata.sh (tracing agent, filtered)
  reflect-config.json           hand-written (AWT geometry types)
  dev.latanti/wasm-fop/         hand-written: what the agent cannot see (PureJavaCMM, built-in ICC profiles)
site/                           showcase: index.html (playground), docs.html, src/app.js (UI), src/fop-worker.js (engine worker)
scripts/build-site.js           builds site/dist (esbuild: Monaco core + XML, pdf.js) ; scripts/site-test.js tests it
scripts/verify.sh               THE verification: build + unit + API + JVM + Node + 3 browsers, pixel-compared
scripts/docker-verify.sh        the same inside docker/Dockerfile (any host OS)
scripts/browser-test.js         Playwright runner (Chromium, Firefox, WebKit) + static server
scripts/compare.sh              JVM vs wasm: bytes (normalized) + pixels (Ghostscript + ImageMagick)
scripts/gen-metadata.sh         regenerate reachability metadata
scripts/wasm-trace.js           symbolize wasm-function[N] stack frames
examples/                       Apache FOP examples (images as file:///graphics/...), image-formats/ probes, Roboto.ttf, config.xconf
```

## Building

Requirements:
- **Oracle GraalVM 25.1 or later**, with Web Image. It is only in Oracle GraalVM, not in CE. Tested on **25.6.5.1**: `sdk install java 25.6.5.1-graal`, or the [download](https://www.oracle.com/java/technologies/downloads/).
- **Binaryen 119 or later** on `PATH` (`brew install binaryen`, tested with 133).
- **Node 24.15 or later**: the first Node with Wasm exception handling (exnref) on by default. Older Node cannot load the wasm (`CompileError: … Invalid opcode 0x1f`); Node 22 also crashes with `--experimental-wasm-exnref`.
- For verification: Ghostscript, ImageMagick, and `pnpm install && pnpm exec playwright install chromium firefox webkit`.
- **Build hosts:** macOS (arm64) natively and Linux natively (verified in `docker/Dockerfile`, arm64 and amd64
  images), or **any host with Docker** (Windows included) via `scripts/docker-verify.sh`. The substitutions only
  target platform-independent JDK classes. A macOS build and a Linux build produce byte-identical PDFs (65/65). A
  native Windows build should work the same way (`build.js` uses `mvnw.cmd` there) but has not been tried. The
  generated wasm runs anywhere.

```bash
export JAVA_HOME=/path/to/graalvm-25.6; export PATH=$JAVA_HOME/bin:$PATH
npm run build      # ≈1–2 min; dist/ (wasm: 24.5 MB raw, 8.4 MB gzip -9, 6.2 MB brotli -q11)
npm run verify     # build + full verification, see below
```

Without a local GraalVM, or on Windows: Docker image with pinned Oracle GraalVM 25.6.5.1, Binaryen 133, Node 24,
Ghostscript, ImageMagick and Playwright browsers:

```bash
scripts/docker-verify.sh          # builds the image, then pnpm install + npm run verify inside Linux
scripts/docker-verify.sh bash     # shell in the build environment
```

The repository is mounted, so `dist/` then contains the Linux-built wasm. `node_modules` and the Maven cache live in
Docker volumes.

`build.js` automates the post-build step that used to be done by hand. GraalVM's loader boots the VM from
`process.argv` when it loads. That bootstrap block is cut off and the rest is wrapped into
`module.exports = async function createFop()`. If GraalVM changes its loader layout, the build fails with an
explicit error.

Debugging wasm stack traces: `KEEP_WAT=1 npm run build`, then `node test.js foo 2>&1 | node scripts/wasm-trace.js`.
That build skips the `wasm-opt` step (function numbers must match the `.wat`); `WASM_OPT=0` skips it as well.
This turns `wasm-function[24154]` into Java-like names, e.g. `_ImageReader_readRaster___I_ImageReadParam_Raster`.
`setLogLevel('debug')` also prints the Java stack trace behind every error and error event.

### GraalVM versions

| GraalVM | Result |
|---|---|
| Oracle GraalVM 25-dev EA.33 (used until 2025-12) | builds |
| **Oracle GraalVM 25.6.5.1** (latest GA, 2026-11-24) | **builds, recommended**. It first crashed with `VMError: Expected an ImageHeapConstant, found PatchedWordConstant` (`WasmGCHeapWriter.fillArray`). A bisect traced this to one tracing-agent metadata entry, `sun.launcher.LauncherHelper` (from the `java` launcher). `gen-metadata.sh` filters it out. |

Web Image is labelled experimental, is Oracle GraalVM only, and is tied to JDK 25. Oracle has said there will be
no GraalVM for JDK 26–28; the next base is Java 29. Releases are monthly 25.x feature releases, and Oracle lists
Web Image as a focus area.

## Verification

**`npm run verify` (`scripts/verify.sh`) is the single definition of "works". Every change must pass it.**
`SKIP_BUILD=1` reuses `dist/`; `BROWSERS="chromium"` limits the browsers.

| Step | What |
|---|---|
| prerequisites | Oracle GraalVM with Web Image, Binaryen, Node, Ghostscript, ImageMagick, Playwright browsers |
| build | `node build.js` |
| unit tests | JUnit: `PureJavaInflater` against `java.util.zip` (random/text/PNG data, raw and zlib, tiny and large buffers) |
| API tests | `test/api.test.js` on `dist/fop.js`: PDF output, `FopError` for malformed XML / invalid FO / missing input, events + `failOnError` for a missing image, ignored external entity, argument checks, reuse after errors |
| templates | `test/template.test.mjs`: JSX runtime and `fo` tag (escaping, namespaces, compound properties, error messages) and a JSX document rendered to PDF. `scripts/template-examples.js`: every example document rewritten as JSX (esbuild, components, spreads, compound objects, implicit namespaces) and as nested `fo` templates; each PDF must be byte-identical to the plain `.fo` render (normalized) and pixel-identical to the JVM |
| JVM reference | `FopJavaMain`: every `examples/**/*.fo` with stock FOP on the JVM (LittleCMS, native zlib, Marlin) → `*-jvm.pdf` |
| Node | `test.js` with `dist/fop.js` → `*-js.pdf` |
| browsers | `scripts/browser-test.js`: `test/browser/index.html` with `dist/fop.mjs` in headless Chromium, Firefox, WebKit → `*-<browser>.pdf`, plus an error-reporting check (`FopError` with position) |
| compare | `scripts/compare.sh` for each wasm runtime against the JVM |

**Pass criterion: the look.** Each page is rendered with Ghostscript (150 dpi) and compared with ImageMagick
(`-metric AE`, the number of differing pixels). Any differing pixel, page-count mismatch, missing output or render
failure fails the run. The script was checked to fail when one output is swapped (`exit 1`, 127,549 differing
pixels). Byte identity is reported but does not fail (`STRICT_BYTES=1` to enforce it). It differs today for the 10
documents with raster images: their embedded ICC profile is 2 bytes longer on the JVM, because LittleCMS
re-serializes it, while `PureJavaCMM` embeds the original `sRGB.pf`.

Last result (2026-12-02): 65/65 pixel-identical in Node, Chromium 159, Firefox 159 and WebKit 27.2, both on macOS
(native build) and in the Linux container (`scripts/docker-verify.sh`, Linux build). The macOS-built and the
Linux-built wasm produce byte-identical PDFs. Rendering all
65 documents takes 2.3 s (Chromium), 3.9 s (Firefox), 2.8 s (WebKit) and 3.7 s (Node), including startup.

`examples/image-formats/` has one document per test image (PNG with and without alpha, JPEG, TIFF, fax TIFF, BMP,
GIF), so a broken decoder is easy to pinpoint.

## How much wasm-specific code

| Part | Code lines (no blanks/comments) | What |
|---|---|---|
| Stubs (`substitutions/`, 23 files) | 300 (41 stubbed methods: AWT `initIDs`, font discovery, headless check, jar signature verification) | no-op natives, no system fonts, no platform AWT, no jar verification (cuts the security providers out of the image) |
| Real replacements | 236 | `PureJavaCMM` (ICC data), `PureJavaInflater` + `Inflater` substitution (jzlib), `OffHeapArray` (Marlin) |
| wasm entry + JS bridge | 148 (`FopMain`, `Json`) + 112 (`build.js`) | callbacks, error/event JSON, Latin-1 byte bridge, `FopError`, CJS/ESM factory |
| Build flags | 8 `buildArg`s in `pom.xml`, 1 option in `native-image.properties` | the latter excludes 34 non-PDF output-format providers |
| Metadata | 127 hand-written JSON lines; ~2,600 generated | reflection/resources |
| **Total hand-written for wasm** | **≈ 800 lines of code** | |
| Shared renderer (`FopImpl`) | 137 | needed for any embedding: in-memory resources, hardened XML, event collection |
| Test and verify tooling | 527 | harnesses, API tests, error scenarios, compare, browser runner, unit test, Dockerfile |

FOP itself (≈177k lines in fop-core), xmlgraphics-commons and Batik are unmodified.

## Memory

Measured with `node scripts/measure-memory.js` on macOS arm64. Metric: **physical footprint** (what Activity Monitor
shows; RSS also counts freed pages the allocator keeps and overstates by 30–60%). Node: whole process, median of 3
runs. Browsers: all processes of the browser, so the blank page is the baseline. Runs vary by about ±10%.

| MB | Original (33.2 MB wasm) | Now (24.5 MB wasm) |
|---|---|---|
| Node: engine loaded | 331 | **187** |
| Node: after first render | 471 | **243** |
| Node: after all 66 examples, and after 2 more rounds | 610–614 | **399–404** (flat: no leak) |
| Chromium: blank → first render → 66 renders → 132 renders | 48 → 432 → 878 → 792 | 48 → 426 → 821 → 950 |
| Firefox: same | 350 → 965 → 1390 → 1519 | 348 → 975 → 1164 → 1401 |
| WebKit: same | 62 → 574 → 895 → 802 | 58 → 514 → 804 → 690 |
| Site, engine stopped after idle (30 s later): Chromium / Firefox / WebKit | (no idle stop) | **290 / 738 / 373** |
| JVM (stock FOP), all 66 examples | 503 peak (RSS) | |

In Node the engine now needs about a third less memory, and renders are 10–20% faster. In a browser the engine's
share is about 0.4–0.6 GB after the first render and 0.7–1 GB after many different documents (more of FOP has been
compiled by then); the build changes help there only a little. What gives memory back in browsers is the site's idle
stop (410–750 MB, once the browser has collected the stopped worker). The download went from 8.4 to 6.2 MB (brotli).

Where the memory goes (Node, from `vmmap`): machine code compiled from the wasm (lazily, only for functions that run),
compiler scratch memory, the wasm bytes V8 keeps for lazy compilation, and only about 60 MB of Java objects. Memory
follows the amount of code that has run, not the documents. The engine builds a new FOP factory per render, so FOP's
caches don't accumulate (reusing the factory was measured: about 0.7 ms per render saved, not worth the stale-cache
risk). In the generated code, 27% is the setup of the image heap (≈200k pre-initialised objects, mostly strings and
class metadata of the reachable code); the build report shows no other large block that could go.

What was done:
- **Smaller image-heap setup functions** (`-H:ImageHeapObjectsPerFunction=1000` in `pom.xml`). Web Image creates the
  pre-initialised Java objects at startup with generated functions; the default of 100,000 objects per function gives
  three functions of 0.4–2 million instructions that the engine has to compile in one piece.
- **No jar signature verification** (`JarVerifier_Substitutions`). commons-logging reads a properties file through a
  `jar:` URL, which made jar verification and, through it, X.509, PKCS#7 and most security providers reachable. There
  are no jar files in wasm. MD5 (PDF file ID), the ciphers for PDF encryption and SecureRandom stay. −2.3 MB of wasm.
- **PDF only**: FOP's other output formats and their image/SVG handlers are excluded
  (`dev.latanti/wasm-fop/native-image.properties`; `scripts/gen-metadata.sh` drops them from the metadata too).
  The `ps:`/`afp:`/`pcl:` extension elements are still understood, as on the JVM. −1.6 MB.
- **No XML Schema validation and no XInclude** (`XercesFeatures_Substitutions`): Xerces creates its schema validator and
  XInclude handler only when those features are switched on, which never happens here (XML is structure only), but
  statically they pulled in the whole XML Schema implementation. −1.3 MB.
- **No zip file system** (excluded provider): Web Image's in-memory file system lists all installed file system
  providers when it starts. −0.2 MB.
- **Binaryen `wasm-opt -O2`** after the build (`build.js`): −3 MB, 10–20% faster renders, about 200 MB less in Node.
  `-ocimfs 1000` keeps Binaryen from inlining the image-heap setup chunks back into one huge function (which costs
  130 MB after loading). The feature list is explicit, so a newer Binaryen can't emit wasm features browsers lack.
- **PDF compression** (`PureJavaDeflater`, jzlib): the 66 example PDFs are 0.77 MB instead of 2.6 MB, the same as
  stock FOP, and rendering got about 20% faster (less data crosses the Java/JS byte bridge).
- **Streaming compilation** in the loader (browsers, when the wasm is fetched by URL): compiling overlaps the download;
  ready 50–300 ms earlier on a 4 MB/s connection.
- **Idle stop in the site** (not in the npm package): see [Showcase site](#showcase-site-playground).

Tried and not effective: `-Os` (no change), V8 Liftoff-only (no change), eager optimisation (`--no-liftoff`: 11 GB and
7.7 s for one render), initialising FOP's font and line-break tables at build time (no size gain; the font classes
would also freeze their loggers into the image). Still possible, but each a feature decision: dropping PDF encryption
(about 2% of the code) and the image encoders, which the PDF path doesn't use (about 1%).

## Constraints compared to full Apache FOP (JVM)

Features that work in this build are listed first. Everything else is either impossible in the browser sandbox or
not yet implemented.

### By design (will stay)

| Full FOP | wasm-fop |
|---|---|
| Reads input, fonts, images and config from the filesystem or URLs | Only from the in-memory file map (`setFile`). No network or disk access. Relative URIs resolve against `file:///`. |
| XSLT input (`-xml` + `-xsl`), DTDs, external entities, XInclude | **FO only.** External DTDs, schemas and entities are blocked and resolve to empty. Transform XML to FO before calling (in JS, or ahead of time). |
| System fonts, font auto-detection (`<auto-detect/>`), font cache | Only fonts explicitly listed in the config and supplied as bytes. The base-14 PDF fonts (Helvetica, Times, …) work as non-embedded fonts. |
| Command line, `fop.xconf` on disk | JS API only. The config is a registered file. |
| Output formats PDF, PS, AFP, PCL, PNG/TIFF, AWT preview, print | **PDF only.** Bitmap renderers (PNG/TIFF output) need Java2D rasterization, and printing needs AWT. |

### Current limitations (could be lifted)

| Area | Constraint | Why / way out |
|---|---|---|
| sRGB output intent / PDF/A, PDF/X | Disabled in the example config | Now feasible with `PureJavaCMM` (embeds the real `sRGB.pf`). Not yet verified with veraPDF. |
| Colour conversion | ICC → ICC conversion (`ColorConvertOp`, non-sRGB `ICC_ColorSpace.toRGB`) throws `CMMException` | `PureJavaCMM` only handles profile data, not transforms. Images with ICC profiles are embedded as-is, which is what FOP's PDF path does anyway. CMYK→RGB conversion (e.g. CMYK JPEG to PNG/AWT output) would fail. |
| Java2D rasterization | Anything that rasterizes (SVG filters/masks rendered to a bitmap fallback, transparency groups that FOP rasterizes) throws | Marlin's off-heap buffers are not allocated. A heap-backed port of Marlin's renderer would be needed. None of the 65 test documents hit this. |
| Native image codecs | Image formats that need native code in the JDK fail | Covered and working: PNG (via `PureJavaInflater`), JPEG (FOP embeds it raw as DCT), TIFF, BMP, GIF. Formats that need ImageIO plugins not on the classpath (e.g. JPEG 2000, WebP, EMF) are as unsupported as on the JVM. |
| Fonts | TrueType/OpenType work, including CID fonts (`cid-fonts.fo` renders identically) | The font manager is stubbed (no system fonts). Type 1 fonts (`.pfb`/`.afm`) are untested. |
| Hyphenation | No hyphenation patterns are bundled, exactly as with stock FOP (`hyphenate="true"` gives a "Hyphenation pattern not found" warning event, and `hyphen.fo` renders identically on both without hyphenation) | FOP's patterns are a separate download (OFFO, `fop-hyph`). Adding them to the classpath at build time is untested. |
| Threads | Single-threaded. One `transform` at a time per instance, and it blocks the JS thread | No threads in Web Image. Use one instance per Web Worker for parallelism. |
| Memory and size | 24 MB wasm (6.2 MB brotli). ≈240 MB in Node after the first render, ≈400 MB steady; in browsers the engine adds ≈0.4–0.6 GB, growing to ≈0.8–1.1 GB (see [Memory](#memory)). ~0.35 s startup, first render ~0.3 s (warm: ~10 ms for a small document) | Mostly machine code that the browser compiles from the wasm, not Java objects (≈60 MB). PDF-only build; further reductions are listed under [Memory](#memory). |
| Error reporting | Errors as `FopError` with message, Java type, line/column and cause chain; FOP events via `onEvent` | Java stack *frames* are not exposed: in wasm they are only function indices (see `scripts/wasm-trace.js`). |
| Stability | Experimental GraalVM backend, Oracle GraalVM only (GFTC licence for the builder; generated code is yours) | Pin the GraalVM version. Each upgrade must pass `npm run verify`. |
| Browser support | Needs WasmGC + exception handling (exnref): Chrome/Edge 137+, Firefox 131+, Safari 18.4+ | Verified in Chromium 159, Firefox 159, WebKit 27.2. Older browsers cannot run it at all. |
| Build host | macOS and Linux verified, any OS via Docker | Native Windows build not tried. |
| PDF dates | `CreationDate`/XMP dates are written in UTC (`…Z`) | Stock FOP uses the JVM's local time zone. The instant is the same. |

### What behaves exactly like full FOP

The XSL-FO layout engine is FOP's own code, unmodified: line breaking, hyphenation, tables, lists, keeps and breaks,
footnotes, markers, multi-column regions, bookmarks and links, barcodes and SVG via Batik (vector, no
rasterization), CID fonts, bleed and crop marks, rounded corners. For all 65 test documents the wasm output is
pixel-identical to the JVM output, in Node and in all three browser engines.

## Browser-side PDF generation: the landscape

Full research, with sources, versions and sizes: [docs/browser-pdf-generation.md](docs/browser-pdf-generation.md)
(state 2026-12).

Screen-first tools ask, "How do we fit this web page onto paper?" A typesetter asks, "How should this document be
set on the page?"

**Is HTML → PDF in the browser browser-independent? No.** "HTML to PDF in the browser" covers three things:

1. **Native print** (`window.print()`, "Save as PDF", CSS Paged Media). Each browser lays out the page with its own
   engine and writes the PDF with its own backend. There is no web API that returns PDF bytes; the user always goes
   through the print dialog. Paged-media support differs a lot: page margin boxes (running headers, page numbers)
   exist only in Chromium 131+, and Safari has had `@page size` only since 18.2. Output differs per browser, version
   and OS. Paged.js and Vivliostyle paginate in JavaScript, but the PDF still comes from the browser's print.
2. **Screenshot libraries** (html2canvas, html2pdf.js, html-to-image). They run in every browser, but they paint the
   DOM into a canvas with the host browser's fonts and put the bitmap into the PDF: text can't be selected, files are
   large, and pixels still vary per browser. `jsPDF.html()` keeps text as vector, but its layout is weak.
3. **Library-based engines** (jsPDF, PDFKit, pdfmake, @react-pdf/renderer, Typst via typst.ts, wasm-fop). Layout
   engine and PDF writer ship with the page, so the same input and fonts give the same PDF in every browser and in
   Node. This is the only deterministic category, and none of these take arbitrary HTML/CSS.

| Approach | Same output in all browsers | Vector text | No dialog | Pagination | Download |
|---|---|---|---|---|---|
| `window.print()` + CSS | no | yes | no | good in Chrome 131+, basic elsewhere | 0 |
| Paged.js / Vivliostyle + print | no | yes | no | good | 0.1–0.25 MB gz |
| html2canvas / html2pdf.js | no | no (bitmap) | yes | image slicing | 0.05–0.26 MB gz |
| jsPDF / pdf-lib / PDFKit | yes | yes | yes | manual (x/y) | 0.13–0.23 MB gz |
| pdfmake / @react-pdf/renderer | yes | yes | yes | good for business documents | 0.3–0.46 MB gz + fonts |
| Typst (typst.ts) | yes | yes | yes | very good | ~7 MB br + fonts |
| **wasm-fop** | **yes, pixel-identical to FOP on the JVM** | yes | yes | very good (FOP) | ~6.2 MB br |
| Puppeteer / Gotenberg / WeasyPrint / Prince | server only | yes | yes | good to excellent | server |

When to use what, in short: for "let the user print this page", use `window.print()`. For invoices and reports in a
new web app, use pdfmake or @react-pdf/renderer (small; check RTL needs). For real typesetting in a new project, use
Typst. If you have existing XSL-FO/XSLT pipelines, or need FOP's exact output client-side or offline, use wasm-fop.
For pixel-exact HTML/CSS, render on a server with a pinned headless Chromium. There is no in-browser XSL-FO
alternative with a track record (cool-japan/fop, xsl-fo-js and kumiori are covered in the full document).

## GraalVM vs alternatives

| Option | Fidelity to FOP | Bundle (raw / compressed) | Effort | Risk |
|---|---|---|---|---|
| **GraalVM Web Image (this repo)** | Same engine; 65/65 pixel-identical in Node + 3 browsers | 24 MB / 6.2 MB br | Done for the core: ≈790 lines of wasm-specific code | Experimental, Oracle-only, version regressions (25.6 crash), no export API |
| CheerpJ 5 | Same engine on a real OpenJDK, full AWT | tens of MB, loaded on demand | Very low | Commercial licence for commercial use, CDN-hosted, slower (JIT in JS) |
| TeaVM 0.17 (WasmGC) | Same engine, but no `javax.xml` and minimal AWT | probably smaller | High: shim JAXP and AWT geometry | Small project |
| **Rust port of FOP** | New engine; matching FOP pixel for pixel is a multi-year effort | ~2–5 MB plausible | **Very high**: ~125k LOC PDF path + 30k xmlgraphics-commons (+ Batik ~156k, or usvg) | Behaviour drift, long tail of FO features |
| cool-japan/fop (Rust, `@cooljapan/fop`), **tested 2026-12-02** | 0/55 pixel-identical. Rejects 10/65 valid documents (e.g. `single-page-master-reference`). Paints black boxes over all text, natively too | 1.5 MB / 0.46 MB br | — | API takes only an FO string: no fonts, images or config (incompatible with full embed) |
| `kumiori` (TS) | Unknown, very new, mostly AI-written | 24 MB npm | Evaluate only | Unproven |
| Typst | Different input language (not XSL-FO) | ~28 MB (typst.ts) | Rewrite templates | No FO compatibility |

**Recommendation: GraalVM.** Fidelity is the point of the project, and the wasm build now produces the same pixels
as Java on every test document. Rust only makes sense if bundle size becomes the main requirement. Even then, the
better plan would be a new engine on an existing Rust stack (krilla/pdf-writer, harfrust, hypher, usvg) with this
build as the **pixel oracle**, not a line-by-line port of FOP.

## Roadmap

1. Re-enable the sRGB output intent (PDF/A), validate with veraPDF, make `STRICT_BYTES=1` pass.
2. Byte bridge without Latin-1 strings: Web Image now passes primitive arrays as proxies.
3. Memory and size (see [Memory](#memory)): feature decisions left (PDF encryption, image encoders); measure on
   Linux and Windows browsers; follow Web Image releases (code size and heap encoding are improving upstream).
4. A broader document corpus (real-world templates) in `examples/`. Try a native Windows build.
5. Report upstream: the `Inflater`/`Deflater` `initIDs` stubs throw in `<clinit>`, so `java.util.zip` (de)compression is unusable in Web Image; and the `LauncherHelper` metadata crash in `WasmGCHeapWriter`.
