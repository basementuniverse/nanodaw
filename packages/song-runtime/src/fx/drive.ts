import type { DriveFx } from '../format/types';
import type { ParamRegistry } from '../engine/params';
import { gain } from '../synth/sources';
import { filter, wetDry, type FxUnit } from './common';

// Soft saturation: a gain into a tanh curve, then a low-pass to tame the
// new highs. Drive also makes it louder, as on hardware; trim with level.
//
//   in ─► drive ─► ÷ RANGE ─► tanh(x × RANGE) ─► tone ─► level ─► mix

/** The curve covers inputs from −RANGE to RANGE (after drive); tanh is flat beyond */
const RANGE = 8;

const curves = new WeakMap<BaseAudioContext, Float32Array<ArrayBuffer>>();

function curve(ctx: BaseAudioContext): Float32Array<ArrayBuffer> {
  let c = curves.get(ctx);
  if (!c) {
    c = new Float32Array(8193);
    for (let i = 0; i < c.length; i++) c[i] = Math.tanh(((i / (c.length - 1)) * 2 - 1) * RANGE);
    curves.set(ctx, c);
  }
  return c;
}

export function createDrive(ctx: BaseAudioContext, id: string, def: DriveFx, params: ParamRegistry): FxUnit {
  const input = ctx.createGain();
  const drive = ctx.createGain();
  params.add(`${id}.drive`, drive.gain, def.drive);
  const shaper = ctx.createWaveShaper();
  shaper.curve = curve(ctx);
  shaper.oversample = '2x';
  const tone = filter(ctx, 'lowpass', def.tone ?? 12000);
  params.add(`${id}.tone`, tone.frequency, def.tone ?? 12000);
  const level = ctx.createGain();
  params.add(`${id}.level`, level.gain, def.level ?? 1);
  input.connect(drive).connect(gain(ctx, 1 / RANGE)).connect(shaper).connect(tone).connect(level);
  return { input, output: wetDry(ctx, params, `${id}.mix`, def.mix ?? 1, input, level) };
}
