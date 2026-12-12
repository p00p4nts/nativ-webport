// Project Nativ for the web: the page around a recompiled Vita game (build/web/game.js + game.wasm).
// It holds no game data. The user's own app0 folder is copied into the Origin Private File System once (fs/app0);
// the game reads it there through WasmFS (/opfs, src/web_frontend.c). The page draws the frames the game hands over,
// feeds it keyboard, gamepad and pointer input, and plays its sound, all through one block of shared memory
// (WebShared, src/web_frontend.c; the offsets below are that struct's).
'use strict';

const $ = (id) => document.getElementById(id);
const OFF = { frameSeq: 8, frameW: 12, frameH: 16, framePtr: 20, buttons: 24, sticks: 28, touch: 32, tx: 36, ty: 40, audio: 44 };
const B = { SELECT: 0x1, START: 0x8, UP: 0x10, RIGHT: 0x20, DOWN: 0x40, LEFT: 0x80, L: 0x100, R: 0x200,
            TRIANGLE: 0x1000, CIRCLE: 0x2000, CROSS: 0x4000, SQUARE: 0x8000 };
// the native build's default keys (runtime/ui/window.c kb_binds), by physical key
const KEYS = { Space: B.CROSS, KeyC: B.CIRCLE, KeyF: B.SQUARE, KeyE: B.TRIANGLE, KeyQ: B.L, KeyR: B.R,
               Enter: B.START, Tab: B.SELECT, ArrowUp: B.UP, ArrowDown: B.DOWN, ArrowLeft: B.LEFT, ArrowRight: B.RIGHT };
const STICK_KEYS = { KeyW: [1, -1], KeyS: [1, 1], KeyA: [0, -1], KeyD: [0, 1] };   // left stick: [axis, direction]
const VITA_W = 960, VITA_H = 544, TOUCH_W = 1920, TOUCH_H = 1088;

let shared = 0, u32 = null, i32 = null, u8 = null;
const STATS = new URLSearchParams(location.search).has('stats');
const log = [];   // the game's recent output, for the error screen

// ---------------------------------------------------------------- screens and errors
function show(id) { for (const s of document.querySelectorAll('.screen')) s.classList.toggle('on', s.id === id); }
function fail(msg) {
  const tail = log.slice(-30).join('\n');
  $('err-text').textContent = String(msg) + (tail ? '\n\nlast output:\n' + tail : '');
  show('error');
  console.error(msg);
}
window.addEventListener('error', (e) => fail(e.message || e.error));
window.addEventListener('unhandledrejection', (e) => fail(e.reason && (e.reason.stack || e.reason.message) || e.reason));
$('reload').onclick = () => location.reload();
$('reimport').onclick = async () => { try { await (await navigator.storage.getDirectory()).removeEntry('fs', { recursive: true }); } catch {} location.reload(); };
function progress(bar, text, done, total, what) {
  $(bar).style.width = total ? (100 * done / total).toFixed(1) + '%' : '0';
  $(text).textContent = what;
}
const mib = (n) => (n / 1048576).toFixed(0) + ' MiB';

