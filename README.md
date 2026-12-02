# wasm-fop — Apache FOP compiled to WebAssembly

Experiment: compile [Apache FOP](https://xmlgraphics.apache.org/fop/) 2.11 (XSL-FO → PDF) to WebAssembly with the
GraalVM Native Image **Web Image** backend (`--tool:svm-wasm`). The goal is reliable PDF rendering from JavaScript
(Node and browser) with no JVM and no server.

> Why FOP: it is a mature and deterministic paged-layout engine (XSL-FO 1.1, Knuth line breaking, hyphenation,
> tables, keeps/breaks, markers, footnotes, PDF/A, font subsetting). No JS-native tool matches it. It is a Java
> library, so the plan is to bring the JVM-free compiled code to JS rather than rewrite the engine.

## Design decisions (and why)

These decisions come from the code and the git history. Unless marked open, they are fixed.

| Decision | Where | Why |
|---|---|---|
| **Full embed: every resource is supplied by the caller** | `FopImpl.files` map, `createResourceResolver()` | Same output everywhere and no filesystem or network access. The wasm target has no real FS anyway. Fonts, images and config are passed in as bytes and looked up by URI. |
| **Strict security: XML is only document structure** | `FopImpl.doTransform` (commit `dbaf958` "make it safer") | No external DTD, schema or stylesheet access, `FEATURE_SECURE_PROCESSING`, and an entity resolver that turns any external entity into an empty string. The resource resolver refuses writes. XSLT is not offered: the input must already be FO. |
| **No system fonts** | `*FontManager*`, `GraphicsEnvironment`, `FontConfiguration` substitutions, `<use-cache>false</use-cache>` | Fonts come only from embedded TTFs listed in the config. AWT font discovery is stubbed, so the output cannot depend on the host machine. |
| **No PDF stream compression** | `examples/config.xconf` → `<filterList><value>null</value></filterList>` | `java.util.zip.Deflater` is not implemented on Web Image (it throws). `pako` in `package.json` was a planned JS-side replacement (not wired yet). |
| **Native AWT/Java2D hooks stubbed** | `src/main/java/substitutions/*` | Wasm has no JNI. Every `initIDs()`, `loadLibrary`, `Toolkit`, `Disposer`, `GraphicsPrimitiveMgr` and similar hook that reached native code was replaced with a no-op after hitting it in a debug session. |
| **ICC / LCMS stubbed** | `ICC_Profile`, `LCMS`, `PDFICCStream` substitutions | LittleCMS is a C library. FOP's default sRGB output intent needs it. |
| **Same `FopImpl` for JVM and wasm** | `FopJavaMain` (JVM), `FopMain` (wasm) | Lets the two outputs be compared from the same code path. |
| **Bytes cross the JS↔Java boundary as ISO-8859-1 strings** | `FopMain`, JS wrapper | Web Image (mid-2025) had no `byte[]`↔`Uint8Array` coercion. A Latin-1 string is a lossless 1 char = 1 byte carrier. |
| **JS API exposed by setting globals from `main()`** | `FopMain` `@JS("FOP_… = func;")`, wrapper | Web Image still has no `@JS.Export` (as of 2026-12). The wrapper declares those globals inside a closure, so they do not leak. |
| **Reflection/resource metadata gathered with the tracing agent** | `META-INF/native-image/*.json` | Collected from an IntelliJ run with `native-image-agent` (it contains an IntelliJ `AppMainV2$Agent` entry, which is noise). |

## Layout

```
pom.xml                      FOP 2.11, Java 25, native-maven-plugin with --tool:svm-wasm
src/main/java/FopImpl.java   the renderer: in-memory files + hardened XML + FOP → PDF bytes
src/main/java/FopMain.java   wasm entry: registers JS callbacks (setFile/removeFile/clearFiles/transform)
src/main/java/FopJavaMain.java  JVM entry: renders every examples/**/*.fo to *-jvm.pdf
src/main/java/substitutions/ GraalVM @Substitute stubs for native AWT/Java2D/LCMS/font paths
src/main/js/fop-{header,footer}.js  (outdated) wrapper pieces for build.js
fop.js                       committed, hand-wrapped Web Image JS loader (from the first build)
test.js                      Node harness: renders every example with the wasm build to *-js.pdf
examples/                    Apache FOP's examples (images rewritten to file:///graphics/...), Roboto.ttf, config.xconf
scripts/                     (new) wrap.mjs, run-wasm.cjs, RunJvm.java, compare.sh — see "Testing"
```

## Building

Requirements: Oracle GraalVM with Web Image (25.1 or later GA, or an EA build), Binaryen ≥ 119 on `PATH`
(`brew install binaryen`), and Node ≥ 22 (Node < 25 needs `--experimental-wasm-exnref`).

```bash
export JAVA_HOME=/path/to/graalvm-25.x; export PATH=$JAVA_HOME/bin:$PATH
./mvnw package native:compile          # writes ./fop.js, ./fop.js.wasm, ./fop.js.wat (huge, debug)
mv fop.js target/fop.raw.js; git checkout fop.js; mv fop.js.wasm target/; rm fop.js.wat
node scripts/wrap.mjs target/fop.raw.js target/fop.js   # CommonJS async factory, like the committed fop.js
```

### GraalVM version status (checked 2026-12-02)

| GraalVM | Build | Notes |
|---|---|---|
| Oracle GraalVM 25-dev EA.33 (last one used) | ✅ 1m13s, **30.1 MB** wasm | baseline below |
| Oracle GraalVM **25.6.5.1** (latest GA, 2026-11-24) | ✅ 1m09s, **30.1 MB** wasm (10.8 MB gzip -9, 7.6 MB brotli -q11) | **recommended**. Same results as EA.33. It first crashed with `VMError: Expected an ImageHeapConstant, found PatchedWordConstant` in `WasmGCHeapWriter.fillArray`. A bisect traced the crash to one tracing-agent noise entry, `sun.launcher.LauncherHelper` (JNI), which has now been removed from the metadata together with the IntelliJ `AppMainV2$Agent` entry. |
| Oracle GraalVM 25.7 EA (`jdk-25i7-25.0.5.1-ea.01`) | not tried yet | |

Web Image is still Oracle GraalVM only (not CE), labelled experimental, and tied to JDK 25. Oracle publishes no
GraalVM for JDK 26–28, and the next planned base is Java 29.

## Testing: JVM vs wasm, pixel by pixel

```bash
javac -d target/classes -cp target/classes:$(cat target/cp.txt) scripts/RunJvm.java
java -Djava.awt.headless=true -cp target/classes:$(cat target/cp.txt) RunJvm   # *-jvm.pdf
node scripts/run-wasm.cjs                                                       # *-js.pdf
./scripts/compare.sh            # Ghostscript → PNG, ImageMagick AE per page; DPI=200 for finer comparison
```

(`target/cp.txt`: `./mvnw dependency:build-classpath -Dmdep.outputFile=target/cp.txt`)

### Baseline (GraalVM 25-EA.33 and 25.6.5.1 give identical results, FOP 2.11, 2026-12-02)

| Result | Count | Examples |
|---|---|---|
| Pixel-identical at 200 dpi | **43 / 55** | most of basic, tables, pagination, keeps, footnotes, region_body, fo-reference |
| Rendered, small pixel diff | 3 | `advanced/rounded-corners` (296 px), `tables/background` (26 px), `tables/borders` (6 px) |
| Fails in wasm | 9 | see below |

Failure causes in wasm:

1. **`sun.java2d.marlin.MarlinCache` init → `UnmanagedMemorySupport.malloc not supported`** (7 docs: giro,
   alignment, extensive, instream, list, hide, svg/embedding). Marlin, the Java2D rasterizer, allocates off-heap
   memory. It is reached through stroking/area operations (borders, leaders, SVG).
2. **`RandomAccessFile`** (images, bleed-and-crop-marks). On EA.33 it fails with `initIDs`, on 25.6.5.1 with `open RandomAccessFile with mode other than readonly`. This is ImageIO's disk cache. `ImageIO.setUseCache(false)` should avoid it.

Other findings:

- **Empty ICC stream in every wasm PDF.** The `PDFICCStream` substitution writes a 0-byte `/ICCBased` stream, so every wasm PDF is 6,927 bytes smaller than the JVM one. Ghostscript tolerates this. Strict validators (Acrobat preflight, veraPDF, PDF/A) will not. Clean alternatives: `<disable-srgb-colorspace>true</disable-srgb-colorspace>` in the renderer config, or embed the sRGB profile bytes directly without LCMS.
- **JS-side byte corruption (fixed in `scripts/wrap.mjs`).** `new TextDecoder('iso-8859-1')` is **windows-1252** under the WHATWG Encoding spec, so bytes 0x80–0x9F were mangled. That broke UTF-8 input (`cid-fonts`, `hyphen` failed) and silently corrupted embedded fonts and images. The wrapper now decodes with `String.fromCharCode`.
- **Image URIs did not resolve, even on the JVM.** The `.fo` files reference `file:///graphics/…`, but the harnesses registered files as `file:///examples/graphics/…`, so every image was "not found" in both outputs. The new harnesses register both forms.
- The committed `src/main/js/fop-footer.js` and `build.js` are out of date: they write `target/fop.js`, pass the wrong arguments and use the wrong byte handling. The committed root `fop.js` was wrapped by hand. `scripts/wrap.mjs` reproduces that wrapping automatically.

## GraalVM vs alternatives

| Option | Fidelity to FOP | Bundle (raw / gz) | Effort | Risk |
|---|---|---|---|---|
| **GraalVM Web Image (this repo)** | Same engine. 43/55 pixel-identical already | 30.1 MB / 10.8 MB gzip, 7.6 MB brotli | Low–medium: substitutions + pure-Java replacements for zip, Marlin, LCMS | Experimental, Oracle-only (GFTC licence), version regressions (see 25.6.5.1), no export API |
| CheerpJ 5 | Same engine on a real OpenJDK, full AWT | tens of MB, loaded on demand | Very low | Commercial licence for commercial use, CDN-hosted, slower |
| TeaVM 0.17 (WasmGC) | Same engine, but no `javax.xml` and little AWT | likely smaller (aggressive DCE) | High: shim JAXP and AWT geometry | Small project |
| **Rust port of FOP** | Reimplementation. Matching FOP pixel for pixel is a multi-year effort | ~2–5 MB plausible | **Very high**: ~125k LOC PDF path + 30k xmlgraphics-commons (+ Batik ~156k or usvg) | Behaviour drift and long tail of FO features |
| Existing Rust/TS "FOP" rewrites (`fop` crate / `@cooljapan/fop` 1.8 MB wasm, `kumiori`) | Unknown, very new, mostly AI-written | small | Evaluate only | Unproven |
| Typst (not XSL-FO) | Different input language | ~28 MB (typst.ts) | Rewrite templates | None for FO compatibility |

**Recommendation: keep GraalVM for now.** Fidelity is the point of the project, and only running the real
FOP code gives it. Without much work the size can come down (tighter metadata, dropping unused AWT/Batik paths,
`-Os`/`wasm-opt`), and ~10 MB gzipped, cached once, is acceptable for many server and Node uses and some
browser uses. Rust makes sense only if bundle size becomes the main requirement, and then porting FOP itself is
the wrong move. Use an existing Rust layout stack (krilla/pdf-writer + harfrust + hypher + usvg), use the
JVM/GraalVM build as the **pixel oracle**, and accept that it will be a different engine. Revisit if Web Image stays
broken or unmaintained across several GraalVM releases.

## Roadmap

1. ~~Get the latest GraalVM building~~ (done: 25.6.5.1). Regenerate the metadata cleanly with the agent on `RunJvm`, not through the IDE.
2. Make all 55 examples render, and make them pixel-identical to the JVM:
   `ImageIO.setUseCache(false)`; Marlin off-heap (substitute `OffHeapArray` with an on-heap buffer, or another rasterizer path); a valid ICC strategy.
3. Compression: a pure-Java Deflater (e.g. jzlib) substituted for `java.util.zip.Deflater`, or a JS `pako`/`CompressionStream` bridge. Flate is also needed for PNG decoding.
4. Replace the Latin-1 string bridge with a direct `byte[]`/`Uint8Array` path (Web Image now passes primitive arrays as proxies).
5. A proper ES module / TypeScript API, a browser build, and size work.
6. A CI script that builds both outputs and fails on any pixel diff.
