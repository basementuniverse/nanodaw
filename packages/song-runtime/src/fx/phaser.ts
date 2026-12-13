import type { PhaserFx } from '../format/types';
import type { ParamRegistry } from '../engine/params';
import { constant, gain, keep } from '../synth/sources';
import { wetDry, type FxUnit } from './common';

// A phaser: all-pass stages whose frequency an LFO sweeps, mixed with the
// dry signal so their phase shifts become moving notches. Feedback deepens
// them. (A loop in Web Audio needs a delay; its smallest is one block.)
//
//   in ─► (+) ─► all-pass × stages ─┬─► mix
//          ▲                        │
//          └── delay ◄── feedback ◄─┘

export function createPhaser(ctx: BaseAudioContext, id: string, def: PhaserFx, params: ParamRegistry, start: number): FxUnit {
  const input = ctx.createGain();
  const sum = ctx.createGain();
  input.connect(sum);
  const count = Math.max(2, Math.min(8, Math.round((def.stages ?? 4) / 2) * 2));
  const stages = Array.from({ length: count }, () => {
    const f = ctx.createBiquadFilter();
    f.type = 'allpass';
    f.Q.value = 0.5;
    return f;
  });
  params.add(`${id}.frequency`, stages.map(s => s.frequency), def.frequency ?? 800);
  let last: AudioNode = sum;
  for (const s of stages) last = last.connect(s);

  const feedback = ctx.createGain();
  params.add(`${id}.feedback`, feedback.gain, def.feedback ?? 0.3);
  const loop = ctx.createDelay(0.1);
  loop.delayTime.value = 0;
  last.connect(feedback).connect(loop).connect(sum);

  const lfo = ctx.createOscillator();
  lfo.frequency.value = 0;
  const rate = constant(ctx, 0);
  params.addRate(`${id}.rate`, rate.offset, def.rate);
  rate.connect(lfo.frequency);
  // Depth 1 sweeps two octaves either side of the centre
  const depth = constant(ctx, 0);
  params.add(`${id}.depth`, depth.offset, def.depth);
  const amount = gain(ctx, 0);
  depth.connect(gain(ctx, 2400)).connect(amount.gain);
  lfo.connect(amount);
  for (const s of stages) amount.connect(s.detune);
  keep(lfo).start(start);

  return { input, output: wetDry(ctx, params, `${id}.mix`, def.mix ?? 0.5, input, last) };
}
