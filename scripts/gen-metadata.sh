#!/usr/bin/env bash
# Regenerate src/main/resources/META-INF/native-image/reachability-metadata.json by running the JVM harness
# (all examples) under the native-image tracing agent, then strip entries that are noise for Web Image:
#  - sun.launcher.* / com.intellij.*  (java launcher / IDE; LauncherHelper crashes the 25.6 WasmGC heap writer)
#  - "jniAccessible" / "jni"          (no JNI in wasm; natives are replaced by substitutions)
#  - providers excluded from the image (non-PDF output formats; list in dev.latanti/wasm-fop/native-image.properties)
# Hand-maintained entries the agent cannot see live in META-INF/native-image/dev.latanti/wasm-fop/.
# Requires JAVA_HOME = GraalVM and a prior `node build.js` (for target/classes and target/cp.txt).
set -euo pipefail
cd "$(dirname "$0")/.."
OUT=target/agent-metadata
rm -rf "$OUT"
"$JAVA_HOME/bin/java" -agentlib:native-image-agent=config-output-dir="$OUT" \
  -Djava.awt.headless=true -cp "target/classes:$(cat target/cp.txt)" FopJavaMain
# error/event paths (reflection + dynamic proxies of FOP event producers) are not reached by the examples
"$JAVA_HOME/bin/java" -agentlib:native-image-agent=config-merge-dir="$OUT" \
  -Djava.awt.headless=true -cp "target/classes:$(cat target/cp.txt)" FopErrorScenarios
node -e '
const fs = require("fs");
const j = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
const props = fs.readFileSync(process.argv[3], "utf8").replace(/\\\n\s*/g, "");
const excluded = new Set((props.match(/ServiceLoaderFeatureExcludeServiceProviders=(\S+)/) || [, ""])[1].split(","));
const noise = t => excluded.has(t) || /^(sun\.launcher\.|com\.intellij\.)/.test(typeof t === "string" ? t : JSON.stringify(t));
delete j.jni;
if (j.reflection) j.reflection = j.reflection.filter(e => !noise(e.type)).map(e => { delete e.jniAccessible; return e; });
fs.writeFileSync(process.argv[2], JSON.stringify(j, null, 2) + "\n");
for (const k in j) console.log(k, Array.isArray(j[k]) ? j[k].length : typeof j[k]);
' "$OUT/reachability-metadata.json" src/main/resources/META-INF/native-image/reachability-metadata.json \
  src/main/resources/META-INF/native-image/dev.latanti/wasm-fop/native-image.properties
