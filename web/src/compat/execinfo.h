/* <execinfo.h> for the web build: glibc/macOS's backtrace API, which WebAssembly has no way to provide (a wasm
 * module can't walk its own stack). Nativ uses it only for diagnostics (crash reports, "first called from" lines,
 * NGS's caller tags), so an empty backtrace is correct, just less informative. platform_web.c's plat_backtrace gives
 * the browser's own call stack instead. */
#ifndef NATIV_WEB_EXECINFO_H
#define NATIV_WEB_EXECINFO_H
static inline int backtrace(void **buf, int n) { (void)buf; (void)n; return 0; }
static inline char **backtrace_symbols(void *const *buf, int n) { (void)buf; (void)n; return 0; }
static inline void backtrace_symbols_fd(void *const *buf, int n, int fd) { (void)buf; (void)n; (void)fd; }
#endif
