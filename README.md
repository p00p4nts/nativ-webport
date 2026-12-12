<p align="center"><img src="assets/brand/banner.svg" alt="Project Nativ" width="720"></p>

# Nativ Web Port

**Play your PS Vita games in Google Chrome.** This is a fork of [Project Nativ](https://github.com/TheLostPantheon/nativ)
that ports it to the web browser. Project Nativ statically recompiles a PS Vita game from **your own copy** into a
native program. This fork compiles that same program to **WebAssembly**, so it runs in a Chrome tab on a PC or a
Chromebook.

- No emulator: the game's own recompiled code runs in the browser.
- Nothing reimplemented in JavaScript: the real game, with its own graphics code, audio and game logic.
- No game data in this repository, ever. You build it from a game you own.

First target: *Hatsune Miku: Project DIVA f* (US, PCSE00326, version 1.00).

> ⚠️ **Work in progress.** The game boots and plays its sound in Chrome. The picture is correct but slow (about
> 6 fps) until the WebGPU renderer is finished.

## Status

| Feature | State |
|---|---|
| Boots the real game in Chrome | ✅ |
| Game files kept in the browser's private storage (imported once) | ✅ |
| Sound | ✅ |
| Picture | ✅ correct, but ~6 fps (software renderer) |
| Keyboard, gamepad, mouse / touchscreen | written, being tested |
| Loading screen, error screen, fullscreen | ✅ |
| WebGPU renderer (full speed, needed for Chromebooks) | ⏳ in progress |
| Movies (H.264), save export/import | ⏳ planned |
| Online features | ❌ browsers can't open raw network sockets |

Browser: **Google Chrome** (Windows, macOS, Linux, ChromeOS). Firefox is not supported.

---

## How to run it

You do steps 1–3 once on a PC (Windows, macOS or Linux). After that, playing is just steps 4–5.

### What you need

- **Your own copy** of the game, dumped from your Vita, plus Sony's firmware update file (PUP). These are what
  Project Nativ needs.
- **Google Chrome**
- **Python 3**, **Git** and **Node.js**
- About **15 GB** of free disk space and **8 GB of RAM**

### Step 1: Recompile your game with Project Nativ

This repository contains the full Project Nativ pipeline, so follow its normal steps first (more detail in
[docs](docs/)). From the top of this checkout:

```bash
python -m venv .venv && .venv/bin/pip install -r requirements.txt     # Windows: .venv\Scripts\pip
./vitarecomp firmware <your PUP file>    # decrypt Sony's firmware
./vitarecomp add <your game dump>        # add your copy of the game
./vitarecomp analyze PCSE00326           # find the game's functions
./vitarecomp recompile PCSE00326         # translate them to C
```

On Windows, run each stage as `.\.venv\Scripts\python.exe .\pipeline\vitarecomp.py <stage> ...` instead of
`./vitarecomp`.

That gives you the game's **recompilation folder** (`recomp/`, with `game*.c`, `mod_*.c` and `*.img` files, and
`analysis/` next to it), plus the game's **`app0`** folder (the one containing `eboot.bin`). You need both below.

### Step 2: Install Emscripten (the WebAssembly compiler)

Install it inside the `web/` folder:

```bash
cd web
git clone https://github.com/emscripten-core/emsdk.git
cd emsdk
./emsdk install latest      # Windows: emsdk.bat install latest
./emsdk activate latest     # Windows: emsdk.bat activate latest
cd ..
```

### Step 3: Build the web version

Still in `web/`, using Git Bash on Windows, or any terminal on macOS and Linux:

```bash
source env.sh
python build.py --recomp /path/to/your/recomp --target web --quick
```

- The first build compiles the whole game, which takes **10–15 minutes**. Later builds only redo what changed.
- `--quick` links in seconds. Leave it out for an optimised build: about 15 minutes and 5+ GB of RAM.
- The result is in `web/build/web/`. Keep it to yourself: it's built from your game.

