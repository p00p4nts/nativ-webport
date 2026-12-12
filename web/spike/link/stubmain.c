/* Stage-0 link spike: link every generated object into one module with the Nativ runtime replaced by
 * stubs, to measure the final .wasm size and whether browsers compile and instantiate it. main() only checks
 * that the generated address tables work (guest address -> wasm function); no game code runs. */
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>

typedef struct Cpu Cpu;
typedef void (*GuestFn)(Cpu *);
uint8_t *recomp_mem;   /* the guest arena's base: 0 in the browser design (guest address == wasm address) */

static void stub(const char *what) { fprintf(stderr, "stub %s\n", what); abort(); }
void recomp_call_external(Cpu *c, uint32_t a) { (void)c; (void)a; stub("call_external"); }
void recomp_unimplemented(Cpu *c, uint32_t a) { (void)c; (void)a; stub("unimplemented"); }
void recomp_missed_jump(Cpu *c, uint32_t a, int t) { (void)c; (void)a; (void)t; stub("missed_jump"); }

/* rt.h's per-thread state: the exclusive monitor (ldrex/strex) and the thread pointer register (TPIDRURO) */
__thread uint32_t recomp_excl_addr, recomp_excl_val;
__thread int recomp_excl_valid;
__thread uint64_t recomp_excl_val64;
__thread uint32_t recomp_tpidruro;

/* each recompiled Sony module registers its tables from a constructor */
static struct { const char *name; GuestFn (*lookup)(uint32_t); } mods[16];
static int nmods;
void recomp_register_module(const char *name, GuestFn (*lookup)(uint32_t), const char *(*import_name)(uint32_t), int (*is_arm)(uint32_t)) {
	(void)import_name; (void)is_arm;
	if (nmods < 16) { mods[nmods].name = name; mods[nmods].lookup = lookup; nmods++; }
}
extern GuestFn recomp_lookup(uint32_t addr);
extern const char *recomp_import_name(uint32_t addr);

int main(void) {
	printf("LINKSPIKE instantiated, main reached; %d Sony modules registered:", nmods);
	for (int i = 0; i < nmods; i++) printf(" %s", mods[i].name);
	printf("\n");
	uint32_t probes[] = {0x81000000u, 0x81000014u, 0x8115a396u, 0x81000001u /* mid-nothing: expect none */};
	for (int i = 0; i < 4; i++) printf("LINKSPIKE game lookup %#x -> %s\n", probes[i], recomp_lookup(probes[i]) ? "wasm function" : "none");
	printf("LINKSPIKE import 0x815aa288 is %s\n", recomp_import_name(0x815aa288u));
	return 0;
}
