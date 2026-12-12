import type { ReverbFx } from '../format/types';
import type { ParamRegistry } from '../engine/params';
import { stream } from '../util/random';
import { filter, wetDry, type FxUnit } from './common';

// A convolution reverb with a generated, seeded impulse response, so no
// sample files are needed and it sounds the same every time:
//
//   in ─► low cut ─► pre-delay ─► convolver ─► mix
//
// The impulse is sparse early reflections followed by a dense noise tail
// that falls 60 dB over `decay`, through a low-pass that closes as the tail
// goes on (`damping`), as air and walls absorb the highs first.

export interface ImpulseOptions {
  decay: number;
  size: number;
  damping: number;
}

export function generateImpulse(sampleRate: number, options: ImpulseOptions, seed: number | string): Float32Array[] {
  const { decay, size, damping } = options;
  const length = Math.floor(sampleRate * Math.min(12, decay * 1.1 + 0.1));
  const width = 0.5 + size * 0.5;
  const rands = [stream(seed, 'left'), stream(seed, 'right')];
  const channels = [new Float32Array(length), new Float32Array(length)];
  const onset = Math.floor(sampleRate * (0.01 + size * 0.05));

  // The diffuse tail
  const noise = [0, 0];
  const smooth = [0, 0];
  for (let i = 0; i < length; i++) {
    const t = i / sampleRate;
    const a = rands[0]() * 2 - 1;
    const b = rands[1]() * 2 - 1;
    noise[0] = a;
    noise[1] = width * b + (1 - width) * a;
    // One-pole low-pass, darker as the tail goes on
    const k = 0.08 + 0.92 * Math.exp((-damping * 6 * t) / decay);
    const envelope = Math.pow(10, (-3 * t) / decay) * (i < onset ? i / onset : 1);
    for (let c = 0; c < 2; c++) {
      smooth[c] += k * (noise[c] - smooth[c]);
      channels[c][i] = smooth[c] * envelope;
    }
  }

  // Early reflections: a few clear taps, more and later in a bigger room
  const taps = 6 + Math.round(size * 14);
  const spread = sampleRate * (0.015 + size * 0.07);
  for (let c = 0; c < 2; c++) {
    const rand = rands[c];
    for (let n = 0; n < taps; n++) {
      const at = Math.floor(sampleRate * 0.003 + rand() * spread);
      if (at < length) channels[c][at] += (rand() < 0.5 ? -1 : 1) * (0.5 + rand() * 0.5) * Math.pow(0.85, n) * 2;
    }
  }

  // Normalise each channel to unit energy, so the wet level doesn't depend on the decay
  for (const data of channels) {
    let energy = 0;
    for (let i = 0; i < length; i++) energy += data[i] * data[i];
    const scale = 1 / Math.sqrt(energy || 1);
    for (let i = 0; i < length; i++) data[i] *= scale;
  }
  return channels;
}

export function createReverb(
  ctx: BaseAudioContext,
  id: string,
  def: ReverbFx,
  params: ParamRegistry,
  seed: number,
): FxUnit {
  const input = ctx.createGain();
  const lowCut = filter(ctx, 'highpass', def.lowCut ?? 20);
  params.add(`${id}.lowCut`, lowCut.frequency, def.lowCut ?? 20);
  const preDelay = ctx.createDelay(1);
  params.addDuration(`${id}.preDelay`, preDelay.delayTime, def.preDelay ?? 0);

  const convolver = ctx.createConvolver();
  convolver.normalize = false;
  const data = generateImpulse(ctx.sampleRate, { decay: def.decay, size: def.size ?? 0.5, damping: def.damping ?? 0.5 }, `${seed}:${id}`);
  const buffer = ctx.createBuffer(2, data[0].length, ctx.sampleRate);
  buffer.copyToChannel(data[0] as Float32Array<ArrayBuffer>, 0);
  buffer.copyToChannel(data[1] as Float32Array<ArrayBuffer>, 1);
  convolver.buffer = buffer;

  input.connect(lowCut).connect(preDelay).connect(convolver);
  return { input, output: wetDry(ctx, params, `${id}.mix`, def.mix ?? 1, input, convolver) };
}
