# Browser-side PDF generation: the landscape

Part of [wasm-fop](../README.md). Summary in the README section
[Browser-side PDF generation](../README.md#browser-side-pdf-generation-the-landscape).

State as of 2026-12-03. Versions, dates and licenses come from the npm registry and GitHub API on that day.
Sizes are labelled: **npm** = unpacked package size (whole package, includes sources/maps), **bp** =
[bundlephobia](https://bundlephobia.com) minified / minified+gzip JS size, **wasm** = the `.wasm` file
measured locally (raw / gzip -9 / brotli -q 11). Items marked "(unverified)" were not confirmed from a
primary source.

Screen-first tools ask, "How do we fit this web page onto paper?" A typesetter asks, "How should this
document be set on the page?"

## Short answer: is HTML -> PDF in the browser browser-independent?

No, not in the sense of "same PDF everywhere". There are three different things that get called
"HTML to PDF in the browser":

1. **Native print (`window.print()` / "Save as PDF")**. Each browser lays out the page with its own
   engine (Blink, Gecko, WebKit) and writes the PDF with its own backend. Feature support for paged
   media differs a lot (see the table below), fonts are whatever the OS/browser resolves, and the user
   must go through the print dialog. Output differs between browsers, browser versions and operating
   systems. It cannot be triggered silently from a web page.
2. **Screenshot-style libraries (html2canvas, html2pdf.js, html-to-image)**. The JavaScript runs in any
   browser, but it re-paints the DOM into a `<canvas>` (or an SVG `foreignObject`) using the browser's own
   text rendering and fonts, then puts the bitmap into a PDF. So it "works in every browser", but the
   result is a raster image, text is not selectable, and pixels still differ by browser, OS fonts and
   device pixel ratio.
3. **Library-based layout (pdfmake, @react-pdf/renderer, Typst in wasm, wasm-fop, ...)**. The layout
   engine and the PDF writer are shipped with the page, as JavaScript or WebAssembly. The browser only
   executes code. Given the same input and the same font files, the output is the same in Chromium,
   Firefox, WebKit and Node. This is the only category that is deterministic, but none of these take
   arbitrary HTML/CSS as input; each has its own document model.

## 1. HTML -> PDF using the browser itself

### 1.1 `window.print()` + CSS Paged Media

- **Programmatic use**: `window.print()` only opens the print dialog
  ([MDN](https://developer.mozilla.org/en-US/docs/Web/API/Window/print)). There is no web API that returns
  PDF bytes or saves without user interaction. Silent printing exists only as browser configuration
  (e.g. Chrome `--kiosk-printing`, Firefox `print.always_print_silent`), not for normal web pages
  (unverified for current versions).
- **PDF backends** (checked in source):
  - Chromium: Skia's PDF backend (`SkPDF`), via
    [`printing/metafile_skia.cc`](https://github.com/chromium/chromium/blob/main/printing/metafile_skia.cc).
  - Firefox: also Skia `SkPDF` now, via `PrintTargetSkPDF` on Linux, macOS, Windows and Android
    ([`gfx/thebes/PrintTargetSkPDF.cpp`](https://github.com/mozilla-firefox/firefox/blob/main/gfx/thebes/PrintTargetSkPDF.cpp),
    [Tagged PDF docs](https://github.com/mozilla-firefox/firefox/blob/main/accessible/docs/TaggedPdfOutput.md)).
    The older Cairo-based `PrintTargetPDF` is no longer in the tree. Same PDF writer family as Chrome,
    but a different layout engine (Gecko) and a different Skia revision, so output still differs.
  - Safari/WebKit on Apple platforms: Core Graphics (Quartz) PDF context (unverified in source).
- **Paged-media feature support** (from [MDN browser-compat-data](https://github.com/mdn/browser-compat-data)
  8.1.11, 2026-11-26):

| Feature | Chrome | Firefox | Safari (macOS/iOS) |
|---|---|---|---|
| `@page` rule | yes | 19 | 18.2 |
| `@page { size }` (lengths, A4, ...) | 15 | 95 | 18.2 |
| `size: landscape / portrait` keyword | 15 | 95 | no |
| `page-orientation` descriptor | 85 | 122 | no |
| Margin boxes (`@top-center`, `@bottom-right`, ... 16 boxes) | **131** | no | no |
| Named pages (`page` property) | 85 | 110 | listed as 1 (BCD data; treat with care) |
| `break-inside: avoid-page` in paged context | 51 | 92 | no |
| `orphans` / `widows` | 25 | no | 1.3 |

  Chrome 131 margin boxes confirmed by the [Chrome blog](https://developer.chrome.com/blog/print-margins)
  ("From Chrome 131 you can use CSS to add content to the margins of pages when they are printed"),
  including `counter(page)` / `counter(pages)`. Firefox and Safari ignore margin boxes, so running
  headers/footers with page numbers only work natively in Chromium-based browsers. Not supported anywhere
  natively: `string-set`/running elements, `target-counter()` (cross-references like "see page 12"),
  footnotes (`float: footnote`), PDF bookmarks from CSS (unverified as a complete list; these are the
  features Paged.js/Prince/WeasyPrint add).
- **Browser-added content**: the print dialog can add its own header/footer (URL, date, title) and
  scaling ("fit to page"); defaults vary by browser and the user can change them, so the page author does
  not fully control the output.
- **Text**: vector, selectable, fonts embedded/subset by the browser. Chrome produces tagged PDF;
  Firefox has tagged PDF behind `accessibility.tagged_pdf_output.enabled`
  ([Firefox docs](https://github.com/mozilla-firefox/firefox/blob/main/accessible/docs/TaggedPdfOutput.md)).
  Unicode, RTL and CJK are as good as the browser's normal rendering, which is the best shaping available
  on the web.
- **Mobile**: iOS Safari's `window.print()` opens the system print sheet, from which a PDF can be
  saved/shared; Android Chrome opens the Android print UI with "Save as PDF". Both need user action,
  and paged-media support follows the engine (on iOS every browser is WebKit) (unverified details).
- **Determinism**: none across browsers; also not guaranteed across versions of the same browser.

### 1.2 Rasterising libraries

| Library | Version (date) | License | Size | Maintenance |
|---|---|---|---|---|
| [html2canvas](https://www.npmjs.com/package/html2canvas) | 1.4.1 (2022-01-22) | MIT | bp 199 KB / 47 KB gz | no release since 2022, [repo](https://github.com/niklasvh/html2canvas) last push 2024-07 |
| [html2canvas-pro](https://www.npmjs.com/package/html2canvas-pro) (fork) | 2.6.6 (2026-11-30) | MIT | bp 219 KB / 67 KB gz | active; adds newer CSS (e.g. color functions) |
| [html2pdf.js](https://www.npmjs.com/package/html2pdf.js) | 0.14.0 (2026-01-12) | MIT | bp 940 KB / 264 KB gz (bundles jsPDF + html2canvas) | active ([repo](https://github.com/eKoopmans/html2pdf.js)) |
| [html-to-image](https://www.npmjs.com/package/html-to-image) | 1.11.13 (2025-02-14) | MIT | bp 13 KB / 5 KB gz | low activity |
| [modern-screenshot](https://www.npmjs.com/package/modern-screenshot) | 4.7.0 (2026-04-16) | MIT | bp 26 KB / 10 KB gz | active |
| [dom-to-image](https://www.npmjs.com/package/dom-to-image) | 2.6.0 (2017-10-04) | MIT | - | abandoned |

- **html2canvas** re-implements CSS painting on a canvas from computed styles. It does not support every
  CSS feature (its own docs list unsupported properties), and text uses the browser's canvas text
  rendering. Output is a bitmap.
- **html2pdf.js** = html2canvas + jsPDF. Its README says plainly: it "renders all content into an image,
  then places that image into a PDF", so text is not selectable/searchable, files are large, and very tall
  content can hit canvas size limits and come out blank. Page breaks are done by slicing the image, with
  `avoid-all`, `css` and `legacy` modes ([README](https://github.com/eKoopmans/html2pdf.js)).
- **html-to-image / modern-screenshot / dom-to-image** serialise the DOM into an SVG `foreignObject`
  and let the browser rasterise it. Closer to the real rendering than html2canvas, but still a bitmap, and
  Safari has known issues with `foreignObject` (unverified for current versions). No pagination at all.
- **`jsPDF.html()`** is a special case: it uses html2canvas to walk the DOM, but draws through jsPDF's
  `context2d` canvas emulation ([source](https://github.com/parallax/jsPDF/blob/master/src/modules/html.js)),
  so text ends up as PDF text, not a bitmap. Layout fidelity is limited to what html2canvas understands,
  and non-ASCII text needs TTF fonts registered with jsPDF.
- **Cross-browser**: the code runs everywhere, but the pixels come from the host browser (font
  fallback, anti-aliasing, device pixel ratio, emoji fonts). Not deterministic.

### 1.3 Paged-media polyfills: Paged.js, Vivliostyle

- [**Paged.js**](https://www.npmjs.com/package/pagedjs): splits HTML into page boxes in the DOM and
  implements margin boxes, running headers, `target-counter`, named strings etc. in JavaScript; the PDF is
  then made by the browser's print. Latest stable 0.4.3 (2023-07-06), beta 0.5.0-beta.2 (2024-10-04); the
  [GitHub mirror](https://github.com/pagedjs/pagedjs) shows activity in 2026-11. MIT. bp 511 KB / 93 KB gz.
  Its own test suite and the [pagedjs-cli](https://github.com/pagedjs/pagedjs-cli) target Chrome via
  Puppeteer; other browsers work less well.
- [**Vivliostyle**](https://github.com/vivliostyle/vivliostyle.js): CSS typesetting engine
  (`@vivliostyle/core` 2.47.0, 2026-11-24, **AGPL-3.0**, bp 883 KB / 246 KB gz), very active, strong on
  Japanese typesetting (vertical writing). The browser viewer lays out pages; the PDF again comes from
  the browser's print. [Vivliostyle CLI](https://github.com/vivliostyle/vivliostyle-cli) drives a headless
  browser (`--browser chrome@129, firefox`, default Chrome) and can post-process to CMYK.
- Both make **pagination** consistent-ish (their JS decides breaks), but final text layout and PDF writing
  are still the browser's, so output still differs across engines.

### 1.4 Server / headless HTML -> PDF (for contrast)

- **Puppeteer / Playwright `page.pdf()`**: Chrome's print pipeline in a controlled browser. In Playwright
  only the Chromium backend implements `pdf()` (no pdf method in the
  [Firefox/WebKit page sources](https://github.com/microsoft/playwright/tree/main/packages/playwright-core/src/server)).
  Puppeteer with Firefox over WebDriver BiDi supports `page.pdf()` with a subset of options
  ([Puppeteer BiDi docs](https://github.com/puppeteer/puppeteer/blob/main/docs/webdriver-bidi.md)).
  Deterministic if you pin the browser build and fonts (e.g. in a container).
- **Gotenberg** (MIT, v9.11.1, 2026-12-01): Docker API wrapping Chromium and LibreOffice
  ([repo](https://github.com/gotenberg/gotenberg)).
- **wkhtmltopdf**: old QtWebKit; [repository archived](https://github.com/wkhtmltopdf/wkhtmltopdf) (last
  push 2022). Do not use for new work.
- **WeasyPrint** (BSD-3-Clause, v70.0, 2026-09-08): Python, own CSS layout engine with good paged-media
  support (margin boxes, running elements, cross-references, PDF/A, PDF/UA)
  ([repo](https://github.com/Kozea/WeasyPrint)). Not available in the browser.
- **Prince / DocRaptor (Prince as a service)**: commercial, the most complete CSS Paged Media
  implementation. Server only.

## 2. Programmatic PDF libraries that run in the browser

These ship their own layout and PDF writer, so given the same fonts they produce the same file in
every browser and in Node.

| Library | Version (date) | License | Size | Model / layout | Text / fonts |
|---|---|---|---|---|---|
| [jsPDF](https://www.npmjs.com/package/jspdf) | 4.2.1 (2026-03-17) | MIT | bp 404 KB / 130 KB gz | imperative drawing (x/y), simple text splitting; tables via plugin | vector; standard 14 fonts are ASCII/Latin-1 only, Unicode needs TTF via `addFont`; no complex shaping (unverified for Arabic/Indic) |
| [pdf-lib](https://www.npmjs.com/package/pdf-lib) | 1.17.1 (2021-11-06) | MIT | bp 429 KB / 177 KB gz | create **and modify** existing PDFs, forms; no layout | vector; fontkit embedding; no line breaking or shaping beyond basics. Unmaintained, forks e.g. [@cantoo/pdf-lib](https://www.npmjs.com/package/@cantoo/pdf-lib) 2.11.1 (2026-09-15) |
| [PDFKit](https://www.npmjs.com/package/pdfkit) | 0.21.0 (2026-11-20) | MIT | bp 571 KB / 228 KB gz; standalone build 1.06 MB | imperative, with line wrapping, tables, outlines, AcroForms, encryption, tagged PDF / PDF/UA | vector; TTF/OTF/WOFF2 via fontkit, subsetting; OpenType shaping; RTL is limited (no full bidi reordering, unverified) |
| [pdfmake](https://www.npmjs.com/package/pdfmake) | 0.3.15 (2026-11-20) | MIT | bp 835 KB / 309 KB gz; `vfs_fonts.js` +855 KB | declarative JSON doc (paragraphs, columns, tables, headers/footers, TOC) on PDFKit | vector; any TTF; CJK with suitable fonts; RTL not supported ([issue #184](https://github.com/bpampuch/pdfmake/issues/184) open) |
| [@react-pdf/renderer](https://www.npmjs.com/package/@react-pdf/renderer) | 4.9.2 (2026-11-26) | MIT | bp 1.25 MB / 457 KB gz | React components, flexbox via [Yoga](https://www.npmjs.com/package/yoga-layout), own PDFKit fork; page wrapping, fixed headers/footers | vector; registered fonts, hyphenation; bidi via `bidi-js`, RTL still has open issues (e.g. [#2935](https://github.com/diegomura/react-pdf/issues/2935)) |
| [Typst via typst.ts](https://github.com/Myriad-Dreamin/typst.ts) | 0.7.0 (2026-06-01), Typst 0.14.2 | Apache-2.0 | wasm compiler 28.3 MB / 10.7 MB gz / 7.1 MB br (fonts excluded) | Typst markup, a real typesetter (pagination, footnotes, TOC, math, cross-refs); `$typst.pdf()` in browser ([guide](https://myriad-dreamin.github.io/typst.ts/cookery/guide/all-in-one.html)) | vector; good Unicode, RTL, CJK. Lite bundle fetches fonts/wasm from a CDN by default; fonts can be supplied instead |
| [MuPDF.js](https://www.npmjs.com/package/mupdf) | 1.28.6 (2026-11-09) | **AGPL-3.0** or commercial | wasm 10.4 MB / 4.7 MB gz / 3.6 MB br | read/render/edit/merge/redact PDFs, write via `DocumentWriter`; inputs PDF, XPS, EPUB, FB2, CBZ, SVG, images ([README](https://github.com/ArtifexSoftware/mupdf.js)) | can lay out EPUB/XHTML (a CSS subset) into PDF (unverified for arbitrary HTML) |
| [Nutrient Web SDK](https://www.npmjs.com/package/@nutrient-sdk/viewer) (ex-PSPDFKit) | 1.27.0 (2026-12-02) | commercial | npm 159 MB | viewer/editor; client-side Office/image -> PDF in wasm ([guide](https://www.nutrient.io/guides/web/conversion/)) | HTML -> PDF is a server product (unverified) |
| [Apryse WebViewer](https://www.npmjs.com/package/@pdftron/webviewer) (ex-PDFTron) | 12.3.0 (2026-11-25) | commercial | npm 188 MB | viewer/editor; Office -> PDF in the browser ([docs](https://docs.apryse.com/web/guides/office)) | HTML -> PDF client-side not documented |
| Ghostscript in wasm ([ps-wasm](https://github.com/ochachacha/ps-wasm), [ghostscript-wasm](https://github.com/jsscheller/ghostscript-wasm)) | hobby ports | AGPL-3.0 | several MB (unverified) | PostScript/PDF conversion, compression, PDF/A conversion; not an authoring tool | - |
| LaTeX in wasm ([SwiftLaTeX](https://github.com/SwiftLaTeX/SwiftLaTeX), [busytex](https://github.com/busytex/busytex)) | SwiftLaTeX last release 2022, last push 2024-06; busytex active (2026-11) | AGPL-3.0 / unclear | tens of MB plus TeX Live packages (unverified) | full TeX typesetting | vector; XeTeX for Unicode fonts |
| [CanvasKit](https://www.npmjs.com/package/canvaskit-wasm) (Skia) | 0.42.0 (2026-08-18) | BSD-3-Clause | wasm 7.3 MB | **no PDF output**: built with `skia_enable_pdf=false` ([compile.sh](https://github.com/google/skia/blob/main/modules/canvaskit/compile.sh)), no PDF in its types | - |
| [pdf.js](https://www.npmjs.com/package/pdfjs-dist) | 6.5.438 (2026-11-01) | Apache-2.0 | npm 37.6 MB | **viewer/renderer only**, plus form filling and annotation saving; not a generator | - |

Notes:

- **Low level (jsPDF, pdf-lib, PDFKit)**: you compute positions yourself. Fine for receipts, labels,
  certificates, stamping into an existing PDF. Not for multi-page flowing documents with tables that
  must break nicely.
- **Document level (pdfmake, react-pdf)**: the most common choice in web apps for invoices and reports.
  Layout is simpler than FOP or Typst (no real keep/widow control model, limited table breaking,
  no hyphenation in pdfmake), but good enough for business documents and small.
- **Typesetters in wasm (Typst, LaTeX, wasm-fop)**: real pagination and typography; large downloads.
  Typst is the most modern of these and has a growing ecosystem.

## 3. XSL-FO options

- **Server, commercial**: [Antenna House Formatter](https://www.antennahouse.com/formatter/) and
  [RenderX XEP](https://www.renderx.com/tools/xep.html): the most complete XSL-FO 1.1 implementations,
  also do CSS. No browser versions (unverified that none exist).
- **Server, open source**: Apache FOP on the JVM (what wasm-fop compiles).
- **In the browser** (npm search, 2026-12-03):
  - **wasm-fop** (this project): full Apache FOP 2.11 in wasm, pixel-identical to FOP on the JVM.
  - [**@cooljapan/fop**](https://github.com/cool-japan/fop) 0.1.2 (Rust re-implementation, Apache-2.0,
    npm 1.8 MB): in our evaluation 55/65 examples rendered, 0 pixel-identical, text drawn as black boxes.
  - [**xsl-fo-js**](https://www.npmjs.com/package/xsl-fo-js) 0.1.0 (2026-10-30, Apache-2.0, npm 1.4 MB):
    new XSL 1.1 formatter in JS that renders pages as **HTML** in a `<fo-viewer>` element (selectable
    text, links, outline); PDF only via browser print. So it inherits the native-print caveats above.
    No source repository listed on npm.
  - [**kumiori**](https://github.com/n-lights-co/kumiori) 0.8.0 (2026-11-25, Apache-2.0, npm 24 MB): new
    Japanese typesetting engine, HTML+CSS / XSL-FO -> PDF/SVG/PNG, browser and Node. Very young
    (first publish 2026-11-08, no stars); maturity unknown.
  - [**jsx-xsl-fo**](https://www.npmjs.com/package/@jsx-xsl-fo/core): generates FO markup from JSX, does
    not format it.
- Older ideas (XSL-FO rendered via XSLT to HTML in the browser) exist but do not paginate properly
  (unverified as maintained projects).

## 4. Comparison

| Approach | Runs in all browsers | Same output in all browsers | Vector text | Programmatic (no dialog) | Pagination quality | Download |
|---|---|---|---|---|---|---|
| `window.print()` + CSS | yes | **no** (engine-specific layout, features, fonts) | yes | **no** | Chrome good since 131 (margin boxes), Firefox/Safari basic | 0 |
| Paged.js / Vivliostyle + print | mostly (best in Chrome) | no (final layout and PDF by browser) | yes | no | good (headers, cross-refs, footnotes in JS) | 0.1-0.25 MB gz |
| html2canvas / html2pdf.js | yes | no (host rendering) | **no** (bitmap) | yes | image slicing | 0.05-0.26 MB gz |
| `jsPDF.html()` | yes | no (DOM measured by host) | yes | yes | weak | ~0.18 MB gz + html2canvas |
| jsPDF / pdf-lib / PDFKit | yes | yes (given same fonts) | yes | yes | manual | 0.13-0.23 MB gz |
| pdfmake / react-pdf | yes | yes | yes | yes | good for business docs | 0.3-0.46 MB gz + fonts |
| Typst (typst.ts) | yes | yes | yes | yes | very good | ~7 MB br + fonts |
| MuPDF.js | yes | yes | yes | yes | n/a (manipulation) | ~3.6 MB br, AGPL |
| wasm-fop | yes (and Node) | **yes, pixel-identical to JVM FOP** | yes | yes | very good (FOP) | ~7.0 MB br |
| Puppeteer / Gotenberg / WeasyPrint / Prince | server only | yes if pinned | yes | yes | good to excellent | server |

wasm-fop sizes measured on the current `dist/fop.js.wasm`: 27.7 MB raw, 10.0 MB gzip, 7.0 MB brotli.

## 5. When to use what

- **"Let the user print this page"**: `window.print()` with a print stylesheet. Cheapest. Accept that it
  looks different per browser, and that only Chromium has page-number footers natively.
- **Book-like output from existing HTML, user prints**: Paged.js or Vivliostyle, tested in Chrome.
- **Picture of a dashboard/chart as PDF**: html-to-image / html2canvas + jsPDF. Accept raster output.
- **Fill or stamp an existing PDF, merge, split**: pdf-lib (or a maintained fork), MuPDF.js if AGPL or a
  commercial license is acceptable.
- **Invoices, reports, tickets generated in a web app**: pdfmake or @react-pdf/renderer. Small, vector,
  deterministic. Check RTL needs first.
- **Real typesetting in the browser, new project**: Typst via typst.ts.
- **Pixel-exact HTML/CSS rendering at scale**: server side (Puppeteer pinned in a container, Gotenberg,
  WeasyPrint, Prince).
- **Existing XSL-FO / XSLT pipelines, or need FOP's exact output client-side or offline**: wasm-fop.

## 6. Where wasm-fop fits

Strengths:

- Standard input (XSL-FO 1.1), so existing FOP/XSLT stylesheets and templates can move to the client
  unchanged; output pixel-identical to Apache FOP on the JVM.
- Mature layout: FOP's pagination, keeps, widows/orphans, tables breaking across pages, markers for
  running headers, footnotes, page-number citations, hyphenation (pattern files supplied by the caller,
  like everything else).
- Deterministic everywhere: pixel-identical output in Node, Chromium, Firefox and WebKit, because fonts and images
  are supplied by the caller and no network or system fonts are used.
- Vector PDF with selectable text and PDF features FOP has (bookmarks, internal and external links,
  metadata); PDF/A output is pending.
- No server and no data leaves the device, which matters for privacy-sensitive documents.

Weaknesses:

- Size: 28 MB wasm (7.0 MB brotli), about the same as Typst (7.1 MB brotli without fonts) and about 20x the
  JS libraries. Needs caching/service worker for repeat use.
- Synchronous API: long documents block the calling thread; run it in a Web Worker in browsers.
- No PDF stream compression yet, so PDFs are larger than FOP-on-JVM defaults would allow.
- XSL-FO is verbose: explicit markup, not shorthand. In return it is an open W3C standard, documented in depth by
  the specification, FOP's documentation and two decades of examples, which makes it predictable to write for
  people and for coding agents alike. Typst or pdfmake/react-pdf are terser if you write documents by hand.
- FOP's own limits stay: RTL and complex scripts use FOP's complex-scripts support (on by default in
  FOP 2.x, less polished than browser or Typst shaping; unverified for wasm-fop), no CSS input.
