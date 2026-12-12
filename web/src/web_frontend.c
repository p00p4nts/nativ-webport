/*
 * The browser front end's C half (NATIV_WEB). The page (shell/main.js) and the game share one block of memory,
 * WebShared, whose address web_shared() gives the page:
 *   video  the software renderer's frames (window_present) go into one of three buffers; frame_ptr/frame_seq name
 *          the newest complete one, and the page draws it with WebGL on its own requestAnimationFrame.
 *   input  the page writes the Vita buttons, sticks and front-panel touch it reads from the keyboard, gamepads and
 *          pointer; window_input (window.c) takes them from here.
 *   audio  one ring of s16 samples per Vita output port (sceAudioOut); an AudioWorklet (shell/audio-worklet.js)
 *          resamples and mixes them. audio_output paces the game as the native build does: it returns once at most
 *          `depth` buffers wait. Until the page's AudioContext runs (a browser starts one only after a click or a
 *          key), the rings are drained at real-time rate instead, so the game is paced the same and isn't stuck.
 * Layout: shell/main.js and shell/audio-worklet.js read the same offsets (WEB_SHARED_VERSION guards them).
 *
 * File access (web_fs_init): the browser target keeps the user's game files in the Origin Private File System,
 * mounted at /opfs by WasmFS's OPFS backend; the node target uses the host's files (NODERAWFS) and does nothing here.
 */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>
#include <emscripten.h>
#ifdef NATIV_WEB_BROWSER
#include <emscripten/wasmfs.h>
#endif

#define WEB_SHARED_MAGIC 0x4e575342u   /* "BSWN" */
#define WEB_SHARED_VERSION 1
#define WEB_PORTS 8
#define WEB_RING_BYTES (1u << 18)      /* 256 KiB a port: ~1.4 s of 48 kHz stereo */
#define WEB_FRAME_MAX (1920u * 1088u * 4u)

typedef struct {
	volatile uint32_t open;    /* 0 closed, 1 open */
	uint32_t rate, chans;      /* the port's format: s16, interleaved */
	uint32_t cap;              /* ring bytes (a power of two) */
	uint32_t data;             /* the ring's address */
	volatile uint32_t wr, rd;  /* free-running byte counters: the game writes wr, the worklet (or the stand-in) rd */
	volatile uint32_t gain_q16;
} WebPort;

typedef struct {
	uint32_t magic, version;                 /* 0, 4 */
	volatile uint32_t frame_seq;             /* 8: bumped after each complete frame */
	volatile uint32_t frame_w, frame_h;      /* 12, 16 */
	volatile uint32_t frame_ptr;             /* 20: the newest complete frame, RGBA, frame_w * 4 bytes a row */
	volatile uint32_t in_buttons;            /* 24: Vita button bits (window.c's enum) */
	volatile uint32_t in_sticks;             /* 28: lx | ly << 8 | rx << 16 | ry << 24, 128 = centre */
	volatile int32_t in_touch, in_tx, in_ty; /* 32, 36, 40: front panel, 1920x1088 */
	volatile uint32_t audio_running;         /* 44: the page's AudioContext is running and the worklet reads rd */
	uint32_t nports, pad;                    /* 48, 52 */
	WebPort port[WEB_PORTS];                 /* 56: 32 bytes each */
} WebShared;
_Static_assert(sizeof(WebPort) == 32 && __builtin_offsetof(WebShared, port) == 56, "shell/main.js reads these offsets");

static WebShared shared = { WEB_SHARED_MAGIC, WEB_SHARED_VERSION, 0, 0, 0, 0, 0, 0x80808080u };
static uint8_t *frames[3];

EMSCRIPTEN_KEEPALIVE uint32_t web_shared(void) { return (uint32_t)(uintptr_t)&shared; }

static uint64_t now_us(void) { struct timespec t; clock_gettime(CLOCK_MONOTONIC, &t); return (uint64_t)t.tv_sec * 1000000u + (uint64_t)t.tv_nsec / 1000u; }

/* ---- video */
void web_present(const uint8_t *src, uint32_t w, uint32_t h, uint32_t pitch_px) {
	if (!w || !h || 4ull * w * h > WEB_FRAME_MAX) return;
	if (!frames[0]) for (int i = 0; i < 3; i++) if (!(frames[i] = malloc(WEB_FRAME_MAX))) return;
	/* the buffer neither the newest frame nor the one before it (which the page may still be copying) */
	const uint32_t seq = shared.frame_seq + 1;
	uint8_t *dst = frames[seq % 3];
	if (pitch_px == w) memcpy(dst, src, 4u * w * h);
	else for (uint32_t y = 0; y < h; y++) memcpy(dst + 4u * w * y, src + 4u * pitch_px * y, 4u * w);
	shared.frame_w = w; shared.frame_h = h;
	__atomic_store_n(&shared.frame_ptr, (uint32_t)(uintptr_t)dst, __ATOMIC_RELEASE);
	__atomic_store_n(&shared.frame_seq, seq, __ATOMIC_RELEASE);
}

