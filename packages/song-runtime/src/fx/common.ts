import type { ParamRegistry } from '../engine/params';
import { constant, gain } from '../synth/sources';

export interface FxUnit {
  input: AudioNode;
  output: AudioNode;
}

/**
 * A dry/wet mix with one automatable control: `path` (0 dry, 1 wet).
 * Returns the mixed output.
 */
export function wetDry(
  ctx: BaseAudioContext,
  params: ParamRegistry,
  path: string,
  mix: number,
  dry: AudioNode,
  wet: AudioNode,
): AudioNode {
  const out = ctx.createGain();
  const control = constant(ctx, 0);
  params.add(path, control.offset, mix);
  const wetGain = gain(ctx, 0);
  control.connect(wetGain.gain);
  const dryGain = gain(ctx, 1);
  control.connect(gain(ctx, -1)).connect(dryGain.gain);
  wet.connect(wetGain).connect(out);
  dry.connect(dryGain).connect(out);
  return out;
}

/** Sum a stereo signal to mono */
export function monoSum(ctx: BaseAudioContext): GainNode {
  const g = ctx.createGain();
  g.channelCount = 1;
  g.channelCountMode = 'explicit';
  g.channelInterpretation = 'speakers';
  return g;
}

export function filter(ctx: BaseAudioContext, type: BiquadFilterType, frequency: number, q = 0.7071): BiquadFilterNode {
  const f = ctx.createBiquadFilter();
  f.type = type;
  f.frequency.value = frequency;
  f.Q.value = q;
  return f;
}
