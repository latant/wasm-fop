// Assemble the npm package in npm/ from dist/ and pack it to target/npm/wasm-fop-<version>.tgz.
//   node scripts/build-npm.js          (needs dist/ from npm run build, target/cp.txt, JAVA_HOME = the GraalVM used)
// Adds: index.d.cts (CommonJS types, generated from index.d.mts), LICENSE, THIRD-PARTY-NOTICES.md and licenses/ with
// the license and notice files of everything compiled into the wasm (Java libraries from their jars, the JDK class
// library and the GraalVM loader from $JAVA_HOME/legal).
const fs = require('fs');
const path = require('path');
const os = require('os');
const { execFileSync } = require('child_process');

const root = path.resolve(__dirname, '..');
const pkgDir = path.join(root, 'npm');
const pkg = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'));
const javaHome = process.env.JAVA_HOME;
if (!javaHome || !fs.existsSync(path.join(javaHome, 'legal'))) throw new Error('JAVA_HOME must point to the GraalVM used for the build');
for (const f of ['fop.js', 'fop.mjs', 'fop.js.wasm']) {
  if (!fs.existsSync(path.join(root, 'dist', f))) throw new Error(`dist/${f} missing: run npm run build first`);
}

// engine
fs.rmSync(path.join(pkgDir, 'dist'), { recursive: true, force: true });
fs.mkdirSync(path.join(pkgDir, 'dist'));
for (const f of ['fop.js', 'fop.mjs', 'fop.js.wasm']) fs.copyFileSync(path.join(root, 'dist', f), path.join(pkgDir, 'dist', f));

// CommonJS types: same declarations, as `export =` (require('wasm-fop') is the createFop function)
const dts = fs.readFileSync(path.join(pkgDir, 'index.d.mts'), 'utf8');
const body = dts
  .replace(/^\/\/.*\n/gm, '')
  .replace(/^export declare function createFop[^\n]*\n/m, '')
  .replace(/^export default createFop;\n/m, '')
  .replace(/^export declare /gm, 'export ')
  .replace(/^(?=.)/gm, '  ');
fs.writeFileSync(path.join(pkgDir, 'index.d.cts'), `// Types for wasm-fop (CommonJS). Generated from index.d.mts by scripts/build-npm.js.
declare function createFop(options?: createFop.CreateFopOptions): Promise<createFop.Fop>;
declare namespace createFop {
${body}
  export { createFop };
}
export = createFop;
`);

// licenses
const licDir = path.join(pkgDir, 'licenses');
fs.rmSync(licDir, { recursive: true, force: true });
fs.mkdirSync(licDir);
fs.copyFileSync(path.join(root, 'LICENSE'), path.join(pkgDir, 'LICENSE'));
const sections = [];
const jars = fs.readFileSync(path.join(root, 'target/cp.txt'), 'utf8').trim().split(path.delimiter)
  .filter((j) => !/junit|opentest4j|apiguardian/.test(j));