/* ---- input (window.c's window_input calls this first) */
void web_input(uint32_t *buttons, uint8_t sticks[4], int *touch, int *tx, int *ty) {
	*buttons = __atomic_load_n(&shared.in_buttons, __ATOMIC_ACQUIRE);
	const uint32_t s = __atomic_load_n(&shared.in_sticks, __ATOMIC_ACQUIRE);
	for (int i = 0; i < 4; i++) sticks[i] = (uint8_t)(s >> (8 * i));
	*touch = shared.in_touch; *tx = shared.in_tx; *ty = shared.in_ty;
}

/* ---- audio: the native build's interface (window.c, which leaves these to this file here) */
static uint64_t stand_in_us[WEB_PORTS];   /* the real-time drain while no AudioContext runs: when it last moved rd */
static void stand_in_drain(int k) {
	WebPort *p = &shared.port[k];
	const uint64_t t = now_us();
	if (__atomic_load_n(&shared.audio_running, __ATOMIC_ACQUIRE)) { stand_in_us[k] = t; return; }
	if (!stand_in_us[k]) { stand_in_us[k] = t; return; }
	const uint64_t bps = (uint64_t)p->rate * p->chans * 2;
	uint64_t n = (t - stand_in_us[k]) * bps / 1000000u;
	n -= n % (p->chans * 2);
	if (!n) return;
	stand_in_us[k] += n * 1000000u / bps;
	const uint32_t q = p->wr - p->rd;
	__atomic_store_n(&p->rd, p->rd + (uint32_t)(n < q ? n : q), __ATOMIC_RELEASE);
}
int audio_open(uint32_t freq, uint32_t channels, uint32_t samples) {
	(void)samples;
	for (int k = 0; k < WEB_PORTS; k++) {
		WebPort *p = &shared.port[k];
		if (p->open) continue;
		if (!p->data) { void *d = calloc(1, WEB_RING_BYTES); if (!d) return 0; p->data = (uint32_t)(uintptr_t)d; p->cap = WEB_RING_BYTES; }
		p->rate = freq; p->chans = channels; p->gain_q16 = 65536;
		p->rd = p->wr = 0; stand_in_us[k] = 0;
		if ((uint32_t)k + 1 > shared.nports) shared.nports = (uint32_t)k + 1;
		__atomic_store_n(&p->open, 1, __ATOMIC_RELEASE);
		return k + 1;
	}
	return 0;
}
void audio_close(int dev) {
	if (dev < 1 || dev > WEB_PORTS) return;
	__atomic_store_n(&shared.port[dev - 1].open, 0, __ATOMIC_RELEASE);
}
int audio_rest_bytes(int dev) {
	if (dev < 1 || dev > WEB_PORTS || !shared.port[dev - 1].open) return 0;
	stand_in_drain(dev - 1);
	WebPort *p = &shared.port[dev - 1];
	return (int)(p->wr - __atomic_load_n(&p->rd, __ATOMIC_ACQUIRE));
}
void audio_output(int dev, const void *buf, uint32_t bytes) {
	if (dev < 1 || dev > WEB_PORTS) return;
	WebPort *p = &shared.port[dev - 1];
	if (!p->open || bytes > p->cap / 2) return;
	extern int settings_int(const char *key, int def);
	static int depth = -1;
	if (depth < 0) { depth = getenv("RECOMP_AUDIO_QUEUE") ? atoi(getenv("RECOMP_AUDIO_QUEUE")) : settings_int("audio_buffers", 2); if (depth < 1) depth = 1; if (depth > 4) depth = 4; }
	/* room for this buffer first (a full ring: the worklet stopped; give it 200 ms, then drop the oldest) */
	for (int i = 0; p->cap - (p->wr - __atomic_load_n(&p->rd, __ATOMIC_ACQUIRE)) < bytes; i++) {
		stand_in_drain(dev - 1);
		if (i > 200) { __atomic_store_n(&p->rd, p->wr - (p->cap - bytes), __ATOMIC_RELEASE); break; }
		usleep(1000);
	}
	uint8_t *ring = (uint8_t *)(uintptr_t)p->data;
	const uint32_t at = p->wr & (p->cap - 1), first = bytes < p->cap - at ? bytes : p->cap - at;
	memcpy(ring + at, buf, first);
	memcpy(ring, (const uint8_t *)buf + first, bytes - first);
	__atomic_store_n(&p->wr, p->wr + bytes, __ATOMIC_RELEASE);
	/* pacing: return once at most `depth` buffers wait behind the one playing (window.c's audio_output) */
	while (p->wr - __atomic_load_n(&p->rd, __ATOMIC_ACQUIRE) > (uint32_t)depth * bytes) { stand_in_drain(dev - 1); usleep(1000); }
}

/* ---- files */
void web_fs_init(void) {
#ifdef NATIV_WEB_BROWSER
	backend_t opfs = wasmfs_create_opfs_backend();
	if (!opfs || wasmfs_create_directory("/opfs", 0777, opfs) != 0) fprintf(stderr, "web: could not mount the Origin Private File System at /opfs\n");
	else fprintf(stderr, "web: game files from the Origin Private File System (/opfs)\n");
#endif
}