### Step 4: Start the local server

```bash
cd web
node server/serve.mjs
```

It prints `serving ... at http://localhost:8080/`. **Leave this window open** while you play.

> Why a server? The game needs `SharedArrayBuffer`, which Chrome only allows on pages served with special security
> headers. Opening `index.html` as a file **won't work**.

### Step 5: Play in Chrome

1. Open **http://localhost:8080/build/web/** in Google Chrome.
2. **First time only:** click **Choose app0 folder…** and pick your game's `app0` folder (the one with
   `eboot.bin`). Chrome asks for permission to read the folder; allow it. The files (about 2.6 GB) are copied into
   Chrome's private storage. This takes a few minutes, and the files never leave your computer.
3. The game loads and starts. **Click the page or press a key once** to turn the sound on (Chrome requires this).

Next time, just start the server (step 4) and open the page. There's no import again.

### Controls

| Vita | Keyboard | Gamepad |
|---|---|---|
| Cross / Circle / Square / Triangle | Space / C / F / E | A / B / X / Y |
| L / R | Q / R | bumpers |
| Start / Select | Enter / Tab | Start / Back |
| D-pad | arrow keys | D-pad |
| Left stick | W A S D | left stick |
| Touch screen | mouse or touchscreen | — |
| Fullscreen | F11 or double-click | — |

### Troubleshooting

| Problem | Fix |
|---|---|
| "needs cross-origin isolation" error | Open the page through `http://localhost:8080`, not as a file, and keep the server running. |
| "cannot open folders" | Use Google Chrome; other browsers lack the folder picker. |
| "Not enough browser storage" | Free some disk space. Chrome lets a site use part of your free space. |
| The page still shows the old version after a rebuild | Press **Ctrl + Shift + R**. |
| Want to import the game files again | Use **Import the game files again** on the error screen, or clear the site's data in Chrome's settings. |
| No sound | Click the page or press a key once. |

---

## How the web port works

- The game's 32-bit memory *is* the WebAssembly memory (4 GiB, shared), so game addresses work unchanged.
- The game's threads run as Web Workers. Its files are read from Chrome's private storage (OPFS) through
  Emscripten's WasmFS.
- A small page (`web/shell/`) shares memory with the game. It draws the frames with WebGL, sends keyboard, gamepad
  and touch input, and plays the sound through an AudioWorklet.
- Changes to Nativ's runtime for the browser are marked `NATIV_WEB`.

All the details are in [`web/README.md`](web/README.md).

## Repository layout

| Folder | What's in it |
|---|---|
| `web/` | **The web port:** build script, the page, the browser platform layer, the local server, test tools |
| `pipeline/`, `recompiler/`, `decrypt/` | Project Nativ's pipeline: decrypting, analysing and recompiling your game |
| `runtime/` | Project Nativ's runtime (the native version). The web port builds its own copy in `web/nativ/`. |
| `launcher/`, `packs/`, `servers/`, `dev/`, `docs/`, `third_party/`, `assets/` | Project Nativ, unchanged |

## Nothing of the game ships

This repository holds no game code, game data or firmware, and never will. You supply your own copy and the
firmware, and everything is decrypted, recompiled and built on your machine. Don't share your `recomp/` folder,
`.img` files, `game.wasm` or `app0`.

## Credits and licence

- **[Project Nativ](https://github.com/TheLostPantheon/nativ)** by TheLostPantheon and its contributors (see
  `CONTRIBUTORS.md`) does the recompilation and the runtime this port is built on. Please support the original
  project.
- **The web port** is the `web/` folder in this fork.

Free software under the **GNU General Public License, version 2 or later** (`LICENSE`), the same as Project Nativ.
Third-party code keeps its own licence (`THIRD_PARTY.md`).

Not affiliated with Sony, SEGA, Crypton Future Media or the Project Nativ developers. All trademarks belong to
their owners. Made with the help of AI tools.
