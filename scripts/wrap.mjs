// Wrap raw GraalVM Web Image output (fop.js) into a CommonJS async factory,
// reproducing the hand-edited wrapper committed in aaba1de. Usage: node scripts/wrap.mjs fop.js out.js
import { readFileSync, writeFileSync } from "fs";
const [, , src = "fop.js", dst = "fop.wrapped.cjs"] = process.argv;
let raw = readFileSync(src, "utf8").replace(/^'use strict';\n/, "");
const cut = raw.lastIndexOf("\n(function() {\n/*");
if (cut < 0) throw new Error("bootstrap block not found");
raw = raw.slice(0, cut);
const header = `module.exports = async function() {
let FOP_RESULT, FOP_FILE_SETTER, FOP_FILE_REMOVER, FOP_FILES_CLEARER, FOP_TRANSFORMER;
`;
const footer = `
const config = new GraalVM.Config();
const vm = await GraalVM.run([], config);
// NOTE: TextDecoder('iso-8859-1') is windows-1252 per WHATWG and corrupts bytes 0x80-0x9F. Decode manually.
const latin1 = { decode(b) { let s = ''; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000)); return s; } };
return {
  vm,
  setFile(name, bytes) { FOP_FILE_SETTER({ name, content: latin1.decode(bytes) }); },
  removeFile(name) { FOP_FILE_REMOVER(name); },
  clearFiles() { FOP_FILES_CLEARER(); },
  transform(opts) {
    FOP_TRANSFORMER(opts);
    const result = FOP_RESULT; FOP_RESULT = undefined;
    const out = new Uint8Array(result.length);
    for (let i = 0; i < result.length; i++) out[i] = result.charCodeAt(i);
    return out;
  },
};
};
`;
writeFileSync(dst, header + raw + footer);
