#!/usr/bin/env python3
"""Build a Project Nativ recompilation for WebAssembly.

usage:  python build.py --recomp <game's recomp folder> [--target node|web] [--jobs N] [--debug]

  --recomp   the folder Project Nativ's `vitarecomp recompile/build` made for your copy of the game: it holds
             game.c, game_part*.c, mod_*.c and the *.img memory images. Nothing in it is changed.
  --target   node: a headless build that runs under Node.js with direct access to the host's files (for
             testing the port without a browser); web: the browser build (default).

Objects are kept in build/<target>/ and rebuilt only when their source, or the flags, change. The generated
game objects are shared by both targets (build/gen/), since they are compiled the same way for each.

Needs the Emscripten SDK on PATH (source env.sh, or emsdk_env). Output: build/<target>/game.js + game.wasm.
The .wasm contains the game's code: it's for your own use, never for publishing.
"""
import argparse
import concurrent.futures
import glob
import hashlib
import os
import shutil
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
NATIV = os.path.join(HERE, "nativ")
RT = os.path.join(NATIV, "runtime")
SRC = os.path.join(HERE, "src")
SUBDIRS = ("core", "gfx", "audio", "media", "input", "net", "ui", "platform", "debug")
INCLUDES = [f for d in SUBDIRS for f in ("-I", os.path.join(RT, d))] + ["-I", os.path.join(NATIV, "recompiler"), "-I", NATIV, "-I", os.path.join(SRC, "compat")]

# the runtime's sources, as Nativ's runtime/build.py lists them, with the POSIX platform file swapped for the browser's
RUNTIME = ("main hle libc io sysmem apputil trophy fios psarc gxp_index kernel gpu video audiodec audioin display gesture gxm_sony usse "
           "usse_spirv gfx_soft gfx_gpu gfx_dispatch gfx_coverage gfx_capture guestwatch metrics settings hooks motion window gpulock ngs "
           "stallprof waitstats memscan jpeg camera post ssao fsr/fsr framegen/framegen net np http sha1 ssl_local online/m2_server "
           "online/m2_wire online/m2_rooms online/m2_proxy online/discovery online/basic_msg online/stun online/overlay online/dht "
           "online/upnp online/aes128 online/status online/crypto").split()
WEB_SOURCES = [os.path.join(SRC, "platform_web.c")]

# Floating point exactly as Nativ builds it (no fused multiply-adds), so frames match the native build's.
# -fwrapv-pointer: a guest access is recomp_mem + (uint32_t)addr, which clang emits as `getelementptr inbounds nuw`. On
# wasm32 the index is 32 bits, so a constant address at or above 0x80000000 (every Sony module, 0x88000000 up) is a
# negative offset; LLVM takes that as poison and drops the access from alias analysis. libfios2's sceFiosInitialize then
# read its pathMax back from before the game's parameters were copied in (0 -> its 1024 default), sized the file-handle
# pool for 5 handles instead of 18, and every open after the 5 archive mounts failed (CANT_ALLOCATE_FH): the game looped
# forever after mot_db.farc. On a 64-bit host the index is 64 bits and the same code is well defined.
GEN_FLAGS = ["-O2", "-ffp-contract=off", "-fwrapv-pointer", "-w", "-pthread"]
HOST_FLAGS = ["-O2", "-ffp-contract=off", "-fwrapv-pointer", "-w", "-pthread", "-sUSE_SDL=3", "-sUSE_ZLIB=1", "-D_FILE_OFFSET_BITS=64"]
CXX_FLAGS = HOST_FLAGS + ["-std=c++17"]

# The one memory: 4 GiB - 64 KiB (a browser won't make exactly 4 GiB of shared wasm32 memory), all of it from the
# start: the guest's address space is the memory (src/platform_web.c has the map). GLOBAL_BASE 64 KiB keeps the
# module's static data off the page a guest NULL pointer reaches.
LINK_FLAGS = ["-pthread", "-sUSE_SDL=3", "-sUSE_ZLIB=1", "-sINITIAL_MEMORY=4294901760", "-sGLOBAL_BASE=65536",
              "-sPROXY_TO_PTHREAD", "-sSTACK_SIZE=4MB", "-sDEFAULT_PTHREAD_STACK_SIZE=16MB", "-sPTHREAD_POOL_SIZE=8",
              "-sPTHREAD_POOL_SIZE_STRICT=0", "-sALLOW_BLOCKING_ON_MAIN_THREAD=1", "-sENVIRONMENT=node,web,worker",
              "-sEXPORTED_RUNTIME_METHODS=ENV,FS,HEAPU8,HEAPU32", "--profiling-funcs"]
