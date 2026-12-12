// Localhost server for the web port: static files with the cross-origin isolation headers that
// SharedArrayBuffer (and so Emscripten pthreads) requires, plus HTTP Range support so the runtime can
// read the game's 2.6 GB of assets piece by piece instead of downloading them whole.
// usage: node serve.mjs [root] [port]     (default root: the web folder, port 8080)
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(process.argv[2] || path.join(here, '..'));
const port = Number(process.argv[3] || 8080);
const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css', '.png': 'image/png',
  '.txt': 'text/plain; charset=utf-8',
};

http.createServer((req, res) => {
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cache-Control', 'no-cache');
  let rel;
  try { rel = decodeURIComponent(new URL(req.url, 'http://x').pathname); } catch { res.writeHead(400).end(); return; }
  // development: GET /__ls/<dir> lists the files under a folder of the root, [[path, size], ...], for the page's
  // "Import from this server" (shell/main.js), which copies them into the browser's private storage. Localhost only.
  if (rel.startsWith('/__ls/')) {
    const dir = path.join(root, path.normalize(rel.slice(5)));
    if (!dir.startsWith(root)) { res.writeHead(403).end(); return; }
    const out = [];
    const walk = (d, pre) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name); let s; try { s = fs.statSync(p); } catch { continue; }
      if (s.isDirectory()) walk(p, pre + e.name + '/'); else out.push([pre + e.name, s.size]); } };
    try { walk(dir, ''); } catch { res.writeHead(404).end('not found'); return; }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(out));
    return;
  }
  const file = path.join(root, path.normalize(rel));
  if (!file.startsWith(root)) { res.writeHead(403).end(); return; }
  let st;
  try { st = fs.statSync(file); } catch { res.writeHead(404).end('not found'); return; }
  if (st.isDirectory()) {
    const idx = path.join(file, 'index.html');
    if (fs.existsSync(idx)) { res.writeHead(302, { Location: rel.replace(/\/?$/, '/') + 'index.html' }).end(); return; }
    res.writeHead(404).end(); return;
  }
  const type = types[path.extname(file).toLowerCase()] || 'application/octet-stream';
  res.setHeader('Accept-Ranges', 'bytes');
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range) {
    let start = range[1] === '' ? st.size - Number(range[2]) : Number(range[1]);
    let end = range[1] === '' || range[2] === '' ? st.size - 1 : Number(range[2]);
    end = Math.min(end, st.size - 1);
    if (start > end || start < 0) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }).end(); return; }
    res.writeHead(206, { 'Content-Type': type, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${st.size}` });
    if (req.method === 'HEAD') { res.end(); return; }
    fs.createReadStream(file, { start, end }).pipe(res);
    return;
  }
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size });
  if (req.method === 'HEAD') { res.end(); return; }
  fs.createReadStream(file).pipe(res);
}).listen(port, '127.0.0.1', () => console.log(`serving ${root} at http://localhost:${port}/`));
