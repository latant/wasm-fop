// Symbolize "wasm-function[N]" frames in a Web Image stack trace using target/fop.js.wat (build with KEEP_WAT=1).
// Usage: node test.js foo 2>&1 | node scripts/wasm-trace.js
const fs = require('fs');
const readline = require('readline');
async function names(wat) {
  const out = [];
  const rl = readline.createInterface({ input: fs.createReadStream(wat), crlfDelay: Infinity });
  for await (const line of rl) {
    let m = line.match(/^\s*\(import "[^"]*" "[^"]*" \(func \$(\S+)/) || line.match(/^\s*\(func \$(\S+)/);
    if (m) out.push(m[1]);
  }
  return out;
}
(async () => {
  const n = await names(process.argv[2] || 'target/fop.js.wat');
  const input = fs.readFileSync(0, 'utf8');
  process.stdout.write(input.replace(/wasm-function\[(\d+)\]:0x[0-9a-f]+/g, (s, i) => n[+i] ?? s));
})();
