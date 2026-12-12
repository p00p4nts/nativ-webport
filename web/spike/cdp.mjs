// Drive headless Chrome through the DevTools protocol: open a page, print its console, take screenshots.
// usage: node cdp.mjs <url> <seconds> <profile dir> [shot every N s] [shot prefix] [key script]
//   key script: "t:Key,t:Key" -- at t seconds, press and release Key (DevTools key names: Enter, ArrowDown, Space...)
import { spawn } from 'node:child_process';
import fs from 'node:fs';

const [url, secs = '60', profile, every = '0', prefix = 'shot', keys = ''] = process.argv.slice(2);
const exe = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
const port = 9300 + Math.floor(Math.random() * 500);
const chrome = spawn(exe, ['--headless=new', '--no-first-run', '--no-default-browser-check', `--remote-debugging-port=${port}`,
  `--user-data-dir=${profile}`, '--autoplay-policy=no-user-gesture-required', '--window-size=1280,760', 'about:blank'], { stdio: 'ignore' });
const t0 = Date.now(), ts = () => ((Date.now() - t0) / 1000).toFixed(1).padStart(6);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let ws;
for (let i = 0; i < 50 && !ws; i++) {
  try { const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json(); const p = list.find((x) => x.type === 'page'); if (p) ws = new WebSocket(p.webSocketDebuggerUrl); }
  catch { await sleep(200); }
}
if (!ws) { console.log('no DevTools connection'); chrome.kill(); process.exit(1); }
await new Promise((r) => ws.addEventListener('open', r));
let id = 0; const waiting = new Map();
const send = (method, params = {}) => new Promise((res) => { const i = ++id; waiting.set(i, res); ws.send(JSON.stringify({ id: i, method, params })); });
ws.addEventListener('message', (m) => {
  const d = JSON.parse(m.data);
  if (d.id && waiting.has(d.id)) { waiting.get(d.id)(d.result || d.error); waiting.delete(d.id); return; }
  if (d.method === 'Runtime.consoleAPICalled') console.log(ts(), d.params.type.padEnd(5), d.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
  else if (d.method === 'Runtime.exceptionThrown') console.log(ts(), 'EXCEPTION', d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text);
  else if (d.method === 'Target.attachedToTarget') {   // workers: their console too
    send('Runtime.runIfWaitingForDebugger', {});
  }
});
await send('Runtime.enable'); await send('Page.enable');
await send('Page.navigate', { url });
const shot = async (name) => { const r = await send('Page.captureScreenshot', { format: 'png' }); if (r && r.data) { fs.writeFileSync(name, Buffer.from(r.data, 'base64')); console.log(ts(), 'screenshot', name); } };
const keyPlan = keys ? keys.split(',').map((s) => { const [t, k] = s.split(':'); return { t: Number(t), k }; }) : [];
const codes = { Enter: ['Enter', 13], Space: [' ', 32, 'Space'], ArrowUp: ['ArrowUp', 38], ArrowDown: ['ArrowDown', 40], ArrowLeft: ['ArrowLeft', 37], ArrowRight: ['ArrowRight', 39], KeyC: ['c', 67, 'KeyC'], KeyE: ['e', 69, 'KeyE'], KeyF: ['f', 70, 'KeyF'], Tab: ['Tab', 9] };
let next = Number(every) || 0, n = 0;
while ((Date.now() - t0) / 1000 < Number(secs)) {
  await sleep(250);
  const t = (Date.now() - t0) / 1000;
  while (keyPlan.length && keyPlan[0].t <= t) {
    const { k } = keyPlan.shift(); const [key, code, c2] = codes[k] || [k, 0];
    for (const type of ['keyDown', 'keyUp']) { await send('Input.dispatchKeyEvent', { type, key, code: c2 || k, windowsVirtualKeyCode: code }); if (type === 'keyDown') await sleep(120); }
    console.log(ts(), 'key', k);
  }
  if (next && t >= next) { await shot(`${prefix}_${String(++n).padStart(3, '0')}.png`); next += Number(every); }
}
await shot(`${prefix}_end.png`);
chrome.kill(); process.exit(0);