// ---------------------------------------------------------------- the user's game files (OPFS)
async function opfsDir(path, create) {
  let d = await navigator.storage.getDirectory();
  for (const part of path.split('/').filter(Boolean)) d = await d.getDirectoryHandle(part, { create });
  return d;
}
async function opfsWrite(path, stream) {
  const parts = path.split('/'), name = parts.pop();
  const dir = await opfsDir(parts.join('/'), true);
  const w = await (await dir.getFileHandle(name, { create: true })).createWritable();
  await stream.pipeTo(w);   // (closes the writable)
}
async function opfsSize(path) {
  try { const parts = path.split('/'), name = parts.pop(); return (await (await (await opfsDir(parts.join('/'), false)).getFileHandle(name)).getFile()).size; }
  catch { return -1; }
}
async function imported() {
  try { const d = await opfsDir('fs', false); await d.getFileHandle('.imported'); return true; } catch { return false; }
}
// copy [{path, size, open() -> ReadableStream}] into fs/app0, a few at a time
async function importFiles(files) {
  const total = files.reduce((a, f) => a + f.size, 0);
  try { await navigator.storage.persist(); } catch {}
  const est = await navigator.storage.estimate();
  if (est.quota && est.quota - (est.usage || 0) < total * 1.05)
    throw new Error(`Not enough browser storage: the game files need ${mib(total)}, and this browser allows ${mib(est.quota - (est.usage || 0))} more. Free some disk space and try again.`);
  $('import-progress').hidden = false; $('pick').disabled = $('dev-import').disabled = true;
  let done = 0, next = 0;
  const worker = async () => {
    while (next < files.length) {
      const f = files[next++];
      await opfsWrite('fs/app0/' + f.path, await f.open());
      done += f.size;
      progress('import-bar', 'import-text', done, total, `Copying ${f.path} (${mib(done)} of ${mib(total)})`);
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  await opfsDir('fs/savedata0', true);
  await opfsWrite('fs/.imported', new Blob([JSON.stringify({ files: files.length, bytes: total, at: new Date().toISOString() })]).stream());
}
async function pickFolder() {
  if (!window.showDirectoryPicker) throw new Error('This browser cannot open folders (showDirectoryPicker). Use Google Chrome.');
  const root = await window.showDirectoryPicker({ id: 'nativ-app0', mode: 'read' });
  const files = [];
  const walk = async (dir, pre) => {
    for await (const [name, h] of dir.entries()) {
      if (h.kind === 'directory') await walk(h, pre + name + '/');
      else { const file = await h.getFile(); files.push({ path: pre + name, size: file.size, open: async () => file.stream() }); }
    }
  };
  await walk(root, '');
  if (!files.some((f) => f.path === 'eboot.bin')) throw new Error(`"${root.name}" has no eboot.bin: choose the game's app0 folder itself.`);
  return files;
}
async function serverFiles() {
  const list = await (await fetch('/__ls/run/fs/app0')).json();
  return list.map(([path, size]) => ({ path, size, open: async () => {
    const r = await fetch('/run/fs/app0/' + path.split('/').map(encodeURIComponent).join('/'));
    if (!r.ok) throw new Error(`could not fetch ${path} (${r.status})`);
    return r.body;
  } }));
}
function askForFiles() {
  return new Promise((resolve) => {
    show('import');
    fetch('/__ls/run/fs/app0', { method: 'HEAD' }).then((r) => { if (r.ok) $('dev-import').hidden = false; }).catch(() => {});
    const go = (get) => async () => {
      try { await importFiles(await get()); resolve(); }
      catch (e) { if (e.name === 'AbortError') return; fail(e.stack || e); }
    };
    $('pick').onclick = go(pickFolder);
    $('dev-import').onclick = go(serverFiles);
    if (new URLSearchParams(location.search).has('devimport')) $('dev-import').onclick();   // (automated tests)
  });
}

// ---------------------------------------------------------------- loading the game
async function fetchWithProgress(url, onProgress) {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`${url}: ${r.status} ${r.statusText}`);
  const total = Number(r.headers.get('Content-Length')) || 0;
  const reader = r.body.getReader(), chunks = []; let got = 0;
  for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); got += value.length; onProgress(got, total); }
  const out = new Uint8Array(got); let at = 0; for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}
