import type { EqFx } from '../format/types';
import type { ParamRegistry } from '../engine/params';
import { filter, type FxUnit } from './common';

// Three bands: a low shelf, a bell and a high shelf, in series.

export function createEq(ctx: BaseAudioContext, id: string, def: EqFx, params: ParamRegistry): FxUnit {
  const low = filter(ctx, 'lowshelf', def.lowFreq ?? 200);
  const mid = filter(ctx, 'peaking', def.midFreq ?? 1000, def.midQ ?? 0.8);
  const high = filter(ctx, 'highshelf', def.highFreq ?? 5000);
  params.add(`${id}.low`, low.gain, def.low ?? 0);
  params.add(`${id}.lowFreq`, low.frequency, def.lowFreq ?? 200);
  params.add(`${id}.mid`, mid.gain, def.mid ?? 0);
  params.add(`${id}.midFreq`, mid.frequency, def.midFreq ?? 1000);
  params.add(`${id}.midQ`, mid.Q, def.midQ ?? 0.8);
  params.add(`${id}.high`, high.gain, def.high ?? 0);
  params.add(`${id}.highFreq`, high.frequency, def.highFreq ?? 5000);
  low.connect(mid).connect(high);
  return { input: low, output: high };
}
