import type { ChorusFx } from '../format/types';
import type { ParamRegistry } from '../engine/params';
import { constant, gain, keep } from '../synth/sources';
import { monoSum, wetDry, type FxUnit } from './common';

// An ensemble chorus: several short delay lines, each swept by its own LFO
// at a slightly different rate and phase, spread across the stereo field.
// It's what makes string machines and analog pads sound wide and alive.
//
//   in ─► mono ─┬─► delay 1 (LFO 1) ─► pan L ─┐
//               ├─► delay 2 (LFO 2) ─► pan C ─┼─► mix
//               └─► delay 3 (LFO 3) ─► pan R ─┘

const RATE_SPREAD = [1, 1.23, 0.81, 1.47, 0.67, 1.11];

export function createChorus(ctx: BaseAudioContext, id: string, def: ChorusFx, params: ParamRegistry, start: number): FxUnit {
  const input = ctx.createGain();
  const mono = monoSum(ctx);
  input.connect(mono);
  const wet = ctx.createGain();
  const voices = Math.max(1, Math.round(def.voices ?? 3));
  wet.gain.value = 1 / Math.sqrt(voices);

  const rate = constant(ctx, 0);
  params.addRate(`${id}.rate`, rate.offset, def.rate);
  // Depth and base delay are in milliseconds
  const depth = constant(ctx, 0);
  params.add(`${id}.depth`, depth.offset, def.depth);
  const base = constant(ctx, 0);
  params.add(`${id}.delay`, base.offset, def.delay ?? 12);
  const depthSeconds = gain(ctx, 0.001);
  depth.connect(depthSeconds);
  const baseSeconds = gain(ctx, 0.001);
  base.connect(baseSeconds);

  for (let v = 0; v < voices; v++) {
    const line = ctx.createDelay(0.1);
    line.delayTime.value = 0;
    baseSeconds.connect(line.delayTime);

    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0;
    const spread = RATE_SPREAD[v % RATE_SPREAD.length];
    rate.connect(gain(ctx, spread)).connect(lfo.frequency);
    const amount = gain(ctx, 0);
    depthSeconds.connect(amount.gain);
    lfo.connect(amount).connect(line.delayTime);
    // Spread the phases evenly through a cycle
    const hz = Math.max(0.01, params.get(`${id}.rate`)!.value * spread);
    keep(lfo).start(Math.max(0, start - v / voices / hz));

    const pan = ctx.createStereoPanner();
    pan.pan.value = voices > 1 ? (2 * v) / (voices - 1) - 1 : 0;
    mono.connect(line).connect(pan).connect(wet);
  }

  return { input, output: wetDry(ctx, params, `${id}.mix`, def.mix ?? 0.5, input, wet) };
}
