import { holdAt } from '../util/math';
import type { Env, LfoTarget } from '../format/types';

// What a voice is made of, shared by every patch type, and what a sound
// source (oscillators, FM operators, a wavetable) gets to build one with.

export type Dest = AudioNode | AudioParam;

/** An envelope on a param: from `base`, up to `base + peak`, down to `base + peak × sustain` */
export interface Enveloped {
  param: AudioParam;
  env: Env;
  peak: number;
  base: number;
}

export class Voice {
  public sources: AudioScheduledSourceNode[] = [];
  public links: [AudioNode, Dest][] = [];
  /** Oscillators whose frequency follows the note: `ratio` × the note's frequency */
  public oscs: { osc: OscillatorNode; ratio: number }[] = [];
  /** Params set from the note's frequency (pulse widths, FM depths), updated on legato */
  public scaled: { param: AudioParam; value: (hz: number) => number }[] = [];
  /** Every envelope, released together and retriggered to sustain on legato */
  public envs: Enveloped[] = [];
  public vca!: GainNode;
  public out!: AudioNode;
  public stopTime = Infinity;
  public ended = false;

  public constructor(
    public start: number,
    public end: number,
    public key: number,
    public peak: number,
  ) {}

  public link(from: AudioNode, to: Dest) {
    from.connect(to as AudioParam);
    this.links.push([from, to]);
  }

  /** Start an envelope at `time`, and remember it for release */
  public envelope(param: AudioParam, time: number, env: Env, peak: number, base = 0) {
    attack(param, time, peak, env, base);
    this.envs.push({ param, env, peak, base });
  }

  /** The longest release of any envelope: how long the voice sounds after its note ends */
  public get tail(): number {
    return this.envs.reduce((most, e) => Math.max(most, e.env.release), 0);
  }

  public stopAt(time: number) {
    this.stopTime = time;
    for (const s of this.sources) s.stop(time);
  }

  public cleanUp() {
    if (this.ended) return;
    this.ended = true;
    for (const [from, to] of this.links) {
      try {
        from.disconnect(to as AudioParam);
      } catch {
        // Already gone
      }
    }
    this.out.disconnect();
  }
}

/** What a sound source needs to build its part of a voice */
export interface Build {
  ctx: BaseAudioContext;
  voice: Voice;
  /** When the note starts */
  time: number;
  key: number;
  /** The note's frequency, Hz */
  freq: number;
  /** Velocity, 0 to 1 */
  velocity: number;
  /** Seeded per note */
  rand: () => number;
  /** Where the source's sound goes: the filter, or the VCA */
  dest: AudioNode;
  /** One of the instrument's controls, by name ("osc1.level") */
  ctl(name: string): ConstantSourceNode;
  /** Connect every LFO driving a target (free and per note) to a param */
  modulate(target: LfoTarget, param: AudioParam): void;
  /**
   * Set up an oscillator's pitch: `ratio` × the note's frequency, plus a
   * detune control, pitch LFOs, drift and fixed `cents`. Remembered for glide.
   * A null ratio leaves the frequency to the caller.
   */
  pitch(osc: OscillatorNode, ratio: number | null, detune: string | null, cents?: number): void;
}

/** A sound source: what one patch type puts in front of the filter */
export interface Source<P> {
  /** Its continuous values, by control name, which automation can drive */
  values(patch: P): [name: string, value: number][];
  build(b: Build, patch: P): void;
}

/**
 * Modulated filter and pitch params run once per 128-sample block instead
 * of every sample: an a-rate biquad recomputes its coefficients for every
 * sample, which made voices several times more expensive. Envelopes and
 * LFOs at 2.7 ms resolution sound the same; the VCA stays a-rate so it
 * can't click.
 */
export function kRate(...params: AudioParam[]) {
  for (const p of params) p.automationRate = 'k-rate';
}

/** Attack to `peak`, then decay towards sustain */
export function attack(param: AudioParam, time: number, peak: number, env: Env, base = 0) {
  const a = Math.max(0.002, env.attack);
  param.setValueAtTime(base, time);
  param.linearRampToValueAtTime(base + peak, time + a);
  param.setTargetAtTime(base + peak * env.sustain, time + a, Math.max(0.003, env.decay / 3));
}

/** From wherever the envelope is, fall to its base */
export function release(param: AudioParam, time: number, seconds: number, base = 0) {
  holdAt(param, time);
  param.setTargetAtTime(base, time, Math.max(0.002, seconds / 4));
}

/** A fresh unison spread: copies' detune in cents and pan, from −spread to +spread */
export function unisonCopies(unison: { voices: number; detune: number; spread: number } | undefined): { cents: number; pan: number }[] {
  const count = unison && unison.voices > 1 ? Math.round(unison.voices) : 1;
  if (count === 1) return [{ cents: 0, pan: 0 }];
  return Array.from({ length: count }, (_, u) => ({
    cents: unison!.detune * (u / (count - 1) - 0.5),
    pan: unison!.spread * ((2 * u) / (count - 1) - 1),
  }));
}
