/**
 * WSOLA time stretch (for the sampler's TIME LOCK): returns the channels stretched by `factor`
 * (output length = input length × factor) without changing pitch. Played back `factor` times
 * faster, the result has the original length at the new pitch.
 *
 * Same algorithm as stretchWsola() in the native engine (SamplerInstrument.cpp).
 */
export function stretchWsola(channels: Float32Array[], sampleRate: number, factor: number): Float32Array[] {
  const len = channels[0]?.length ?? 0;
  if (len < 2 || Math.abs(factor - 1) < 1e-6) return channels.map((c) => c.slice());
  // ~40 ms frames, 50% overlap (periodic Hann sums to 1), search ±10 ms for the best splice.
  const N = Math.max(256, 2 * Math.round((sampleRate * 0.04) / 2));
  const Hs = N / 2;
  const tol = Math.round(sampleRate * 0.01);
  const win = new Float32Array(N);
  for (let n = 0; n < N; n++) win[n] = 0.5 - 0.5 * Math.cos((2 * Math.PI * n) / N);

  // Mono mix for the similarity search.
  const mono = new Float32Array(len);
  for (const c of channels) for (let i = 0; i < len; i++) mono[i] += c[i] / channels.length;
  const at = (i: number) => (i >= 0 && i < len ? mono[i] : 0);

  const outLen = Math.max(2, Math.round(len * factor));
  const out = channels.map(() => new Float32Array(outLen + N));
  let prev = 0; // input position used for the previous frame
  const frames = Math.ceil(outLen / Hs) + 1;
  for (let k = 0; k < frames; k++) {
    const outPos = k * Hs;
    const nominal = Math.round(outPos / factor);
    let best = nominal;
    if (k > 0) {
      // Pick the frame that best continues the previous one (natural continuation prev + Hs).
      const ref = prev + Hs;
      let bestScore = -Infinity;
      const lo = Math.max(0, nominal - tol);
      const hi = Math.min(len - 1, nominal + tol);
      for (let cand = lo; cand <= hi; cand += 2) {
        let score = 0;
        for (let n = 0; n < Hs; n += 4) score += at(ref + n) * at(cand + n);
        if (score > bestScore) {
          bestScore = score;
          best = cand;
        }
      }
    }
    prev = best;
    for (let ch = 0; ch < channels.length; ch++) {
      const src = channels[ch];
      const dst = out[ch];
      for (let n = 0; n < N; n++) {
        const i = best + n;
        if (i >= len) break;
        dst[outPos + n] += src[i] * win[n];
      }
    }
  }
  // The first half-frame has no partner overlap: undo its window so the attack isn't faded in.
  // (Frame 0 starts at input 0, so output and input line up there.)
  out.forEach((dst, ch) => {
    for (let n = 0; n < Hs && n < outLen && n < len; n++) dst[n] = channels[ch][n];
  });
  return out.map((d) => d.subarray(0, outLen));
}
