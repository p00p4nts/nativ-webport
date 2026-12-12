/* Stage-0 spike: can a browser give the Nativ runtime what it needs?
 *  1. one 4 GiB shared wasm32 memory, so guest address a == wasm address a (recomp_mem = 0),
 *     including the Vita's top page 0xfff80000 where import variables live
 *  2. ~40 pthreads (the native run had 32 guest threads), each with a 16 MiB stack as kernel.c asks
 *  3. how deep a worker can recurse with big frames (recompiled guest frames are large) */
#include <emscripten.h>
#include <emscripten/heap.h>
#include <emscripten/threading.h>
#include <pthread.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define NTHREADS 40
static volatile int alive;

static void *worker(void *arg) {
	__atomic_add_fetch(&alive, 1, __ATOMIC_SEQ_CST);
	volatile char buf[1 << 20];   /* touch 1 MiB of this thread's stack */
	memset((char *)buf, (int)(intptr_t)arg, sizeof buf);
	return (void *)(intptr_t)buf[12345];
}

static volatile int max_depth;
static int __attribute__((noinline)) deep(int d, volatile uint32_t *seed) {
	volatile uint32_t frame[256];   /* ~1 KiB of C frame, like a guest function's register spill */
	frame[d & 255] = *seed + d;
	max_depth = d;
	if (d >= 1000000) return frame[0];
	return deep(d + 1, frame + (d & 255)) + frame[(d * 7) & 255];
}
static void *stack_probe(void *arg) {
	volatile uint32_t s = 1;
	(void)arg;
	return (void *)(intptr_t)deep(0, &s);
}

int main(void) {
	/* 1. memory: the whole 32-bit space, read and written at guest addresses the Vita uses */
	size_t heap = (size_t)emscripten_get_heap_size();
	printf("RESULT initial_heap=%zu\n", heap);
	if (heap < 0xfff81000u) {   /* a growable build: grow to the largest size the browser gives */
		size_t want[] = {(size_t)4 << 30, 0xffff0000u, 0xfff81000u, 3u << 30, 2u << 30};
		for (unsigned i = 0; i < 5 && heap < want[i]; i++)
			if (emscripten_resize_heap(want[i])) { printf("RESULT grew_to=%zu\n", want[i]); break; }
			else printf("RESULT grow_failed=%zu\n", want[i]);
		heap = (size_t)emscripten_get_heap_size();
	}
	printf("RESULT heap_size_bytes=%zu\n", heap);
	uint32_t probes[] = {0x10148000u, 0x1d300000u, 0x40000000u, 0x81000000u, 0x90000000u, 0xfff80000u, 0xfffffffcu};
	int ok = 1;
	for (unsigned i = 0; i < sizeof probes / sizeof *probes; i++) {
		if ((uint64_t)probes[i] + 4 > (uint64_t)heap) { printf("RESULT probe %#x beyond memory\n", probes[i]); ok = 0; continue; }
		volatile uint32_t *p = (volatile uint32_t *)(uintptr_t)probes[i];
		*p = probes[i] ^ 0xa5a5a5a5u;
		if (*p != (probes[i] ^ 0xa5a5a5a5u)) ok = 0;
	}
	printf("RESULT memory_identity_map=%s\n", ok ? "ok" : "FAIL");

	/* 2. threads */
	pthread_attr_t at; pthread_attr_init(&at); pthread_attr_setstacksize(&at, 16u << 20);
	pthread_t th[NTHREADS]; int made = 0;
	for (int i = 0; i < NTHREADS; i++) if (pthread_create(&th[i], &at, worker, (void *)(intptr_t)i) == 0) made++;
	for (int i = 0; i < made; i++) pthread_join(th[i], 0);
	printf("RESULT threads_created=%d threads_ran=%d (16 MiB stacks)\n", made, alive);

	/* 3. stack depth in a worker (a trap here ends the probe; the last depth reached is what counts) */
	printf("RESULT stack_probe_start\n");
	fflush(stdout);
	pthread_t sp; pthread_create(&sp, &at, stack_probe, 0);
	for (int i = 0; i < 50; i++) { emscripten_thread_sleep(100); }
	printf("RESULT stack_depth_reached=%d frames_of_1KiB (approx %d KiB)\n", (int)max_depth, (int)max_depth);
	printf("RESULT done\n");
	fflush(stdout);
	return 0;
}
