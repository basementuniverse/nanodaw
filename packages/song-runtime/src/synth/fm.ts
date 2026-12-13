import type { FmOp, FmPatch, OpName } from '../format/types';
import { gain } from './sources';
import { kRate, type Source } from './voice';

// FM: four operators, each an oscillator with its own envelope, wired by
// one of eight algorithms. A modulator's output drives the frequency of
// the operators it feeds; carriers go on to the filter (if any) and amp.
//
//   op ─► envelope ─► level ─┬─► (carrier) the filter or VCA
//                            └─► (modulator) × its frequency ─► another op's frequency
//
// An operator's frequency is its ratio control × the note's frequency, so
// ratio edits and automation reach notes that are already sounding. A
// modulator's level is its index: the deviation is index × its frequency.
// All operators start together, so the phases between them (and so the
// tone) are the same on every note.

export const OPS: OpName[] = ['op1', 'op2', 'op3', 'op4'];

export interface FmAlgorithm {
  /** [from, to] operator numbers: `from` modulates `to` */
  mods: [from: number, to: number][];
  /** The operators that are heard */
  carriers: number[];
}

/** Algorithms 1 to 8, from one deep stack to four plain sines */
export const FM_ALGORITHMS: FmAlgorithm[] = [
  // 1: 4 → 3 → 2 → 1, one carrier: rich and bright (brass, bass)
  { mods: [[4, 3], [3, 2], [2, 1]], carriers: [1] },
  // 2: 3 and 4 → 2 → 1
  { mods: [[3, 2], [4, 2], [2, 1]], carriers: [1] },
  // 3: 4 → 3 → 1, and 2 → 1
  { mods: [[4, 3], [3, 1], [2, 1]], carriers: [1] },
  // 4: 4 → 3 → 2, and 1 on its own
  { mods: [[4, 3], [3, 2]], carriers: [1, 2] },
  // 5: two pairs, 2 → 1 and 4 → 3: electric pianos, bells with a body
  { mods: [[2, 1], [4, 3]], carriers: [1, 3] },
  // 6: 4 → 1, 2 and 3
  { mods: [[4, 1], [4, 2], [4, 3]], carriers: [1, 2, 3] },
  // 7: 4 → 3, and 1 and 2 on their own
  { mods: [[4, 3]], carriers: [1, 2, 3] },
  // 8: four carriers, an additive organ
  { mods: [], carriers: [1, 2, 3, 4] },
];

export function fmAlgorithm(n: number): FmAlgorithm {
  return FM_ALGORITHMS[Math.min(FM_ALGORITHMS.length, Math.max(1, Math.round(n))) - 1];
}

/** An operator's envelope peak for a note: velocity and key scaling */
export function opPeak(op: FmOp, key: number, velocity: number): number {
  const sensitivity = op.velocity ?? 0;
  const keyed = Math.pow(2, ((op.keyScale ?? 0) * (key - 60)) / 12);
  return (1 - sensitivity + sensitivity * velocity) * Math.min(8, keyed);
}

export const fm: Source<FmPatch> = {
  values(patch) {
    const values: [string, number][] = [];
    for (const name of OPS) {
      const op = patch[name];
      if (op) values.push([`${name}.level`, op.level], [`${name}.ratio`, op.ratio], [`${name}.detune`, op.detune ?? 0]);
    }
    return values;
  },

  build(b, patch) {
    const { ctx, voice, time } = b;
    const algorithm = fmAlgorithm(patch.algorithm);
    const ops = new Map<number, { osc: OscillatorNode; hz: GainNode; out: GainNode }>();

    OPS.forEach((name, i) => {
      const op = patch[name];
      if (!op) return;
      const osc = ctx.createOscillator();
      osc.type = op.wave === 'saw' ? 'sawtooth' : (op.wave ?? 'sine');
      // Frequency = ratio × the note's frequency (the scale follows glide)
      const hz = gain(ctx, b.freq);
      kRate(hz.gain);
      voice.link(b.ctl(`${name}.ratio`), hz);
      voice.scaled.push({ param: hz.gain, value: f => f });
      osc.frequency.value = 0;
      hz.connect(osc.frequency);
      b.pitch(osc, null, `${name}.detune`);
      osc.start(time);
      voice.sources.push(osc);

      const env = ctx.createGain();
      env.gain.value = 0;
      voice.envelope(env.gain, time, op.env, opPeak(op, b.key, b.velocity));
      const level = ctx.createGain();
      kRate(level.gain);
      level.gain.value = 0;
      voice.link(b.ctl(`${name}.level`), level.gain);
      b.modulate(`${name}.level`, level.gain);
      osc.connect(env).connect(level);
      ops.set(i + 1, { osc, hz, out: level });
    });

    for (const [from, to] of algorithm.mods) {
      const a = ops.get(from);
      const z = ops.get(to);
      if (!a || !z) continue;
      // Deviation in Hz: the index (the modulator's level) × the modulator's frequency
      const depth = ctx.createGain();
      depth.gain.value = 0;
      a.hz.connect(depth.gain);
      a.out.connect(depth).connect(z.osc.frequency);
    }
    for (const n of algorithm.carriers) ops.get(n)?.out.connect(b.dest);
  },
};