async function start() {
  if (!crossOriginIsolated || typeof SharedArrayBuffer === 'undefined')
    throw new Error('This page needs cross-origin isolation (SharedArrayBuffer). Open it through the project\'s server (node server/serve.mjs), not as a file.');
  if (!navigator.storage || !navigator.storage.getDirectory) throw new Error('This browser has no Origin Private File System. Use Google Chrome.');
  if (!(await imported())) await askForFiles();

  show('loading');
  $('load-title').textContent = 'Loading';
  const pack = await (await fetch('pack/pack.json')).json();
  document.title = pack.name;
  // the module images (recompiled from the user's game) go next to the game files, where the runtime reads them
  const imgs = ['game', ...pack.modules];
  for (let i = 0; i < imgs.length; i++) {
    const url = `pack/${imgs[i]}.img`, head = await fetch(url, { method: 'HEAD' });
    const size = Number(head.headers.get('Content-Length'));
    if (await opfsSize(`pack/${imgs[i]}.img`) !== size) {
      const r = await fetch(url); if (!r.ok) throw new Error(`${url}: ${r.status}`);
      await opfsWrite(`pack/${imgs[i]}.img`, r.body);
    }
    progress('load-bar', 'load-text', i + 1, imgs.length + 1, `Module images ${i + 1}/${imgs.length}`);
  }
  const wasm = await fetchWithProgress('game.wasm', (got, total) => progress('load-bar', 'load-text', got, total, `Downloading the game code: ${mib(got)}${total ? ' of ' + mib(total) : ''}`));
  progress('load-bar', 'load-text', 1, 1, 'Compiling the game code…');

  const env = {
    RECOMP_HEADLESS: '1', RECOMP_GFX: 'soft',
    // the software renderer running the game's own Vita shaders (its built-in stand-ins draw nothing for this game: white
    // frames, natively too). Correct but slow until the WebGPU renderer exists.
    RECOMP_SHADERS: 'interp', RECOMP_FS: '/opfs/fs', RECOMP_SETTINGS: '/opfs/settings.ini',
    RECOMP_MODULES: pack.modules.map((m) => `/opfs/pack/${m}.img`).join(','), RECOMP_TITLE: pack.title, RECOMP_GAME_NAME: pack.name,
    RECOMP_LOG: '0', RECOMP_HITCH_LOG: '0',
  };
  for (const [k, v] of new URLSearchParams(location.search)) if (k.startsWith('RECOMP_')) env[k] = v;   // (debugging)
  window.Module = {
    wasmBinary: wasm.buffer,
    arguments: ['/opfs/pack/game.img', pack.entry, '100000000000'],
    preRun: [() => { const E = window.Module.ENV || window.ENV; Object.assign(E, env); }],
    print: (s) => { log.push(s); if (log.length > 200) log.shift(); console.log(s); },
    printErr: (s) => { log.push(s); if (log.length > 200) log.shift(); console.warn(s); },
    onAbort: (what) => fail('The game stopped: ' + what),
    onRuntimeInitialized: () => {
      shared = window.Module._web_shared();
      u8 = window.Module.HEAPU8; u32 = window.Module.HEAPU32; i32 = new Int32Array(u8.buffer);
      if (u32[shared >>> 2] !== 0x4e575342) { fail('The game code and this page do not match (WebShared). Rebuild with build.py.'); return; }
      $('load-title').textContent = 'Starting the game';
      $('load-text').textContent = 'Waiting for the first frame…';
      requestAnimationFrame(frame);
    },
  };
  const s = document.createElement('script');
  s.src = 'game.js';
  s.onerror = () => fail('Could not load game.js. Build the web target first (python build.py --target web).');
  document.body.appendChild(s);
}

