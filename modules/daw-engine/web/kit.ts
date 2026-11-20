// Synthesised starter kit (same sounds as DefaultKit.kt).
export function buildKit(c: BaseAudioContext): [string, AudioBuffer][] {
  const sr = c.sampleRate;
  const render = (seconds: number, fn: (t: number) => number) => {
    const buf = c.createBuffer(2, Math.floor(seconds * sr), sr);
    const l = buf.getChannelData(0);
    for (let i = 0; i < l.length; i++) l[i] = Math.max(-1, Math.min(1, fn(i / sr)));
    buf.copyToChannel(l, 1);
    return buf;
  };
  const rng = (seed: number) => {
    let s = seed;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return (s / 4294967296) * 2 - 1;
    };
  };
  const kick = () => {
    let ph = 0;
    return render(0.5, (t) => {
      ph += (2 * Math.PI * (45 + 110 * Math.exp(-t * 30))) / sr;
      return Math.sin(ph) * Math.exp(-t * 7) * 0.95;
    });
  };
  const snare = () => {
    const r = rng(1);
    return render(0.3, (t) => Math.sin(2 * Math.PI * 190 * t) * Math.exp(-t * 25) * 0.5 + r() * Math.exp(-t * 14) * 0.6);
  };
  const hat = (decay: number) => {
    const r = rng(2);
    let prev = 0;
    return render(decay * 3, (t) => {
      const n = r();
      const hp = n - prev;
      prev = n;
      return hp * Math.exp(-t / decay) * 0.35;
    });
  };
  const clap = () => {
    const r = rng(3);
    return render(0.35, (t) => {
      let env = 0;
      for (const b of [0, 0.011, 0.022]) if (t >= b) env += Math.exp(-(t - b) * 90) * 0.6;
      if (t > 0.03) env += Math.exp(-(t - 0.03) * 12) * 0.5;
      return r() * env;
    });
  };
  const tom = (f: number) => {
    let ph = 0;
    return render(0.45, (t) => {
      ph += (2 * Math.PI * f * (1 + 0.5 * Math.exp(-t * 20))) / sr;
      return Math.sin(ph) * Math.exp(-t * 8) * 0.8;
    });
  };
  const rim = () =>
    render(0.08, (t) => (Math.sin(2 * Math.PI * 1700 * t) * 0.6 + Math.sin(2 * Math.PI * 820 * t) * 0.4) * Math.exp(-t * 70));
  return [
    ['Kick', kick()],
    ['Snare', snare()],
    ['Hat', hat(0.06)],
    ['Open Hat', hat(0.35)],
    ['Clap', clap()],
    ['Low Tom', tom(110)],
    ['Hi Tom', tom(180)],
    ['Rim', rim()],
  ];
}
