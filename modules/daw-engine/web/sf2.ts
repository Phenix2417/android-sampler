// SoundFont 2 (.sf2) and SF3 (.sf3: the same, with Ogg Vorbis samples) reader: presets → playable zones (key / velocity range, sample, tuning,
// loop, volume envelope). Same rules as the C++ reader (android/src/main/cpp/SoundFont.cpp).

export type SfSampleHdr = { start: number; end: number; loopStart: number; loopEnd: number; rate: number; root: number; correction: number; type: number };
/** Decodes one Ogg Vorbis sample (SF3): mono samples and their rate. */
export type OggDecoder = (ogg: Uint8Array) => Promise<{ data: Float32Array; rate: number }>;
export type SfZone = {
  keyLo: number;
  keyHi: number;
  velLo: number;
  velHi: number;
  sample: number;
  /** offsets into the whole sample data (frames) */
  start: number;
  end: number;
  loopStart: number;
  loopEnd: number;
  /** 0 no loop, 1 loop, 3 loop while held then play to the end */
  loopMode: number;
  root: number;
  /** cents added on top of (key - root) × scaleTuning */
  tune: number;
  scaleTuning: number;
  rate: number;
  /** linear gain (initial attenuation) */
  gain: number;
  pan: number; // -1..1
  delay: number;
  attack: number;
  hold: number;
  decay: number;
  sustain: number; // linear level 0..1
  release: number;
  exclusive: number;
};
export type SfPresetData = { bank: number; program: number; name: string; zones: SfZone[] };
export type SfData = { pcm: Int16Array; presets: SfPresetData[] };

const str = (b: Uint8Array, o: number, n: number) => {
  let s = '';
  for (let i = 0; i < n && b[o + i]; i++) s += String.fromCharCode(b[o + i]);
  return s.trim();
};

// Generators
const G = {
  startOffs: 0, endOffs: 1, startLoopOffs: 2, endLoopOffs: 3, startCoarse: 4, endCoarse: 12, pan: 17,
  delayVol: 33, attackVol: 34, holdVol: 35, decayVol: 36, sustainVol: 37, releaseVol: 38,
  instrument: 41, keyRange: 43, velRange: 44, startLoopCoarse: 45, attenuation: 48, endLoopCoarse: 50,
  coarseTune: 51, fineTune: 52, sampleID: 53, sampleModes: 54, scaleTuning: 56, exclusive: 57, rootKey: 58,
} as const;
const DEFAULTS: Record<number, number> = {
  [G.delayVol]: -12000, [G.attackVol]: -12000, [G.holdVol]: -12000, [G.decayVol]: -12000, [G.releaseVol]: -12000,
  [G.scaleTuning]: 100, [G.rootKey]: -1,
};
type Gens = Map<number, number>;
type Ranged = { gens: Gens; keyLo: number; keyHi: number; velLo: number; velHi: number };

