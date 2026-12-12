# source this: puts the Emscripten toolchain (emsdk installed inside this folder, or $EMSDK) on PATH
#   source env.sh            then: python build.py --recomp "$GAME" --target web
HERE=$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)
export EMSDK=${EMSDK:-$HERE/emsdk}
export EM_CONFIG=$EMSDK/.emscripten
export EMSDK_PYTHON=$(ls -d $EMSDK/python/*/python.exe 2>/dev/null | head -1)
[ -n "$EMSDK_PYTHON" ] || EMSDK_PYTHON=$(command -v python3 || command -v python)
export PATH="$EMSDK/upstream/emscripten:$EMSDK/upstream/bin:$(dirname "$EMSDK_PYTHON"):$(ls -d $EMSDK/node/*_64bit/bin $EMSDK/node/*_64bit 2>/dev/null | head -1):$PATH"
export NATIV=${NATIV:-$HOME/ProjectNativ}   # a Project Nativ checkout (only build.py's --nativ-src uses it)
export GAME=${GAME:-$HERE/../recomp}       # your recompilation (recomp/ with game*.c, *.img; analysis/ next to it)
