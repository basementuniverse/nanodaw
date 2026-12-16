import type { EqFx } from '../format/types';
import type { ParamRegistry } from '../engine/params';
import { filter, type FxUnit } from './common';

// A low cut, a low shelf, a bell, a high shelf and a high cut, in series.
// The cuts are Butterworth (flat, with no bump at the cutoff), and are only
// built when they're on.
//
//   in ─► [low cut] ─► low shelf ─► bell ─► high shelf ─► [high cut] ─► out

/** Linear Q as Web Audio's lowpass and highpass take it: in dB */
const qDb = (q: number) => 20 * Math.log10(q);

/** Butterworth stages: one for 12 dB per octave, two for 24 */
const BUTTERWORTH: Record<12 | 24, number[]> = {
  12: [Math.SQRT1_2],
  24: [0.5412, 1.3066],
};

export interface EqFilters {
  lowCut: BiquadFilterNode[];
  low: BiquadFilterNode;
  mid: BiquadFilterNode;
  high: BiquadFilterNode;
  highCut: BiquadFilterNode[];
  /** All of them, in order, unconnected */
  chain: BiquadFilterNode[];
}

/**
 * The EQ's filters, set to the song's values. Also what an editor uses to
 * draw its response (`getFrequencyResponse` on each, multiplied).
 */
export function eqFilters(ctx: BaseAudioContext, def: EqFx): EqFilters {
  const stages = BUTTERWORTH[def.slope ?? 12] ?? BUTTERWORTH[12];
  const cut = (type: BiquadFilterType, frequency: number | undefined) =>
    frequency === undefined ? [] : stages.map(q => filter(ctx, type, frequency, qDb(q)));
  const lowCut = cut('highpass', def.lowCut);
  const low = filter(ctx, 'lowshelf', def.lowFreq ?? 200);
  low.gain.value = def.low ?? 0;
  const mid = filter(ctx, 'peaking', def.midFreq ?? 1000, def.midQ ?? 0.8);
  mid.gain.value = def.mid ?? 0;
  const high = filter(ctx, 'highshelf', def.highFreq ?? 5000);
  high.gain.value = def.high ?? 0;
  const highCut = cut('lowpass', def.highCut);
  return { lowCut, low, mid, high, highCut, chain: [...lowCut, low, mid, high, ...highCut] };
}

export function createEq(ctx: BaseAudioContext, id: string, def: EqFx, params: ParamRegistry): FxUnit {
  const { lowCut, low, mid, high, highCut, chain } = eqFilters(ctx, def);
  if (lowCut.length) params.add(`${id}.lowCut`, lowCut.map(f => f.frequency), def.lowCut!);
  params.add(`${id}.low`, low.gain, def.low ?? 0);
  params.add(`${id}.lowFreq`, low.frequency, def.lowFreq ?? 200);
  params.add(`${id}.mid`, mid.gain, def.mid ?? 0);
  params.add(`${id}.midFreq`, mid.frequency, def.midFreq ?? 1000);
  params.add(`${id}.midQ`, mid.Q, def.midQ ?? 0.8);
  params.add(`${id}.high`, high.gain, def.high ?? 0);
  params.add(`${id}.highFreq`, high.frequency, def.highFreq ?? 5000);
  if (highCut.length) params.add(`${id}.highCut`, highCut.map(f => f.frequency), def.highCut!);
  for (let i = 1; i < chain.length; i++) chain[i - 1].connect(chain[i]);
  return { input: chain[0], output: chain.at(-1)! };
}