# node: the host's files (NODERAWFS), for headless runs. web: WasmFS, with the user's game files in the Origin Private
# File System at /opfs (src/web_frontend.c web_fs_init) and the module images written in by the page (shell/main.js).
TARGET_LINK = {
    "node": ["-sNODERAWFS=1", "-sEXIT_RUNTIME=1", "-sENVIRONMENT=node", "-sNODE_HOST_ENV=1"],
    "web": ["-sEXIT_RUNTIME=0", "-sENVIRONMENT=web,worker", "-sWASMFS=1"],
}
TARGET_FLAGS = {"node": [], "web": ["-DNATIV_WEB_BROWSER"]}
TARGET_SOURCES = [os.path.join(SRC, "web_frontend.c")]   # (compiled per target: TARGET_FLAGS)
SHELL = os.path.join(HERE, "shell")


def say(*a):
    print(*a, flush=True)


def die(msg):
    sys.exit(f"build: {msg}")


def emcc_cmd(cxx=False):
    exe = shutil.which("em++" if cxx else "emcc")
    if not exe: die("emcc isn't on PATH: source env.sh (or emsdk_env) first")
    return [exe]


def stamp_of(src, flags):
    h = hashlib.sha1()
    h.update("\0".join(flags).encode())
    h.update(str(os.path.getmtime(src)).encode())
    return h.hexdigest()


def compile_all(work, jobs):
    """work: (argv, src, obj, stamp). Compiles what's out of date in parallel; returns the sources that failed."""
    todo = []
    for argv, src, obj, stamp in work:
        try:
            if open(obj + ".stamp").read() == stamp and os.path.isfile(obj): continue
        except OSError:
            pass
        todo.append((argv, src, obj, stamp))
    if not todo: return []
    say(f"  compiling {len(todo)} file(s), {jobs} at a time")

    def one(w):
        argv, src, obj, stamp = w
        r = subprocess.run(argv + ["-o", obj + ".tmp"], capture_output=True, text=True)
        if r.returncode:
            sys.stderr.write(f"--- {os.path.basename(src)}\n{r.stderr}")
            return src
        os.replace(obj + ".tmp", obj)
        with open(obj + ".stamp", "w") as f: f.write(stamp)
        say(f"    {os.path.basename(src)}")
        return None

    with concurrent.futures.ThreadPoolExecutor(max_workers=jobs) as ex:
        return [s for s in ex.map(one, todo) if s]


