import type { LfoWave } from '../format/types';
import { stream } from '../util/random';

// Shared buffers, made once per context: seeded noise for the noise
// oscillator, and a smooth random wander for 'random' LFOs.

const noiseBuffers = new WeakMap<BaseAudioContext, AudioBuffer>();

export function noiseBuffer(ctx: BaseAudioContext): AudioBuffer {
  let buffer = noiseBuffers.get(ctx);
  if (!buffer) {
    const rand = stream('noise');
    buffer = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = rand() * 2 - 1;
    noiseBuffers.set(ctx, buffer);
  }
  return buffer;
}

/** Samples per random point in a wander buffer; one point per LFO cycle */
const WANDER_STEP = 256;
const WANDER_POINTS = 64;

function wanderBuffer(ctx: BaseAudioContext, seed: number): AudioBuffer {
  const rand = stream(seed, 'wander');
  const points = Array.from({ length: WANDER_POINTS }, () => rand() * 2 - 1);
  const buffer = ctx.createBuffer(1, WANDER_POINTS * WANDER_STEP, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let p = 0; p < WANDER_POINTS; p++) {
    const a = points[p];
    const b = points[(p + 1) % WANDER_POINTS];
    for (let i = 0; i < WANDER_STEP; i++) {
      // Cosine interpolation: smooth, with no corners to click
      const x = (1 - Math.cos((Math.PI * i) / WANDER_STEP)) / 2;
      data[p * WANDER_STEP + i] = a + (b - a) * x;
    }
  }
  return buffer;
}

export interface LfoSource {
  /** -1 to 1 */
  output: AudioNode;
  /** Connect a rate in Hz (a control signal) to this */
  rate: AudioParam;
  /** Fixed scaling for `rate`, applied by the caller's control path */
  rateScale: number;
  source: AudioScheduledSourceNode;
}

/**
 * A low-frequency oscillator whose rate comes from a control signal. Its
 * own frequency param is left at 0, so the connected signal sets it.
 */
export function lfoSource(ctx: BaseAudioContext, wave: LfoWave, seed: number): LfoSource {
  if (wave === 'random') {
    const source = ctx.createBufferSource();
    source.buffer = wanderBuffer(ctx, seed);
    source.loop = true;
    source.playbackRate.value = 0;
    return { output: source, rate: source.playbackRate, rateScale: WANDER_STEP / ctx.sampleRate, source };
  }
  const osc = ctx.createOscillator();
  osc.type = wave === 'saw' ? 'sawtooth' : wave;
  osc.frequency.automationRate = 'k-rate';
  osc.frequency.value = 0;
  return { output: osc, rate: osc.frequency, rateScale: 1, source: osc };
}

/** A GainNode with a fixed gain */
export function gain(ctx: BaseAudioContext, value: number): GainNode {
  const g = ctx.createGain();
  g.gain.value = value;
  return g;
}

// Long-lived sources (controls, free LFOs) started while a song is being
// built are collected here, so the song can stop them when it's disposed.
// Building is synchronous, so one list at a time is enough.
let collecting: AudioScheduledSourceNode[] | null = null;

export function collectSources<T>(build: () => T): { result: T; sources: AudioScheduledSourceNode[] } {
  const sources: AudioScheduledSourceNode[] = [];
  const previous = collecting;
  collecting = sources;
  try {
    return { result: build(), sources };
  } finally {
    collecting = previous;
  }
}

/** Note a long-lived source, so it's stopped with the song */
export function keep<T extends AudioScheduledSourceNode>(source: T): T {
  collecting?.push(source);
  return source;
}

/** A long-lived ConstantSourceNode, already started */
export function constant(ctx: BaseAudioContext, value: number, start = 0): ConstantSourceNode {
  const c = ctx.createConstantSource();
  c.offset.value = value;
  c.start(start);
  return keep(c);
}
