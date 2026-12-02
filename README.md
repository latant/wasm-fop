# wasm-fop: Apache FOP compiled to WebAssembly

This project compiles [Apache FOP](https://xmlgraphics.apache.org/fop/) 2.11 (XSL-FO → PDF) to WebAssembly with the
GraalVM Native Image **Web Image** backend (`--tool:svm-wasm`). The goal is reliable PDF rendering from JavaScript
(Node and browser) with no JVM and no server.

> Why FOP: it is a mature, deterministic paged-layout engine. It supports XSL-FO 1.1, Knuth line breaking,
> hyphenation, tables, keeps and breaks, markers, footnotes, PDF/A and font subsetting. No JS-native tool matches it.
> It is a Java library, so the plan is to bring the compiled code to JS instead of rewriting the engine.

**Status (2026-12-02, Oracle GraalVM 25.6.5.1, FOP 2.11):** all **65/65** test documents render in wasm, in
**Node and in Chromium, Firefox and WebKit**. In every runtime they are **pixel-identical** to stock FOP on the JVM.
55/65 are also byte-identical once timestamps are removed (see [Verification](#verification)).

## Usage

Node (CommonJS, `dist/fop.js`):

```js
const createFop = require('./dist/fop.js');
const fop = await createFop();                       // ~0.4 s: loads and instantiates the 33 MB wasm
fop.setFile('file:///config.xconf', configBytes);    // Uint8Array
fop.setFile('file:///Roboto.ttf', fontBytes);
fop.setFile('file:///graphics/logo.png', pngBytes);
fop.setFile('file:///doc.fo', foBytes);
const pdf = fop.transform({ input: 'file:///doc.fo', config: 'file:///config.xconf' }); // Uint8Array
fop.removeFile('file:///doc.fo'); fop.clearFiles();
```

Browser (ES module, `dist/fop.mjs`; `fop.js.wasm` is loaded from the same directory, or pass `{ wasmPath }`):

```html
<script type="module">
  import createFop from './dist/fop.mjs';
  const fop = await createFop();          // or createFop({ wasmPath: '/assets/fop.js.wasm' })
  fop.setFile('file:///doc.fo', new Uint8Array(await (await fetch('doc.fo')).arrayBuffer()));
  // ... config, fonts, images ...
  const pdf = fop.transform({ input: 'file:///doc.fo', config: 'file:///config.xconf' });
</script>
```

The wasm build needs WasmGC and exception handling (Wasm 3.0): Chrome/Edge 119+, Firefox 120+, Safari 18.2+.
Serve `.wasm` as `application/wasm`.

Every resource is addressed by URI in an in-memory file map. URIs in the FO document and in the config (font
`embed-url`, `external-graphic src`, …) must match the URIs passed to `setFile`. The examples use the `examples/`
directory as the root, for example `examples/graphics/fop.jpg` → `file:///graphics/fop.jpg`.

## Design decisions (and why)

| Decision | Where | Why |
|---|---|---|
| **Full embed: every resource is supplied by the caller** | `FopImpl.files`, `createResourceResolver()` | Same output on every host, and no filesystem or network access. Fonts, images and config are passed in as bytes. The resolver refuses writes. |
| **Strict security: XML is only document structure** | `FopImpl.doTransform` (commit `dbaf958` "make it safer") | No external DTD, schema or stylesheet, `FEATURE_SECURE_PROCESSING`, and every external entity resolves to an empty string. There is no XSLT: the input must already be FO. |
| **No system fonts** | `*FontManager*`, `GraphicsEnvironment`, `FontConfiguration` substitutions, `<use-cache>false</use-cache>` | Fonts come only from TTFs registered in the config, so the output cannot depend on the machine. |
| **No PDF output compression** (for now) | `config.xconf` `<filterList><value>null</value></filterList>` | `Deflater` is stubbed in Web Image. Compression is postponed until rendering is right. `pako` in `package.json` is a candidate for later. |
| **No sRGB output intent** | `config.xconf` `<disable-srgb-colorspace>true</disable-srgb-colorspace>` | Chosen 2026-12-02. The old `PDFICCStream` stub wrote an empty, invalid ICC stream. Since `PureJavaCMM` exists, re-enabling the output intent is now possible. |
| **Native AWT/Java2D hooks stubbed** | `src/main/java/substitutions/*` | Wasm has no JNI. Each `initIDs()`, `loadLibrary`, `Toolkit` and similar entry point that reached native code is replaced by a no-op. The rest of the class stays real, so any other native method still fails loudly. |
| **Pure-Java colour management** | `wasmsupport.PureJavaCMM`, installed in `FopMain` | Plugs into the JDK's `sun.java2d.cmm` extension point instead of LittleCMS (C). It keeps raw ICC bytes and parses header and tags. It replaced three stubs (`ICC_Profile`, `LCMS`, `PDFICCStream`) that made every raster image with a colour profile fail with an NPE. |
| **Pure-Java inflate** | `substitutions.Inflater_Substitutions` → `wasmsupport.PureJavaInflater` (jzlib) | Web Image stubs zlib, including `Inflater.<clinit>`, so PNG decoding was impossible. A class-level substitution replaces `java.util.zip.Inflater`. It is unit-tested against the JDK. |
| **Marlin without off-heap memory** | `substitutions.OffHeapArray_Substitutions`, `--initialize-at-build-time=sun.java2d.marlin.MarlinCache` | SVG strokes use Marlin's *stroker* (Java arrays), but creating Marlin's renderer context mallocs, and WasmGC has no unmanaged memory. Buffers are never allocated, and real rasterization throws. |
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
src/test/java/                  JUnit: PureJavaInflater vs java.util.zip
src/main/resources/META-INF/native-image/
  reachability-metadata.json    generated by scripts/gen-metadata.sh (tracing agent, filtered)
  reflect-config.json           hand-written (AWT geometry types)
  dev.latanti/wasm-fop/         hand-written: what the agent cannot see (PureJavaCMM, built-in ICC profiles)
scripts/verify.sh               THE verification: build + unit + JVM + Node + 3 browsers, pixel-compared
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
- **Node 22 or later.** Node below 25 needs `--experimental-wasm-exnref`.
- For verification: Ghostscript, ImageMagick, and `pnpm install && pnpm exec playwright install chromium firefox webkit`.
- **Build host: macOS only so far.** A few stubs target macOS-specific JDK classes (`sun.font.CFontManager`,
  `sun.awt.CGraphicsEnvironment`). A Linux build host would need the X11/fontconfig counterparts. The generated
  wasm itself is platform-independent.

```bash
export JAVA_HOME=/path/to/graalvm-25.6; export PATH=$JAVA_HOME/bin:$PATH
npm run build      # ≈1–2 min; dist/ (wasm: 33 MB raw, 11.9 MB gzip -9, 8.4 MB brotli -q11)
npm run verify     # build + full verification, see below
```

`build.js` automates the post-build step that used to be done by hand. GraalVM's loader boots the VM from
`process.argv` when it loads. That bootstrap block is cut off and the rest is wrapped into
`module.exports = async function createFop()`. If GraalVM changes its loader layout, the build fails with an
explicit error.

Debugging wasm stack traces: `KEEP_WAT=1 npm run build`, then `node test.js foo 2>&1 | node scripts/wasm-trace.js`.
This turns `wasm-function[24154]` into Java-like names, e.g. `_ImageReader_readRaster___I_ImageReadParam_Raster`.
`FopImpl` also prints the exception behind every FOP error event. FOP would otherwise log one line and silently
leave the content out of the PDF.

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
| JVM reference | `FopJavaMain`: every `examples/**/*.fo` with stock FOP on the JVM (LittleCMS, native zlib, Marlin) → `*-jvm.pdf` |
| Node | `test.js` with `dist/fop.js` → `*-js.pdf` |
| browsers | `scripts/browser-test.js`: `test/browser/index.html` with `dist/fop.mjs` in headless Chromium, Firefox, WebKit → `*-<browser>.pdf` |
| compare | `scripts/compare.sh` for each wasm runtime against the JVM |

**Pass criterion: the look.** Each page is rendered with Ghostscript (150 dpi) and compared with ImageMagick
(`-metric AE`, the number of differing pixels). Any differing pixel, page-count mismatch, missing output or render
failure fails the run. The script was checked to fail when one output is swapped (`exit 1`, 127,549 differing
pixels). Byte identity is reported but does not fail (`STRICT_BYTES=1` to enforce it). It differs today for the 10
documents with raster images: their embedded ICC profile is 2 bytes longer on the JVM, because LittleCMS
re-serializes it, while `PureJavaCMM` embeds the original `sRGB.pf`.

Last result (2026-12-02): 65/65 pixel-identical in Node, Chromium 159, Firefox 159 and WebKit 27.2. Rendering all
65 documents takes 2.3 s (Chromium), 3.9 s (Firefox), 2.8 s (WebKit) and 3.7 s (Node), including startup.

`examples/image-formats/` has one document per test image (PNG with and without alpha, JPEG, TIFF, fax TIFF, BMP,
GIF), so a broken decoder is easy to pinpoint.

## How much wasm-specific code

| Part | Code lines (no blanks/comments) | What |
|---|---|---|
| Stubs (`substitutions/`, 23 files) | 314 (42 stubbed methods, mostly AWT `initIDs` and font discovery) | no-op natives, no system fonts |
| Real replacements | 236 | `PureJavaCMM` (ICC data), `PureJavaInflater` + `Inflater` substitution (jzlib), `OffHeapArray` (Marlin) |
| wasm entry + JS bridge | 62 (`FopMain`) + 59 (`build.js`) | callbacks, Latin-1 byte bridge, CJS/ESM factory |
| Build flags | 8 `buildArg`s in `pom.xml` | |
| Metadata | 127 hand-written JSON lines; 2,538 generated | reflection/resources |
| **Total hand-written for wasm** | **≈ 670 lines of code** | |
| Shared renderer (`FopImpl`) | 101 | needed for any embedding (in-memory resources, hardened XML) |
| Test and verify tooling | 351 | harnesses, compare, browser runner, unit test |

FOP itself (≈177k lines in fop-core), xmlgraphics-commons and Batik are unmodified.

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
| PDF compression | Streams are uncompressed, so PDFs are larger than with stock FOP | `Deflater` is stubbed in Web Image. Way out: a pure-Java `Deflater` substitution (jzlib also deflates) or a JS `CompressionStream`/`pako` bridge. Postponed until rendering is right. |
| sRGB output intent / PDF/A, PDF/X | Disabled in the example config | Now feasible with `PureJavaCMM` (embeds the real `sRGB.pf`). Not yet verified with veraPDF. |
| Colour conversion | ICC → ICC conversion (`ColorConvertOp`, non-sRGB `ICC_ColorSpace.toRGB`) throws `CMMException` | `PureJavaCMM` only handles profile data, not transforms. Images with ICC profiles are embedded as-is, which is what FOP's PDF path does anyway. CMYK→RGB conversion (e.g. CMYK JPEG to PNG/AWT output) would fail. |
| Java2D rasterization | Anything that rasterizes (SVG filters/masks rendered to a bitmap fallback, transparency groups that FOP rasterizes) throws | Marlin's off-heap buffers are not allocated. A heap-backed port of Marlin's renderer would be needed. None of the 65 test documents hit this. |
| Native image codecs | Image formats that need native code in the JDK fail | Covered and working: PNG (via `PureJavaInflater`), JPEG (FOP embeds it raw as DCT), TIFF, BMP, GIF. Formats that need ImageIO plugins not on the classpath (e.g. JPEG 2000, WebP, EMF) are as unsupported as on the JVM. |
| Fonts | TrueType/OpenType work, including CID fonts (`cid-fonts.fo` renders identically) | The font manager is stubbed (no system fonts). Type 1 fonts (`.pfb`/`.afm`) are untested. |
| Hyphenation | Built-in FOP patterns, if they are in the image (`hyphen.fo` renders identically) | Custom pattern files must be registered via the config and `setFile`. |
| Threads | Single-threaded. One `transform` at a time per instance, and it blocks the JS thread | No threads in Web Image. Use one instance per Web Worker for parallelism. |
| Memory and size | 33 MB wasm (8–12 MB compressed). ≈570 MB RSS in Node after the first render. ~0.4 s startup, first render ~0.3 s (warm: ~10 ms for a small document) | WasmGC heap plus the whole FOP, Batik and xmlgraphics code. Size reduction is on the roadmap. |
| Error reporting | Java exceptions surface as a JS `Error` without a message. Details go to stderr | Should map to a proper JS error with the Java message and cause chain. |
| Stability | Experimental GraalVM backend, Oracle GraalVM only (GFTC licence for the builder; generated code is yours) | Pin the GraalVM version. Each upgrade must pass `npm run verify`. |
| Browser support | Needs WasmGC + exception handling: Chrome/Edge 119+, Firefox 120+, Safari 18.2+ | Verified in Chromium 159, Firefox 159, WebKit 27.2. Older browsers cannot run it at all. |
| Build host | macOS only so far | macOS-specific JDK classes are stubbed. Linux needs equivalent stubs. |

### What behaves exactly like full FOP

The XSL-FO layout engine is FOP's own code, unmodified: line breaking, hyphenation, tables, lists, keeps and breaks,
footnotes, markers, multi-column regions, bookmarks and links, barcodes and SVG via Batik (vector, no
rasterization), CID fonts, bleed and crop marks, rounded corners. For all 65 test documents the wasm output is
pixel-identical to the JVM output, in Node and in all three browser engines.

## GraalVM vs alternatives

| Option | Fidelity to FOP | Bundle (raw / compressed) | Effort | Risk |
|---|---|---|---|---|
| **GraalVM Web Image (this repo)** | Same engine; 65/65 pixel-identical in Node + 3 browsers | 33 MB / 8.4 MB br | Done for the core: ≈670 lines of wasm-specific code | Experimental, Oracle-only, version regressions (25.6 crash), no export API |
| CheerpJ 5 | Same engine on a real OpenJDK, full AWT | tens of MB, loaded on demand | Very low | Commercial licence for commercial use, CDN-hosted, slower (JIT in JS) |
| TeaVM 0.17 (WasmGC) | Same engine, but no `javax.xml` and minimal AWT | probably smaller | High: shim JAXP and AWT geometry | Small project |
| **Rust port of FOP** | New engine; matching FOP pixel for pixel is a multi-year effort | ~2–5 MB plausible | **Very high**: ~125k LOC PDF path + 30k xmlgraphics-commons (+ Batik ~156k, or usvg) | Behaviour drift, long tail of FO features |
| Existing Rust/TS "FOP" rewrites (`fop` crate / `@cooljapan/fop`, `kumiori`) | Unknown, very new, mostly AI-written | small | Evaluate only | Unproven |
| Typst | Different input language (not XSL-FO) | ~28 MB (typst.ts) | Rewrite templates | No FO compatibility |

**Recommendation: GraalVM.** Fidelity is the point of the project, and the wasm build now produces the same pixels
as Java on every test document. Rust only makes sense if bundle size becomes the main requirement. Even then, the
better plan would be a new engine on an existing Rust stack (krilla/pdf-writer, harfrust, hypher, usvg) with this
build as the **pixel oracle**, not a line-by-line port of FOP.

## Roadmap

1. Output compression: pure-Java `Deflater` (jzlib), mirroring `PureJavaInflater`, with the same JDK-comparison tests.
2. Re-enable the sRGB output intent (PDF/A), validate with veraPDF, make `STRICT_BYTES=1` pass.
3. Error mapping: Java exception message and cause chain → JS `Error`.
4. Byte bridge without Latin-1 strings: Web Image now passes primitive arrays as proxies.
5. TypeScript types, npm packaging, and running in a Web Worker (keeps the UI thread free).
6. Size: tighter metadata, drop unreachable AWT/Batik paths, `wasm-opt -Oz`, measure per-package contribution (`--emit build-report`).
7. A Linux build host (X11/fontconfig stubs). A broader document corpus (real-world templates) in `examples/`.
8. Report upstream: `Inflater.initIDs` stub throws in `<clinit>`, so `java.util.zip.Inflater` is unusable in Web Image; and the `LauncherHelper` metadata crash in `WasmGCHeapWriter`.
