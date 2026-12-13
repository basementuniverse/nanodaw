import type { CompressorFx } from '../format/types';
import type { ParamRegistry } from '../engine/params';
import type { FxUnit } from './common';

// The built-in compressor, then make-up gain. (Chrome adds some make-up
// gain of its own as the compressor works harder.)

export function createCompressor(ctx: BaseAudioContext, id: string, def: CompressorFx, params: ParamRegistry): FxUnit {
  const c = ctx.createDynamicsCompressor();
  params.add(`${id}.threshold`, c.threshold, def.threshold);
  params.add(`${id}.ratio`, c.ratio, def.ratio);
  params.add(`${id}.attack`, c.attack, def.attack ?? 0.01);
  params.add(`${id}.release`, c.release, def.release ?? 0.25);
  params.add(`${id}.knee`, c.knee, def.knee ?? 6);
  const makeUp = ctx.createGain();
  params.add(`${id}.gain`, makeUp.gain, def.gain ?? 1);
  c.connect(makeUp);
  return { input: c, output: makeUp };
}