def objname(path, root):
    rel = os.path.relpath(path, root).replace(os.sep, "_").replace("/", "_")
    return os.path.splitext(rel)[0] + ".o"


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--recomp", required=True)
    ap.add_argument("--target", choices=sorted(TARGET_LINK), default="web")
    # the game pack (the web target's pack/pack.json): its modules in load order (each at 0x88000000 + 0x1000000 * i),
    # title id and name; the entry point comes from the analysis next to the recompilation (../analysis/eboot.data.json)
    ap.add_argument("--modules", default="libc,libgxm_es4,libgpu_es4,libfios2,libscemp4,libsceavplayer")
    ap.add_argument("--title", default="PCSE00326")
    ap.add_argument("--name", default="Hatsune Miku: Project DIVA f")
    ap.add_argument("--jobs", type=int, default=max(1, min(8, (os.cpu_count() or 2) // 2)))
    ap.add_argument("--debug", action="store_true", help="assertions and debug info in the link")
    ap.add_argument("--quick", action="store_true", help="link without Binaryen's whole-module optimisation: seconds instead of ~15 minutes and 5+ GB of memory, for test runs")
    a = ap.parse_args()
    recomp = os.path.abspath(a.recomp)
    if not os.path.isfile(os.path.join(recomp, "game.c")): die(f"{recomp} has no game.c: give the folder Project Nativ recompiled the game into")

    gen_dir = os.path.join(HERE, "build", "gen"); host_dir = os.path.join(HERE, "build", "host"); out_dir = os.path.join(HERE, "build", a.target)
    for d in (gen_dir, host_dir, out_dir): os.makedirs(d, exist_ok=True)

    # 1. the generated code: the game and the Sony modules Nativ recompiled with it
    gen_src = [os.path.join(recomp, "game.c")] + sorted(glob.glob(os.path.join(recomp, "game_part*.c"))) + sorted(glob.glob(os.path.join(recomp, "mod_*.c")))
    rt_h = os.path.join(NATIV, "recompiler", "rt.h")
    work = []
    for s in gen_src:
        flags = GEN_FLAGS + ["-I", os.path.join(NATIV, "recompiler"), "-I", recomp]
        stamp = stamp_of(s, flags) + stamp_of(rt_h, [])
        work.append((emcc_cmd() + ["-c"] + flags + [s], s, os.path.join(gen_dir, os.path.splitext(os.path.basename(s))[0] + ".o"), stamp))
    say(f"generated code: {len(gen_src)} files from {recomp}")
    failed = compile_all(work, a.jobs)
    if failed: die("did not compile: " + ", ".join(map(os.path.basename, failed)))

    # 2. the runtime, LibAtrac9, Dear ImGui and the in-game menu
    imgui = os.path.join(NATIV, "third_party", "imgui")
    prompts_h = os.path.join(host_dir, "prompts_png.h")
    if not os.path.isfile(prompts_h):
        data = open(os.path.join(NATIV, "third_party", "kenney-prompts", "prompts.png"), "rb").read()
        with open(prompts_h, "w") as f:
            f.write("static const unsigned char prompts_png[] = {\n" + ",\n".join(",".join(map(str, data[i:i + 40])) for i in range(0, len(data), 40)) + "\n};\n")
    c_src = []
    for name in RUNTIME:
        for d in SUBDIRS:
            p = os.path.join(RT, d, name + ".c")
            if os.path.isfile(p): c_src.append(p); break
        else:
            die(f"no runtime source {name}.c")
    c_src += WEB_SOURCES + sorted(glob.glob(os.path.join(NATIV, "third_party", "libatrac9", "*.c")))
    cxx_src = [os.path.join(imgui, f) for f in ("imgui.cpp", "imgui_draw.cpp", "imgui_tables.cpp", "imgui_widgets.cpp",
                                                 os.path.join("backends", "imgui_impl_sdl3.cpp"), os.path.join("backends", "imgui_impl_sdlgpu3.cpp"))]
    cxx_src.append(os.path.join(RT, "ui", "overlay.cpp"))
    work = []
    for s in c_src:
        flags = HOST_FLAGS + INCLUDES
        work.append((emcc_cmd() + ["-c"] + flags + [s], s, os.path.join(host_dir, objname(s, HERE)), stamp_of(s, flags)))
    for s in cxx_src:
        flags = CXX_FLAGS + INCLUDES + ["-I", imgui, "-I", os.path.join(imgui, "backends"), "-I", host_dir]
        work.append((emcc_cmd(True) + ["-c"] + flags + [s], s, os.path.join(host_dir, objname(s, HERE)), stamp_of(s, flags)))
    tgt_dir = os.path.join(out_dir, "obj"); os.makedirs(tgt_dir, exist_ok=True)
    for s in TARGET_SOURCES:
        flags = HOST_FLAGS + INCLUDES + TARGET_FLAGS[a.target]
        work.append((emcc_cmd() + ["-c"] + flags + [s], s, os.path.join(tgt_dir, objname(s, HERE)), stamp_of(s, flags)))
    say(f"runtime: {len(c_src) + len(cxx_src) + len(TARGET_SOURCES)} files")
    failed = compile_all(work, max(a.jobs, 4))
    if failed: die("did not compile: " + ", ".join(map(os.path.basename, failed)))

    # 3. link
    objs = [w[2] for w in work] + [os.path.join(gen_dir, os.path.splitext(os.path.basename(s))[0] + ".o") for s in gen_src]
    out = os.path.join(out_dir, "game.js")
    link = emcc_cmd(True) + (["-O1"] if a.quick else ["-O2"]) + objs + LINK_FLAGS + TARGET_LINK[a.target] + (["-sASSERTIONS=1", "-g2"] if a.debug else []) + ["-o", out]
    say(f"linking {out}")
    rsp = os.path.join(out_dir, "link.rsp")   # (a response file: the command line is longer than Windows allows)
    with open(rsp, "w") as f: f.write("\n".join('"' + x.replace("\\", "/") + '"' for x in link[1:]))
    r = subprocess.run([link[0], "@" + rsp])
    if r.returncode: die("link failed")
    say(f"built {out} ({os.path.getsize(os.path.join(out_dir, 'game.wasm')) / 1048576:.1f} MiB of wasm)")
    if a.target == "web":   # the page, and the game's module images next to it (pack/: recompiled from the user's game, never published)
        pack = os.path.join(out_dir, "pack"); os.makedirs(pack, exist_ok=True)
        for f in sorted(glob.glob(os.path.join(recomp, "*.img"))): shutil.copy2(f, pack)
        for f in os.listdir(SHELL): shutil.copy2(os.path.join(SHELL, f), out_dir)
        import json
        with open(os.path.join(recomp, "..", "analysis", "eboot.data.json")) as f: entry = json.load(f)["functions"]["module_start"] & ~1
        with open(os.path.join(pack, "pack.json"), "w") as f:
            json.dump({"entry": f"{entry:x}", "modules": a.modules.split(","), "title": a.title, "name": a.name}, f, indent=1)
        say(f"page: {out_dir}{os.sep}index.html, {len(glob.glob(os.path.join(pack, '*.img')))} module images in pack/")


if __name__ == "__main__":
    main()
