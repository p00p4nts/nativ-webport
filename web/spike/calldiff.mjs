// First divergence between two Nativ call logs (RECOMP_LOG=n), one thread's calls only, from a marker line on.
// usage: node calldiff.mjs <native.log> <web.log> <thread, e.g. t4> <marker substring> [context]
import fs from 'node:fs';
const [a, b, thread, marker, ctxArg] = process.argv.slice(2);
const ctx = Number(ctxArg || 12);
function calls(file) {
  const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
  const start = lines.findIndex((l) => l.includes(marker));
  if (start < 0) throw new Error(`${file}: no line with "${marker}"`);
  const out = [];
  const re = new RegExp(`^\\s*\\d+ ${thread} (\\S+)\\s+(.*)$`);
  for (let i = start; i < lines.length; i++) { const m = re.exec(lines[i]); if (m) out.push({ name: m[1], rest: m[2], line: i + 1 }); }
  return out;
}
const A = calls(a), B = calls(b);
let i = 0;
while (i < A.length && i < B.length && A[i].name === B[i].name) i++;
console.log(`${A.length} native calls and ${B.length} web calls on ${thread} after the marker; first different call: #${i}`);
const show = (X, tag) => { for (let k = Math.max(0, i - ctx); k < Math.min(X.length, i + 6); k++) console.log(`${tag} ${k === i ? '>>' : '  '} ${String(k).padStart(6)} ${X[k].name.padEnd(30)} ${X[k].rest.slice(0, 90)}`); };
show(A, 'native'); console.log('---'); show(B, 'web   ');
