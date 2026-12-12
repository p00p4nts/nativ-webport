# Origin

`runtime/`, `recompiler/rt.h`, `third_party/`, `LICENSE` and `THIRD_PARTY.md` are copied unchanged from
Project Nativ v0.1.6 (GPL-2.0-or-later), then patched for WebAssembly. Each change from the original is marked in
the code with a `NATIV_WEB` comment or `#ifdef __EMSCRIPTEN__`, so a diff against v0.1.6 shows the port and nothing
else. Files that exist only in the web port live in `../src/`, not here.
