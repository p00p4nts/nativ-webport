#include <emscripten.h>
#include <stdio.h>
#include <stdint.h>
int main(void) {
	EM_ASM({ console.log('wasmMemory bytes', wasmMemory.buffer.byteLength, 'HEAPU8', HEAPU8.length); });
	uint32_t a[] = {0x01000000u, 0x08000000u, 0x10000000u, 0x10148000u, 0x40000000u, 0x7ff00000u};
	for (int i = 0; i < 6; i++) { printf("store %#x\n", a[i]); fflush(stdout); *(volatile uint32_t *)(uintptr_t)a[i] = 1; }
	printf("ok\n");
	return 0;
}
