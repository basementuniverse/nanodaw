import type { DelayFx } from '../format/types';
import type { ParamRegistry } from '../engine/params';
import { constant, gain, keep } from '../synth/sources';
import { filter, monoSum, wetDry, type FxUnit } from './common';

// A tempo-synced delay. Ping-pong:
//
//   in ─► mono ─► (+) ─► delay L ─► tone ─► low cut ─┬─────────────► left
//                  ▲                                 └─► delay R ─┬─► right
//                  └──────────────── feedback ◄───────────────────┘
//
// Otherwise a stereo delay with the same filters in its feedback path. Wow
// is a slow sine on the delay time, like a tape machine.

export function createDelay(ctx: BaseAudioContext, id: string, def: DelayFx, params: ParamRegistry, start: number): FxUnit {
  const input = ctx.createGain();
  const sum = ctx.createGain();
  const left = ctx.createDelay(5);
  const tone = filter(ctx, 'lowpass', def.tone ?? 20000);
  const lowCut = filter(ctx, 'highpass', def.lowCut ?? 20);
  const feedback = ctx.createGain();
  params.add(`${id}.feedback`, feedback.gain, def.feedback);
  params.add(`${id}.tone`, tone.frequency, def.tone ?? 20000);
  params.add(`${id}.lowCut`, lowCut.frequency, def.lowCut ?? 20);

  sum.connect(left).connect(tone).connect(lowCut);
  const lines = [left];
  let wet: AudioNode;
  if (def.pingPong) {
    input.connect(monoSum(ctx)).connect(sum);
    const right = ctx.createDelay(5);
    lines.push(right);
    lowCut.connect(right);
    right.connect(feedback).connect(sum);
    const merger = ctx.createChannelMerger(2);
    lowCut.connect(merger, 0, 0);
    right.connect(merger, 0, 1);
    wet = merger;
  } else {
    input.connect(sum);
    lowCut.connect(feedback).connect(sum);
    wet = lowCut;
  }
  params.addDuration(`${id}.time`, lines.map(l => l.delayTime), def.time);

  if (def.wow && def.wow.depth > 0) {
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 0;
    const rate = constant(ctx, 0);
    params.addRate(`${id}.wow.rate`, rate.offset, def.wow.rate);
    rate.connect(lfo.frequency);
    const depth = gain(ctx, 0);
    const depthControl = constant(ctx, 0);
    params.add(`${id}.wow.depth`, depthControl.offset, def.wow.depth);
    depthControl.connect(gain(ctx, 0.001)).connect(depth.gain);
    lfo.connect(depth);
    for (const line of lines) depth.connect(line.delayTime);
    keep(lfo).start(start);
  }

  return { input, output: wetDry(ctx, params, `${id}.mix`, def.mix ?? 1, input, wet) };
}
