// Prefixes each line of stdin with seconds since start: `cmd 2>&1 | node stamp.mjs > log`
import readline from 'node:readline';
const t0 = performance.now();
const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (l) => process.stdout.write(`${((performance.now() - t0) / 1000).toFixed(2).padStart(7)} ${l}\n`));
