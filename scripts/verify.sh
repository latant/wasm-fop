#!/usr/bin/env bash
# The one verification for this repo. "Done" means this exits 0.
#   1. prerequisites      GraalVM (native-image, Web Image), Binaryen, Node, Ghostscript, ImageMagick, Playwright browsers
#   2. build              Maven + native-image → dist/fop.js, dist/fop.mjs, dist/fop.js.wasm   (skip with SKIP_BUILD=1)
#   3. unit tests         JUnit (PureJavaInflater vs java.util.zip); API tests (errors, events) on dist/fop.js; JSX/fo`` templates
#   4. JVM reference      every examples/**/*.fo with stock FOP on the JVM → *-jvm.pdf
#   5. Node (wasm)        same documents with dist/fop.js → *-js.pdf, pixel-compared with the JVM output
#   5b. templates (wasm)  every document rewritten as JSX and as fo`` (wasm-fop/template): PDF bytes equal to the plain
#                         .fo render, pixel-compared with the JVM output
#   6. browsers (wasm)    same documents in Chromium, Firefox, WebKit with dist/fop.mjs, pixel-compared, + error check
#   7. showcase site      site/dist built and driven in the 3 browsers: preview, all examples (pixel-compared), errors, import, docs
#   8. npm package        npm/ packed (target/npm/*.tgz) and installed into a fresh project: Node CJS/ESM, TypeScript,
#                         CDN-style browser use (page + worker) and a Vite build in the 3 browsers
# The criterion is the *look*: any differing pixel (Ghostscript render, DPI=150 default), page-count mismatch,
# missing output or render failure fails. Byte differences are only reported (STRICT_BYTES=1 to enforce).
set -euo pipefail
cd "$(dirname "$0")/.."

step() { printf '\n== %s\n' "$*"; }
need() { command -v "$1" >/dev/null || { echo "missing: $1 ($2)"; exit 2; }; }

step "prerequisites"
[[ -n "${JAVA_HOME:-}" && -x "$JAVA_HOME/bin/native-image" ]] || { echo "JAVA_HOME must point to Oracle GraalVM 25.1+ (sdk install java 25.6.5.1-graal)"; exit 2; }
"$JAVA_HOME/bin/native-image" --tool:svm-wasm --version >/dev/null 2>&1 || { echo "$JAVA_HOME has no Web Image (--tool:svm-wasm); use Oracle GraalVM, not CE"; exit 2; }
export PATH="$JAVA_HOME/bin:$PATH"
need wasm-as "brew install binaryen"; need wasm-opt "brew install binaryen"; need node "Node >= 22"; need gs "brew install ghostscript"; need compare "brew install imagemagick"
[[ -d node_modules/playwright ]] || { echo "missing: playwright (pnpm install && pnpm exec playwright install chromium firefox webkit)"; exit 2; }
"$JAVA_HOME/bin/java" -version 2>&1 | head -2

find examples -name '*.pdf' -delete
if [[ "${SKIP_BUILD:-0}" != 1 ]]; then step "build"; node build.js; fi
[[ -f dist/fop.js.wasm ]] || { echo "dist/ missing; run without SKIP_BUILD"; exit 1; }

step "unit tests";      ./mvnw -q test dependency:build-classpath -Dmdep.outputFile=target/cp.txt   # also refreshes the host-specific classpath
step "API tests (wasm)"; node --test test/api.test.js test/template.test.mjs 2>&1 | grep -E '^(✖|ℹ (pass|fail))'
step "JVM reference";   "$JAVA_HOME/bin/java" -Duser.timezone=UTC -Djava.awt.headless=true -cp "target/classes:$(cat target/cp.txt)" FopJavaMain | grep -E '^(FAIL|OK)' | grep -c '^OK' | sed 's/$/ documents rendered on the JVM/'
step "Node (wasm)";     node test.js | grep -E '^FAIL' || true; W=js OUT=target/compare-node ./scripts/compare.sh | grep -vE ' (same|DIFF) +IDENTICAL$'
step "templates (wasm)"; node scripts/template-examples.js | grep -E '^(FAIL|\[)'
                        for w in jsx tpl; do W=$w OUT=target/compare-$w ./scripts/compare.sh | grep -vE ' (same|DIFF) +IDENTICAL$'; done
step "browsers (wasm)"; node scripts/browser-test.js ${BROWSERS:-chromium firefox webkit}
step "showcase site";  node scripts/site-test.js ${BROWSERS:-chromium firefox webkit}
step "npm package";    node scripts/build-npm.js && node scripts/npm-test.js ${BROWSERS:-chromium firefox webkit}

step "VERIFIED: all documents render and look identical to the JVM in Node, all browsers and the showcase site; the npm package works"