// ---------------------------------------------------------------- drawing (WebGL2)
const canvas = $('screen');
const gl = canvas.getContext('webgl2', { alpha: false, antialias: false, desynchronized: true, powerPreference: 'high-performance' });
let tex = null, staging = null, lastSeq = 0, texW = 0, texH = 0, firstFrame = true, view = [0, 0, 1, 1];
function glInit() {
  const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, `#version 300 es
    out vec2 uv; void main() { vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0);
    uv = vec2((p.x + 1.0) * 0.5, (1.0 - p.y) * 0.5); gl_Position = vec4(p, 0.0, 1.0); }`));
  gl.attachShader(p, sh(gl.FRAGMENT_SHADER, `#version 300 es
    precision mediump float; uniform sampler2D t; in vec2 uv; out vec4 c;
    void main() { c = vec4(texture(t, uv).rgb, 1.0); }`));
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error('WebGL: ' + gl.getProgramInfoLog(p));
  gl.useProgram(p);
  tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
}
function layout() {   // the canvas at the screen's pixel size, the game's 960x544 fitted inside it
  const dpr = window.devicePixelRatio || 1, w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const s = Math.min(w / VITA_W, h / VITA_H), vw = Math.round(VITA_W * s), vh = Math.round(VITA_H * s);
  view = [(w - vw) >> 1, (h - vh) >> 1, vw, vh];
}
function frame() {
  requestAnimationFrame(frame);
  pollGamepads();
  const seq = Atomics.load(u32, (shared + OFF.frameSeq) >>> 2);
  if (seq === lastSeq) return;
  lastSeq = seq;
  const w = u32[(shared + OFF.frameW) >>> 2], h = u32[(shared + OFF.frameH) >>> 2], ptr = Atomics.load(u32, (shared + OFF.framePtr) >>> 2);
  const n = w * h * 4;
  if (!staging || staging.length !== n) staging = new Uint8Array(n);
  staging.set(u8.subarray(ptr, ptr + n));   // (WebGL takes no view of shared memory)
  if (STATS && seq % 150 === 0) {   // ?stats: a sample of the frame's pixels, for headless tests
    let r = 0, g = 0, b2 = 0, a = 0, k = 0; for (let i = 0; i < n; i += 4 * 997) { r += staging[i]; g += staging[i + 1]; b2 += staging[i + 2]; a += staging[i + 3]; k++; }
    console.log(`frame ${seq} ${w}x${h}: mean rgba ${(r / k) | 0} ${(g / k) | 0} ${(b2 / k) | 0} ${(a / k) | 0}`);
  }
  if (!tex) glInit();
  layout();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  if (w !== texW || h !== texH) { gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, staging); texW = w; texH = h; }
  else gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, staging);
  gl.viewport(0, 0, canvas.width, canvas.height); gl.clearColor(0, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.viewport(view[0], view[1], view[2], view[3]);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  if (firstFrame) { firstFrame = false; show(null); $('hud').classList.add('on'); canvas.focus(); if (!audio) $('sound-hint').style.display = 'block'; }
}

