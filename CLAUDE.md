# wasm-fop — working rules

- **Verification is `npm run verify` (scripts/verify.sh). Work is only done when it exits 0.** Run it after every
  change, before claiming anything works. `SKIP_BUILD=1` reuses `dist/` when only harness/scripts changed.
  Changes that could affect portability (substitutions, build flags, build.js, Dockerfile): also run
  `scripts/docker-verify.sh` (Linux build) and keep both green.
- Success criterion is the **look**: every example must be pixel-identical to the JVM output in Node and in
  Chromium, Firefox and WebKit. Byte identity is informational only.
- New wasm failures: the `FopError` message usually names the missing native/metadata. Otherwise build with `KEEP_WAT=1` (unoptimized: it skips `wasm-opt`), symbolize with `scripts/wasm-trace.js`. Prefer pure-Java
  replacements on JDK extension points over stubs; stubs must fail loudly, never silently change output.
- Fixed decisions: full embed (all resources via `setFile`), strict XML (no external entities/DTD/XSLT).
  PDF streams are compressed (FOP's default) with `PureJavaDeflater` (jzlib); bytes may differ from the JVM, pixels must not.
- Commits: author `latant` only, no co-author or tool attribution lines. Work on `main`.
- Metadata: regenerate with `scripts/gen-metadata.sh`; hand-written entries go in
  `src/main/resources/META-INF/native-image/dev.latanti/wasm-fop/` (its `native-image.properties` excludes the
  non-PDF output formats; wasm-only build options can't go there, they are in `pom.xml`).
- Memory/size: after changes that may affect them (build options, substitutions, metadata, dependencies), run
  `node scripts/measure-memory.js` and update the README "Memory" section. Not part of verify (noisy).
- npm package (`npm/`, name `wasm-fop`): built by `scripts/build-npm.js`, tested from the packed tarball by
  `scripts/npm-test.js` (both part of verify). Publish exactly that tested tarball:
  `npm publish target/npm/wasm-fop-<version>.tgz` (bump `npm/package.json` version first; never publish the repo root,
  it is private). API changes go into `build.js` and `npm/index.d.mts` together. CDNs (jsDelivr, unpkg, esm.sh) serve
  every published version automatically.
- Showcase site (`site/`): any change there (or to `dist/` API/behaviour it uses) must pass `node scripts/site-test.js`
  (part of verify): preview, every example pixel-compared, no network request during any render (a selling point: no server
  involved in rendering), error/import flows, docs, in all 3 browsers. `.github/workflows/pages.yml` only builds and
  deploys the site to GitHub Pages; keep its toolchain versions in sync with `docker/Dockerfile`.
