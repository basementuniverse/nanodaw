import type { FilterFx } from '../format/types';
import type { ParamRegistry } from '../engine/params';
import { constant, gain, keep } from '../synth/sources';
import { filter, wetDry, type FxUnit } from './common';

// A filter as an effect, with an optional LFO sweeping its cutoff: the slow
// analog sweep over a pad or an arpeggio. 24 dB is two filters in series.
//
//   in ─► filter ─(► filter)─► mix
//            ▲
//   LFO ─► depth (octaves × 1200 cents) ─► detune

export function createFilter(ctx: BaseAudioContext, id: string, def: FilterFx, params: ParamRegistry, start: number): FxUnit {
  const input = ctx.createGain();
  const stages = def.slope === 24 ? 2 : 1;
  const resonance = def.resonance ?? 0.7071;
  const filters = Array.from({ length: stages }, () => filter(ctx, def.mode, def.cutoff, resonance));
  params.add(`${id}.cutoff`, filters.map(f => f.frequency), def.cutoff);
  params.add(`${id}.resonance`, filters.map(f => f.Q), resonance);
  let last: AudioNode = input;
  for (const f of filters) last = last.connect(f);

  if (def.lfo) {
    const lfo = ctx.createOscillator();
    lfo.type = def.lfo.wave ?? 'sine';
    lfo.frequency.value = 0;
    const rate = constant(ctx, 0);
    params.addRate(`${id}.lfo.rate`, rate.offset, def.lfo.rate);
    rate.connect(lfo.frequency);
    const depth = constant(ctx, 0);
    params.add(`${id}.lfo.depth`, depth.offset, def.lfo.depth);
    const amount = gain(ctx, 0);
    depth.connect(gain(ctx, 1200)).connect(amount.gain);
    lfo.connect(amount);
    for (const f of filters) amount.connect(f.detune);
    keep(lfo).start(start);
  }

  return { input, output: wetDry(ctx, params, `${id}.mix`, def.mix ?? 1, input, last) };
}
