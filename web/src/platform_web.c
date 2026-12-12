/* platform.h in the browser (Emscripten, WebAssembly with shared memory and pthreads).
 *
 * Memory layout: the module has one shared memory of 4 GiB - 64 KiB, and the guest arena IS that memory:
 * recomp_mem is 0, so guest address a is wasm address a and the generated code needs no translation. Host data
 * has to stay out of the guest's ranges, which main.c's bump allocator and the images fix:
 *
 *   0x00000000 - 0x0000ffff   unused (GLOBAL_BASE is 64 KiB: a guest NULL dereference lands on nothing of ours)
 *   0x00010000 - 0x0fffffff   the module's static data and main stack, and malloc's first few allocations
 *   0x10000000 - 0x7fffffff   the guest heap (main.c GUEST_HEAP .. GUEST_HEAP_END)
 *   0x81000000 - 0x8fffffff   the game's image and its modules (0x88000000 + 0x1000000 * i)
 *   0x90000000 - 0xfff7ffff   HOST HEAP: malloc, pthread stacks, everything the runtime allocates (web_heap_init)
 *   0xfff80000 - 0xfffeffff   the images' import variables
 *   0xffff0000 - 0xffffffff   beyond the memory (a browser refuses exactly 4 GiB of shared wasm32 memory)
 *
 * There are no page protections and no fault signals in WebAssembly: plat_protect fails, so guestwatch.c's
 * texture write tracking stays off (it also checks !recomp_mem) and the GPU backend hashes instead. A guest fault
 * is a wasm trap, which ends the thread with a JavaScript error rather than reaching plat_set_crash_handler's
 * handler.
 */
#include "platform.h"
#include <emscripten.h>
#include <emscripten/heap.h>
#include <emscripten/threading.h>
#include <pthread.h>
#include <errno.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

#define WEB_HOST_HEAP_BASE 0x90000000u
#define WEB_GUEST_LOW      0x10000000u

/* Move malloc's break into the host range before the runtime allocates anything sizeable. Emscripten's sbrk keeps
 * its break behind emscripten_get_sbrk_ptr(); dlmalloc copes with a break that jumps (a new, non-contiguous
 * segment). Runs before every other constructor (priority 101, the first a program may use). */
__attribute__((constructor(101))) static void web_heap_init(void) {
	uintptr_t *brk = emscripten_get_sbrk_ptr();
	if (*brk >= WEB_GUEST_LOW) { emscripten_log(EM_LOG_ERROR, "nativ-web: static data reaches %#lx, into the guest heap", (unsigned long)*brk); abort(); }
	if (emscripten_get_heap_size() < 0xfff80000u) { emscripten_log(EM_LOG_ERROR, "nativ-web: the module's memory is %zu bytes, too small for the guest's 4 GiB space", emscripten_get_heap_size()); abort(); }
	*brk = WEB_HOST_HEAP_BASE;
}

/* main.c asks for the 4 GiB arena (1ull << 32, which a 32-bit size_t truncates to 0): the arena is the memory
 * itself, base 0 -- main.c's NATIV_WEB branch sets recomp_mem without calling this. Any other caller wants
 * ordinary zeroed memory. */
void *plat_reserve(size_t bytes) { return bytes ? calloc(1, bytes) : 0; }
void plat_thread_name(char *buf, size_t n) { if (n) buf[0] = 0; }
/* kernel.c names each host thread after its guest thread; Emscripten's libc has no pthread_setname_np */
int pthread_setname_np(pthread_t t, const char *name) { emscripten_set_thread_name(t, name); return 0; }
int plat_protect(void *p, size_t bytes, int writable) { (void)p; (void)bytes; (void)writable; errno = ENOSYS; return -1; }
size_t plat_page_size(void) { return 65536; }   /* the wasm page */

void plat_add_fault_hook(PlatFaultHook hook) { (void)hook; }   /* no faults to hook */
void plat_set_crash_handler(PlatCrashFn fn) { (void)fn; }
void plat_backtrace(FILE *f) {
	char buf[4096];
	int n = emscripten_get_callstack(EM_LOG_C_STACK | EM_LOG_JS_STACK, buf, sizeof buf);
	if (n > 0) { fflush(f); fputs(buf, f); fputc('\n', f); }
}

int plat_cpu_count(void) { int n = emscripten_num_logical_cores(); return n > 0 ? n : 1; }
double plat_cpu_seconds(void) { return emscripten_get_now() / 1000.0; }   /* (no per-process CPU time in a browser: wall time) */
uint64_t plat_now_us(void) { return (uint64_t)(emscripten_get_now() * 1000.0); }
uint64_t plat_timedwait_slack_us(void) { return 0; }
void plat_sleep_ns(uint64_t ns) {
	struct timespec ts = { (time_t)(ns / 1000000000u), (long)(ns % 1000000000u) };
	while (nanosleep(&ts, &ts) && errno == EINTR) ;
}
void plat_random(void *buf, size_t n) {
	unsigned char *p = buf;   /* getentropy (crypto.getRandomValues underneath) gives at most 256 bytes a call */
	for (size_t at = 0; at < n; at += 256) {
		size_t k = n - at < 256 ? n - at : 256;
		if (getentropy(p + at, k)) for (size_t i = 0; i < k; i++) p[at + i] = (unsigned char)(rand() ^ (time(0) >> (i % 24)));
	}
}