/** Parses an .sf2 / .sf3 file (SF3 needs decodeOgg). Throws on anything that isn't a SoundFont. */
export async function parseSf2(buf: ArrayBuffer, decodeOgg?: OggDecoder): Promise<SfData> {
  const b = new Uint8Array(buf);
  const dv = new DataView(buf);
  if (str(b, 0, 4) !== 'RIFF' || str(b, 8, 4) !== 'sfbk') throw new Error('Not a SoundFont 2 file');
  const chunks = new Map<string, { o: number; n: number }>();
  const walk = (o: number, end: number) => {
    while (o + 8 <= end) {
      const id = str(b, o, 4);
      const n = dv.getUint32(o + 4, true);
      if (id === 'LIST') walk(o + 12, Math.min(end, o + 8 + n));
      else chunks.set(id, { o: o + 8, n });
      o += 8 + n + (n & 1);
    }
  };
  walk(12, b.length);
  const need = (id: string) => {
    const c = chunks.get(id);
    if (!c) throw new Error(`SoundFont is missing its ${id} chunk`);
    return c;
  };
  const smpl = need('smpl');
  if (b.length < smpl.o + smpl.n) throw new Error('SoundFont file is cut short');

  const recs = <T,>(id: string, size: number, read: (o: number) => T): T[] => {
    const c = need(id);
    const out: T[] = [];
    for (let o = c.o; o + size <= c.o + c.n; o += size) out.push(read(o));
    return out;
  };
  const phdr = recs('phdr', 38, (o) => ({ name: str(b, o, 20), program: dv.getUint16(o + 20, true), bank: dv.getUint16(o + 22, true), bag: dv.getUint16(o + 24, true) }));
  const pbag = recs('pbag', 4, (o) => dv.getUint16(o, true));
  const pgen = recs('pgen', 4, (o) => ({ op: dv.getUint16(o, true), v: dv.getInt16(o + 2, true), lo: b[o + 2], hi: b[o + 3] }));
  const inst = recs('inst', 22, (o) => ({ name: str(b, o, 20), bag: dv.getUint16(o + 20, true) }));
  const ibag = recs('ibag', 4, (o) => dv.getUint16(o, true));
  const igen = recs('igen', 4, (o) => ({ op: dv.getUint16(o, true), v: dv.getInt16(o + 2, true), lo: b[o + 2], hi: b[o + 3] }));
  const shdr = recs('shdr', 46, (o): SfSampleHdr => ({
    start: dv.getUint32(o + 20, true), end: dv.getUint32(o + 24, true), loopStart: dv.getUint32(o + 28, true), loopEnd: dv.getUint32(o + 32, true),
    rate: dv.getUint32(o + 36, true), root: b[o + 40], correction: dv.getInt8(o + 41), type: dv.getUint16(o + 44, true),
  }));

  // One sample data buffer: SF2 samples copied as they are; SF3 (Ogg Vorbis) samples decoded.
  // Their headers are rewritten to point into it (loop points of SF3 samples are relative).
  const raw = new Int16Array(buf.slice(smpl.o, smpl.o + (smpl.n & ~1)));
  const parts: Int16Array[] = [];
  let total = 0;
  const skip = (s: SfSampleHdr) => {
    s.start = s.end = 0; // unusable: zones using it are dropped
  };
  for (let i = 0; i < shdr.length - 1; i++) {
    const s = shdr[i];
    if (s.type & 0x8000) {
      skip(s); // ROM sample
      continue;
    }
    let data: Int16Array;
    let ls = s.loopStart - s.start;
    let le = s.loopEnd - s.start;
    if (s.type & 0x10) {
      if (!decodeOgg) throw new Error('SF3 SoundFonts are not supported here');
      if (s.end <= s.start || smpl.o + s.end > b.length) {
        skip(s);
        continue;
      }
      const d = await decodeOgg(b.slice(smpl.o + s.start, smpl.o + s.end));
      const k = s.rate ? d.rate / s.rate : 1;
      ls = Math.round(s.loopStart * k); // relative in SF3
      le = Math.round(s.loopEnd * k);
      s.rate = d.rate;
      data = new Int16Array(d.data.length);
      for (let j = 0; j < data.length; j++) data[j] = Math.max(-32768, Math.min(32767, Math.round(d.data[j] * 32767)));
    } else {
      if (s.end <= s.start || s.end > raw.length) {
        skip(s);
        continue;
      }
      data = raw.subarray(s.start, s.end);
    }
    s.start = total;
    s.end = total + data.length;
    s.loopStart = total + ls;
    s.loopEnd = total + le;
    parts.push(data);
    total += data.length + 46; // the spec's silence after each sample
  }
  const pcm = new Int16Array(total);
  let at = 0;
  for (const p of parts) {
    pcm.set(p, at);
    at += p.length + 46;
  }

  // Zones of a list (preset or instrument): the first zone without its terminal generator is global.
  const zonesOf = (bagFrom: number, bagTo: number, bags: number[], gens: { op: number; v: number; lo: number; hi: number }[], terminal: number) => {
    const out: Ranged[] = [];
    let global: Ranged | null = null;
    for (let z = bagFrom; z < bagTo; z++) {
      const r: Ranged = { gens: new Map(), keyLo: 0, keyHi: 127, velLo: 0, velHi: 127 };
      for (let g = bags[z]; g < (bags[z + 1] ?? gens.length); g++) {
        const { op, v, lo, hi } = gens[g];
        if (op === G.keyRange) [r.keyLo, r.keyHi] = [lo, hi];
        else if (op === G.velRange) [r.velLo, r.velHi] = [lo, hi];
        else r.gens.set(op, v);
      }
      if (!r.gens.has(terminal)) {
        if (z === bagFrom) global = r;
        continue;
      }
      out.push(r);
    }
    return { global, zones: out };
  };

  const presets: SfPresetData[] = [];
  for (let p = 0; p + 1 < phdr.length; p++) {
    const h = phdr[p];
    const pz = zonesOf(h.bag, phdr[p + 1].bag, pbag, pgen, G.instrument);
    const zones: SfZone[] = [];
    for (const pr of pz.zones) {
      const i = pr.gens.get(G.instrument)!;
      if (i + 1 >= inst.length) continue;
      const iz = zonesOf(inst[i].bag, inst[i + 1].bag, ibag, igen, G.sampleID);
      for (const ir of iz.zones) {
        const keyLo = Math.max(ir.keyLo, pr.keyLo, iz.global?.keyLo ?? 0, pz.global?.keyLo ?? 0);
        const keyHi = Math.min(ir.keyHi, pr.keyHi, iz.global?.keyHi ?? 127, pz.global?.keyHi ?? 127);
        const velLo = Math.max(ir.velLo, pr.velLo, iz.global?.velLo ?? 0, pz.global?.velLo ?? 0);
        const velHi = Math.min(ir.velHi, pr.velHi, iz.global?.velHi ?? 127, pz.global?.velHi ?? 127);
        if (keyLo > keyHi || velLo > velHi) continue;
        // Instrument value (zone, else its global zone, else default) + preset offset (zone, else global).
        const ig = (op: number) => ir.gens.get(op) ?? iz.global?.gens.get(op) ?? DEFAULTS[op] ?? 0;
        const pg = (op: number) => pr.gens.get(op) ?? pz.global?.gens.get(op) ?? 0;
        const gen = (op: number) => ig(op) + pg(op);
        const s = shdr[ir.gens.get(G.sampleID)!];
        if (!s || s.end <= s.start || s.type & 0x8000) continue;
        const tc = (op: number) => Math.pow(2, Math.max(-12000, Math.min(8000, gen(op))) / 1200);
        const rootGen = ig(G.rootKey);
        zones.push({
          keyLo, keyHi, velLo, velHi,
          sample: ir.gens.get(G.sampleID)!,
          start: s.start + ig(G.startOffs) + ig(G.startCoarse) * 32768,
          end: s.end + ig(G.endOffs) + ig(G.endCoarse) * 32768,
          loopStart: s.loopStart + ig(G.startLoopOffs) + ig(G.startLoopCoarse) * 32768,
          loopEnd: s.loopEnd + ig(G.endLoopOffs) + ig(G.endLoopCoarse) * 32768,
          loopMode: ig(G.sampleModes) & 3,
          root: rootGen >= 0 ? rootGen : s.root > 127 ? 60 : s.root,
          tune: gen(G.coarseTune) * 100 + gen(G.fineTune) + s.correction,
          scaleTuning: gen(G.scaleTuning),
          rate: s.rate || 44100,
          // EMU-style: 0.4 dB per centibel unit, as FluidSynth.
          gain: Math.pow(10, (-Math.max(0, gen(G.attenuation)) * 0.4) / 200),
          pan: Math.max(-1, Math.min(1, gen(G.pan) / 500)),
          delay: tc(G.delayVol) < 0.002 ? 0 : tc(G.delayVol),
          attack: tc(G.attackVol),
          hold: tc(G.holdVol) < 0.002 ? 0 : tc(G.holdVol),
          decay: tc(G.decayVol),
          sustain: Math.pow(10, -Math.max(0, Math.min(1440, gen(G.sustainVol))) / 200),
          release: Math.max(0.01, tc(G.releaseVol)),
          exclusive: ig(G.exclusive),
        });
      }
    }
    if (zones.length) presets.push({ bank: h.bank, program: h.program, name: h.name || `Preset ${h.program + 1}`, zones });
  }
  presets.sort((a, b2) => a.bank - b2.bank || a.program - b2.program);
  return { pcm, presets };
}

/** The zones a note plays. */
export const zonesFor = (p: SfPresetData | undefined, key: number, vel127: number) =>
  p ? p.zones.filter((z) => key >= z.keyLo && key <= z.keyHi && vel127 >= z.velLo && vel127 <= z.velHi) : [];
