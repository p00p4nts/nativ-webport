# Project Nativ for the web

Run a PS Vita game that Project Nativ has statically recompiled from **your own copy** in **Google Chrome**, on a
PC or a Chromebook. The recompiled game, Sony's recompiled libraries and Nativ's runtime are compiled to
WebAssembly with Emscripten. Nothing is emulated, and nothing is reimplemented in JavaScript.

The first target is *Hatsune Miku: Project DIVA f* (PCSE00326, US 1.00).

> **This repository contains no game data and no code derived from any game.** You need a game you own, dumped
> yourself, and recompiled with Project Nativ on your own machine. Never commit or share the generated C, the
> `.img` files, `game.wasm`, or anything from `app0`. `.gitignore` excludes all of them.

## Status

Work in progress. Tested in Chrome on Windows.

| Feature | State |
|---|---|
| Boots the real game in Chrome, from the browser's private storage (OPFS) | ✅ |
| Sound (the game's own audio code, played through Web Audio) | ✅ |
| Picture (software renderer running the game's own Vita shaders) | ✅ correct, but only ~6 fps |
| Keyboard, gamepad, mouse/touch as the Vita touch screen | written, not yet tested |
| WebGPU renderer (full speed, needed for Chromebooks) | ⏳ next |
| H.264 movies, save export/import | ⏳ planned |
| Online features | ❌ browsers can't open raw sockets |

Firefox is not a target.

## Requirements

- Google Chrome (desktop or ChromeOS)
- [Emscripten](https://emscripten.org/) (tested with 7.0.5), Python 3 and Node.js, to build and serve
- Your own Project Nativ recompilation of the game: a `recomp/` folder (`game*.c`, `mod_*.c`, `*.img`) with
  `analysis/` next to it
- Your own dumped `app0` folder
- About 8 GB of free RAM for an optimised link (`--quick` needs far less)

## Build

```bash
source env.sh     # emsdk's emcc, python and node on PATH (emsdk inside this folder, or set $EMSDK)
python build.py --recomp /path/to/recomp --target web --quick   # fast link, for development
python build.py --recomp /path/to/recomp --target web           # optimised link: ~15 min
```

The output goes to `build/web/`: the page, `game.js`, `game.wasm`, and `pack/` (your module images).

The first build compiles the generated code, which takes about 10 minutes. Later builds are incremental.

## Run

```bash
node server/serve.mjs   # http://localhost:8080, with the headers the page needs
```

Open **http://localhost:8080/build/web/** in Chrome. The first time, choose your `app0` folder (the one with
`eboot.bin`). It's copied into Chrome's private storage once, and never uploaded anywhere.

Opening `index.html` as a file doesn't work. The game needs `SharedArrayBuffer`, which needs the server's
cross-origin isolation headers.

### Controls

These are the native build's defaults:

- Cross Space · Circle C · Square F · Triangle E · L Q · R R
- Start Enter · Select Tab · D-pad arrow keys · left stick W A S D
- Fullscreen: F11 or double-click
- A gamepad works too, and the mouse or a touchscreen acts as the Vita's touch screen.

## How it works

- **Memory.** The game's 32-bit address space *is* the WebAssembly memory (4 GiB − 64 KiB, shared), so a guest
  address equals a wasm address. The host's own heap sits above 0x90000000 (`src/platform_web.c`).
- **Threads.** Guest threads are pthreads, which run as Web Workers. `main()` runs off the browser's main thread
  (`PROXY_TO_PTHREAD`).
- **Files.** WasmFS mounts OPFS at `/opfs`, and the runtime's normal POSIX file code reads from it.
- **Page.** `src/web_frontend.c` and `shell/` share one block of memory. Frames are drawn with WebGL, input is
  written in, and the audio rings are mixed by an AudioWorklet.
- **Compiler flag.** `-fwrapv-pointer` is required. Without it, clang treats guest addresses at or above
  0x80000000 as invalid pointer arithmetic on wasm32 and miscompiles accesses to them (see `build.py`).

## Layout

| Path | Contents |
|---|---|
| `build.py` | builds the generated code and the runtime, then links (`--target web` or `node`) |
| `shell/` | the page: import screen, loading, WebGL drawing, input, audio worklet |
| `src/` | the browser platform layer and front end |
| `nativ/` | Project Nativ's runtime, vendored. Changes are marked `NATIV_WEB` (see `nativ/ORIGIN.md`) |
| `server/serve.mjs` | the dependency-free localhost server |
| `run/run_node.cjs` | runs a `--target node` build headless under Node, for debugging |
| `spike/` | test and debugging tools (headless Chrome driver, call-log diff) |

## Licence

GPL-2.0-or-later, the same as Project Nativ (`LICENSE`). Third-party components keep their own licences
(`nativ/THIRD_PARTY.md`). This project is not affiliated with Sony, SEGA, Crypton Future Media or the Project Nativ
authors. All trademarks belong to their owners.
