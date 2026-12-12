// The game's sound (src/web_frontend.c): one ring of interleaved s16 samples per Vita output port in the shared
// WebAssembly memory. Each render quantum this resamples every open port to the context's rate (linear), mixes them
// and advances each port's read counter, which is what paces the game.
const PORT0 = 56, PORT_SIZE = 32, PORTS = 8;

class NativPorts extends AudioWorkletProcessor {
  constructor(opts) {
    super();
    const { memory, shared } = opts.processorOptions;
    this.u32 = new Uint32Array(memory);
    this.i16 = new Int16Array(memory);
    this.base = shared >>> 2;               // WebShared, in words
    this.frac = new Float64Array(PORTS);    // each port's position between two source frames
    this.prev = new Float32Array(PORTS * 2);
    Atomics.store(this.u32, this.base + 11, 1);   // audio_running
    this.port.onmessage = (e) => { if (e.data === 'stop') Atomics.store(this.u32, this.base + 11, 0); };
  }
  process(_inputs, outputs) {
    const out = outputs[0], L = out[0], R = out[1] || out[0], n = L.length;
    L.fill(0); if (R !== L) R.fill(0);
    const u32 = this.u32, i16 = this.i16;
    for (let k = 0; k < PORTS; k++) {
      const w = this.base + ((PORT0 + k * PORT_SIZE) >>> 2);
      if (!Atomics.load(u32, w)) continue;                       // open
      const rate = u32[w + 1], ch = u32[w + 2], cap = u32[w + 3], data = u32[w + 4];
      const wr = Atomics.load(u32, w + 5); let rd = Atomics.load(u32, w + 6);
      const gain = u32[w + 7] / 65536 / 32768;
      if (!rate || !ch || !cap) continue;
      const fb = ch * 2, step = rate / sampleRate;
      let avail = ((wr - rd) >>> 0) / fb | 0;
      let f = this.frac[k], pl = this.prev[2 * k], pr = this.prev[2 * k + 1];
      let used = 0;
      for (let i = 0; i < n; i++) {
        f += step;
        while (f >= 1) {                      // the next source frame
          if (used >= avail) break;
          const at = ((rd + used * fb) & (cap - 1)) >>> 0;
          const s = (data + at) >>> 1;
          pl = i16[s]; pr = ch > 1 ? i16[s + 1] : pl;
          used++; f -= 1;
        }
        if (f >= 1) { f = 0; break; }         // ran dry: silence from here
        L[i] += pl * gain; R[i] += pr * gain;
      }
      this.frac[k] = f; this.prev[2 * k] = pl; this.prev[2 * k + 1] = pr;
      if (used) Atomics.store(u32, w + 6, (rd + used * fb) >>> 0);
    }
    for (let i = 0; i < n; i++) { if (L[i] > 1) L[i] = 1; else if (L[i] < -1) L[i] = -1; if (R !== L) { if (R[i] > 1) R[i] = 1; else if (R[i] < -1) R[i] = -1; } }
    return true;
  }
}
registerProcessor('nativ-ports', NativPorts);