const apache = fs.readFileSync(path.join(root, 'LICENSE'));
// the JDK's jar tool instead of unzip: present wherever the engine can be built (also on Windows)
const jarTool = path.join(javaHome, 'bin', process.platform === 'win32' ? 'jar.exe' : 'jar');
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'wasm-fop-lic-'));
const extract = (jar, entry) => {
  execFileSync(jarTool, ['--extract', '--file', jar, entry], { cwd: scratch });
  const data = fs.readFileSync(path.join(scratch, entry));
  fs.rmSync(path.join(scratch, entry.split('/')[0]), { recursive: true, force: true });
  return data;
};
for (const jar of jars) {
  const name = path.basename(jar, '.jar');
  const listing = execFileSync(jarTool, ['--list', '--file', jar], { encoding: 'utf8' }).split(/\r?\n/);
  if (!listing.some((e) => e.endsWith('.class'))) continue; // aggregator jar (e.g. fop): nothing compiled in
  const entries = listing
    .filter((e) => /^(META-INF\/)?(LICENSE|NOTICE)[^/]*$|^license\/[^/]+$/i.test(e));
  const out = path.join(licDir, name);
  fs.mkdirSync(out);
  const written = [];
  for (const e of entries) {
    fs.writeFileSync(path.join(out, path.basename(e)), extract(jar, e));
    written.push(path.basename(e));
  }
  if (!written.length) { // license only declared in the POM
    const pom = fs.readFileSync(jar.replace(/\.jar$/, '.pom'), 'utf8');
    if (/BSD/.test(pom) && /jzlib/.test(name)) fs.copyFileSync(path.join(pkgDir, 'licenses-extra/jzlib-LICENSE.txt'), path.join(out, 'LICENSE'));
    else if (/Apache License, Version 2\.0|Apache Software License, Version 2\.0/.test(pom)) fs.writeFileSync(path.join(out, 'LICENSE'), apache);
    else throw new Error(`${name}: no license file in the jar and no known license in its POM`);
    written.push('LICENSE');
  }
  const notice = written.find((f) => /^NOTICE/i.test(f));
  sections.push(`### ${name}\n\nFiles: ${written.map((f) => `[${f}](licenses/${name}/${f})`).join(', ')}\n` +
    (notice ? `\n\`\`\`\n${fs.readFileSync(path.join(out, notice), 'utf8').trim()}\n\`\`\`\n` : ''));
}
// JDK class library (java.base, java.desktop, java.xml, ...) and the GraalVM Web Image loader: GPLv2 with the
// Classpath Exception. Module legal files, deduplicated; every used module is covered by these.
const jdkOut = path.join(licDir, 'jdk');
fs.mkdirSync(jdkOut);
const jdkModules = ['java.base', 'java.desktop', 'java.xml', 'java.datatransfer', 'java.logging', 'java.naming', 'java.prefs'];
const jdkFiles = [];
for (const m of jdkModules) {
  const dir = path.join(javaHome, 'legal', m);
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir)) {
    const src = fs.realpathSync(path.join(dir, f));
    const dst = path.join(jdkOut, f === 'LICENSE' || f === 'COPYRIGHT' || f === 'ADDITIONAL_LICENSE_INFO' || f === 'ASSEMBLY_EXCEPTION' ? f : `${m}-${f}`);
    if (!fs.existsSync(dst)) { fs.copyFileSync(src, dst); jdkFiles.push(path.basename(dst)); }
  }
}
for (const f of ['LICENSE.txt', 'NOTICE.txt']) {
  if (fs.existsSync(path.join(javaHome, f))) { fs.copyFileSync(path.join(javaHome, f), path.join(jdkOut, `graalvm-${f}`)); jdkFiles.push(`graalvm-${f}`); }
}
fs.writeFileSync(path.join(pkgDir, 'THIRD-PARTY-NOTICES.md'), `# Third-party notices

wasm-fop (Apache-2.0, see LICENSE) is Apache FOP compiled to WebAssembly with Oracle GraalVM Web Image. The wasm
module and the JavaScript loader in dist/ contain compiled code from the components below; their license and notice
files are in licenses/.

## OpenJDK class library and GraalVM Web Image loader

GNU General Public License version 2 with the Classpath Exception (licenses/jdk/LICENSE; the Classpath Exception text
is at its end), plus the third-party notices of the JDK modules used: ${jdkFiles.map((f) => `[${f}](licenses/jdk/${f})`).join(', ')}.
The GraalVM license files (graalvm-LICENSE.txt, graalvm-NOTICE.txt) describe the terms of the build tool, under which
generated images may be distributed.

## Java libraries

${sections.join('\n')}`);

fs.rmSync(scratch, { recursive: true, force: true });

// pack
const outDir = path.join(root, 'target/npm');
fs.mkdirSync(outDir, { recursive: true });
const packed = JSON.parse(execFileSync('npm', ['pack', '--json', '--pack-destination', outDir], { cwd: pkgDir, encoding: 'utf8' }))[0];
console.log(`${packed.filename}: ${(packed.size / 1e6).toFixed(1)} MB packed, ${(packed.unpackedSize / 1e6).toFixed(1)} MB unpacked, ${packed.entryCount} files`);