// ---------------------------------------------------------------- input
const keyButtons = new Set(), stickKeys = new Set();
let padButtons = 0, padSticks = 0x80808080;
function sendInput() {
  if (!shared) return;
  let b = padButtons; for (const k of keyButtons) b |= KEYS[k];
  let lx = 0, ly = 0; for (const k of stickKeys) { const [a, d] = STICK_KEYS[k]; if (a === 0) lx += d; else ly += d; }
  let sticks = padSticks;
  if (lx || ly) sticks = (sticks & 0xffff0000) | (128 + lx * 127) | ((128 + ly * 127) << 8);
  Atomics.store(u32, (shared + OFF.buttons) >>> 2, b >>> 0);
  Atomics.store(u32, (shared + OFF.sticks) >>> 2, sticks >>> 0);
}
window.addEventListener('keydown', (e) => {
  startAudio();
  if (e.code === 'F11') { e.preventDefault(); toggleFullscreen(); return; }
  if (e.code in KEYS) { keyButtons.add(e.code); e.preventDefault(); sendInput(); }
  else if (e.code in STICK_KEYS) { stickKeys.add(e.code); e.preventDefault(); sendInput(); }
});
window.addEventListener('keyup', (e) => {
  if (keyButtons.delete(e.code) || stickKeys.delete(e.code)) { e.preventDefault(); sendInput(); }
});
window.addEventListener('blur', () => { keyButtons.clear(); stickKeys.clear(); sendInput(); setTouch(0, 0, 0); });
// gamepads: the standard mapping (Xbox layout: A = Cross, B = Circle, X = Square, Y = Triangle)
const PAD = [B.CROSS, B.CIRCLE, B.SQUARE, B.TRIANGLE, B.L, B.R, B.L, B.R, B.SELECT, B.START, 0, 0, B.UP, B.DOWN, B.LEFT, B.RIGHT];
function pollGamepads() {
  let b = 0, sticks = 0x80808080;
  for (const p of navigator.getGamepads ? navigator.getGamepads() : []) {
    if (!p || !p.connected) continue;
    p.buttons.forEach((btn, i) => { if (btn.pressed && PAD[i]) b |= PAD[i]; });
    if (p.axes.length >= 4) {
      const ax = (v) => Math.abs(v) < 0.15 ? 128 : Math.max(0, Math.min(255, Math.round(128 + v * 127.5)));
      sticks = ax(p.axes[0]) | (ax(p.axes[1]) << 8) | (ax(p.axes[2]) << 16) | (ax(p.axes[3]) << 24);
    }
    if (b) startAudio();
  }
  if (b !== padButtons || sticks !== padSticks) { padButtons = b; padSticks = sticks; sendInput(); }
}
// the pointer (mouse, or a Chromebook's touchscreen) as the front touch panel
function setTouch(down, x, y) {
  if (!shared) return;
  i32[(shared + OFF.tx) >>> 2] = x; i32[(shared + OFF.ty) >>> 2] = y;
  Atomics.store(i32, (shared + OFF.touch) >>> 2, down);
}
function touchAt(e) {
  const r = canvas.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
  const px = (e.clientX - r.left) * dpr - view[0], py = (e.clientY - r.top) * dpr - view[1];
  return [Math.max(0, Math.min(TOUCH_W - 1, Math.round(px / view[2] * TOUCH_W))), Math.max(0, Math.min(TOUCH_H - 1, Math.round(py / view[3] * TOUCH_H)))];
}
let pointerDown = false;
canvas.addEventListener('pointerdown', (e) => { startAudio(); canvas.focus(); canvas.setPointerCapture(e.pointerId); pointerDown = true; setTouch(1, ...touchAt(e)); });
canvas.addEventListener('pointermove', (e) => { if (pointerDown) setTouch(1, ...touchAt(e)); });
const up = (e) => { if (!pointerDown) return; pointerDown = false; setTouch(0, ...touchAt(e)); };
canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up);
canvas.addEventListener('contextmenu', (e) => e.preventDefault());
canvas.addEventListener('dblclick', () => toggleFullscreen());

// ---------------------------------------------------------------- sound
let audio = null;
async function startAudio() {
  if (audio || !shared) return;
  audio = new AudioContext({ latencyHint: 'interactive' });
  try {
    await audio.audioWorklet.addModule('audio-worklet.js');
    const node = new AudioWorkletNode(audio, 'nativ-ports', { numberOfInputs: 0, outputChannelCount: [2],
      processorOptions: { memory: u8.buffer, shared } });
    node.connect(audio.destination);
    if (audio.state !== 'running') await audio.resume();
    $('sound-hint').style.display = 'none';
  } catch (e) { audio = null; console.warn('sound:', e); }
}

// ---------------------------------------------------------------- fullscreen and controls
function toggleFullscreen() {
  if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen().catch(() => {});
  setTimeout(() => canvas.focus(), 100);
}
$('fs').onclick = toggleFullscreen;
$('keys').onclick = () => alert('Keyboard (as in the native build):\n' +
  '  Cross Space · Circle C · Square F · Triangle E\n  L Q · R R · Start Enter · Select Tab\n  D-pad: arrow keys · Left stick: W A S D\n' +
  '  Fullscreen: F11 or double-click\n\nGamepad: A Cross · B Circle · X Square · Y Triangle · bumpers L/R · sticks\n' +
  'Mouse or touchscreen: the Vita\'s touch screen');

start().catch((e) => fail(e.stack || e));
