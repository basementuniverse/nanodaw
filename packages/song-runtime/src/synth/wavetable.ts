import type { WavetablePatch } from '../format/types';
import { gain } from './sources';
import { unisonCopies } from './unison';
import { kRate, type Source } from './voice';

// A wavetable oscillator: up to eight frames, each a PeriodicWave made from
// harmonic levels, morphed by a position. Each voice plays every frame in
// phase, and weighs them by the position: frame k is heard fully at its own
// position and fades out towards its neighbours, so in between two frames
// you hear a blend of their waveforms.
//
//   position (control + LFOs + envelope) ─► one waveshaper per frame ─► weights
//   frame oscillators (in phase) ─► × weight ─► sum ─► level ─► filter or VCA
//
// The waveshapers turn the position signal into weights sample by sample,
// so automating or modulating the position sweeps notes already sounding.

export const MAX_FRAMES = 8;
export const MAX_HARMONICS = 64;

const waves = new WeakMap<BaseAudioContext, Map<string, PeriodicWave>>();

/** A frame as a PeriodicWave: harmonics as sines, at a peak of 1 (a silent frame stays silent) */
function frameWave(ctx: BaseAudioContext, frame: number[]): PeriodicWave {
  let cache = waves.get(ctx);
  if (!cache) waves.set(ctx, (cache = new Map()));
  const key = frame.join(',');
  let wave = cache.get(key);
  if (!wave) {
    const n = Math.min(MAX_HARMONICS, frame.length);
    const real = new Float32Array(Math.max(2, n + 1));
    const imag = new Float32Array(real.length);
    for (let h = 0; h < n; h++) imag[h + 1] = clamp01(frame[h]);
    const silent = imag.every(v => v === 0);
    wave = ctx.createPeriodicWave(real, imag, { disableNormalization: silent });
    cache.set(key, wave);
  }
  return wave;
}

const curves = new Map<string, Float32Array<ArrayBuffer>>();

/**
 * A waveshaper curve from position to frame k's weight, over inputs −1 to 1
 * (below 0 is the first frame). Its knots fall exactly on each frame's position.
 */
function weightCurve(count: number, k: number): Float32Array<ArrayBuffer> {
  const key = `${count}:${k}`;
  let curve = curves.get(key);
  if (!curve) {
    const steps = 64 * (count - 1);
    curve = new Float32Array(2 * steps + 1);
    for (let i = 0; i < curve.length; i++) {
      const position = Math.max(0, (i - steps) / steps);
      curve[i] = Math.max(0, 1 - Math.abs(position * (count - 1) - k));
    }
    curves.set(key, curve);
  }
  return curve;
}

/**
 * One cycle of the table at a position, as the runtime plays it: each frame
 * at a peak of 1, the two nearest blended. For drawing in an editor.
 */
export function wavetableCycle(frames: number[][], position: number, samples = 256): Float32Array {
  const out = new Float32Array(samples);
  const count = Math.min(MAX_FRAMES, frames.length);
  if (!count) return out;
  const at = clamp01(position) * (count - 1);
  for (let k = 0; k < count; k++) {
    const weight = Math.max(0, 1 - Math.abs(at - k));
    if (!weight) continue;
    const frame = frames[k].slice(0, MAX_HARMONICS);
    const cycle = new Float32Array(samples);
    let peak = 0;
    for (let i = 0; i < samples; i++) {
      let v = 0;
      for (let h = 0; h < frame.length; h++) v += clamp01(frame[h]) * Math.sin((2 * Math.PI * (h + 1) * i) / samples);
      cycle[i] = v;
      peak = Math.max(peak, Math.abs(v));
    }
    for (let i = 0; i < samples; i++) out[i] += peak ? (weight * cycle[i]) / peak : 0;
  }
  return out;
}

export const wavetable: Source<WavetablePatch> = {
  values(patch) {
    return [
      ['osc1.level', patch.osc1.level],
      ['osc1.detune', patch.osc1.detune ?? 0],
      ['table.position', patch.table.position],
    ];
  },

  build(b, patch) {
    const { ctx, voice, time, rand } = b;
    const frames = patch.table.frames.slice(0, MAX_FRAMES);
    if (!frames.length) return;
    const osc = patch.osc1;
    const level = ctx.createGain();
    kRate(level.gain);
    level.gain.value = 0;
    voice.link(b.ctl('osc1.level'), level.gain);
    b.modulate('osc1.level', level.gain);
    level.connect(b.dest);

    // The position, per voice: the control, LFOs and the envelope, summed in a source's offset
    let weights: AudioNode[] | null = null;
    if (frames.length > 1) {
      const position = ctx.createConstantSource();
      position.offset.value = 0;
      voice.link(b.ctl('table.position'), position.offset);
      b.modulate('position', position.offset);
      const env = patch.table.env;
      if (env) voice.envelope(position.offset, time, env, env.amount);
      position.start(time);
      voice.sources.push(position);
      weights = frames.map((_, k) => {
        const shaper = ctx.createWaveShaper();
        shaper.curve = weightCurve(frames.length, k);
        position.connect(shaper);
        return shaper;
      });
    }

    const ratio = Math.pow(2, (osc.octave ?? 0) + (osc.semi ?? 0) / 12);
    const copies = unisonCopies(osc.unison, rand);
    const pan = copies.length > 1 && osc.unison!.spread > 0;
    for (const copy of copies) {
      let sum: AudioNode = level;
      if (copies.length > 1) {
        const g = gain(ctx, copy.gain);
        if (pan) {
          const panner = ctx.createStereoPanner();
          panner.pan.value = copy.pan;
          g.connect(panner).connect(level);
        } else g.connect(level);
        sum = g;
      }
      // Each copy has its own random phase; its frames share it, so they blend cleanly
      const start = Math.max(0, time - rand() / (b.freq * ratio));
      frames.forEach((frame, k) => {
        const o = ctx.createOscillator();
        o.setPeriodicWave(frameWave(ctx, frame));
        b.pitch(o, ratio, 'osc1.detune', copy.cents);
        o.start(start);
        voice.sources.push(o);
        if (!weights) return void o.connect(sum);
        const weight = ctx.createGain();
        weight.gain.value = 0;
        weights[k].connect(weight.gain);
        o.connect(weight).connect(sum);
      });
    }
  },
};

function clamp01(v: number): number {
  return Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0;
}
