// Runs the Node build (build/node/game.js) the way Project Nativ's `vitarecomp run` starts its native build:
// arguments <image.img> <module_start> [max import calls], and the game's settings in the environment.
// Headless: no window, no audio device; the session log goes to stderr. Stage 1a uses it to check that the
// runtime and the game run as WebAssembly before the browser's own pieces exist.
//
// usage: node run_node.cjs --recomp <recomp folder> [--frames N] [--seconds S] [KEY=VALUE ...]
const path = require('node:path');
const fs = require('node:fs');

const args = process.argv.slice(2);
const opt = { recomp: null, seconds: 0 };
const extraEnv = {};
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--recomp') opt.recomp = path.resolve(args[++i]);
  else if (args[i] === '--seconds') opt.seconds = Number(args[++i]);
  else if (/^[A-Z_][A-Z0-9_]*=/.test(args[i])) { const k = args[i].indexOf('='); extraEnv[args[i].slice(0, k)] = args[i].slice(k + 1); }
}
if (!opt.recomp) { console.error('usage: node run_node.cjs --recomp <recomp folder> [--seconds S] [KEY=VALUE ...]'); process.exit(1); }

// the pack's MODULES, in load order (each at 0x88000000 + 0x1000000 * i)
const MODULES = ['libc', 'libgxm_es4', 'libgpu_es4', 'libfios2', 'libscemp4', 'libsceavplayer'];
const entry = (JSON.parse(fs.readFileSync(path.join(opt.recomp, '..', 'analysis', 'eboot.data.json'))).functions.module_start & ~1) >>> 0;
const here = __dirname;
const fwd = (p) => p.split(path.sep).join('/');
const env = {
  RECOMP_HEADLESS: '1',
  RECOMP_FS: fwd(path.join(here, 'fs')),
  RECOMP_MODULES: MODULES.map((m) => fwd(path.join(opt.recomp, m + '.img'))).join(','),
  RECOMP_SETTINGS: fwd(path.join(here, 'settings.ini')),
  RECOMP_TITLE: 'PCSE00326',
  RECOMP_GAME_NAME: 'Hatsune Miku: Project DIVA f',
  RECOMP_GFX: 'soft',
  RECOMP_LOG: '0',
  RECOMP_HITCH_LOG: '50',
  ...extraEnv,
};
console.error(`run_node: entry ${entry.toString(16)}, env ${JSON.stringify(env)}`);
if (opt.seconds) setTimeout(() => { console.error(`run_node: ${opt.seconds} s up, stopping`); process.exit(0); }, opt.seconds * 1000).unref();

// The Node build mirrors this process's environment (-sNODE_HOST_ENV) and reads its arguments from process.argv.
// (A global Module object doesn't reach it: Node's CommonJS wrapper makes the build's own `var Module` local.)
Object.assign(process.env, env);
process.argv = [process.argv[0], 'game.js', fwd(path.join(opt.recomp, 'game.img')), entry.toString(16), '100000000000'];
require(path.join(here, '..', 'build', 'node', 'game.js'));
