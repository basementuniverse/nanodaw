import type { Env, Lfo, LfoName, LfoTarget, Osc, OscName, Rate, SubtractivePatch } from '../format/types';
import type { ParamRegistry } from '../engine/params';
import { midiToHz } from '../util/math';
import { hash, stream } from '../util/random';
import { constant, gain, keep, lfoSource, noiseBuffer } from './sources';

// A subtractive synth, one instance per track:
//
//   osc1..3 (unison, pulse, noise) ─► level ─► filter (12/24 dB) ─► VCA ─► [tremolo] ─┐
//                                                                                    ▼
//                                     track input ◄─ [pan LFO] ◄─ [tremolo] ◄─ amp.level
//
// Every continuous parameter is a control signal (a ConstantSourceNode)
// owned by the instrument, which each voice connects to its own nodes. So
// automating "v1.filter.cutoff" moves every voice, including ones that
// start later. Filter modulation (envelope, key tracking, velocity, LFOs)
// drives the biquad's `detune`, in cents, so it moves in octaves as on an
// analog synth. Free LFOs run once per track; note LFOs restart per voice.
//
// The patch can be swapped while playing (`setPatch`): the next notes use it,
// and its continuous values reach sounding notes through the controls.

const OSCS: OscName[] = ['osc1', 'osc2', 'osc3'];
const LFOS: LfoName[] = ['lfo1', 'lfo2'];
const STEAL_FADE = 0.005;
const DRIFT_STEP = 1.7;

type Dest = AudioNode | AudioParam;

/** The free LFO chain: what to stop and disconnect when it's rebuilt */
interface Chain {
  key: string;
  sources: AudioScheduledSourceNode[];
  nodes: AudioNode[];
  links: [AudioNode, Dest][];
}

class Voice {
  public sources: AudioScheduledSourceNode[] = [];
  public links: [AudioNode, Dest][] = [];
  public oscs: { osc: OscillatorNode; ratio: number }[] = [];
  public widthScales: GainNode[] = [];
  /** The filters' detune params, which carry the filter envelope on top of `filterBase` cents */
  public filterDetunes: AudioParam[] = [];
  public filterBase = 0;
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

/**
 * Every continuous value of a patch, by control name ("filter.cutoff",
 * "lfo1.rate", "lfo2.pitch"...). Registered as `${trackId}.${name}`.
 */
export function controlValues(patch: SubtractivePatch): [name: string, value: number | Rate][] {
  const values: [string, number | Rate][] = [
    ['filter.cutoff', patch.filter.cutoff],
    ['filter.resonance', patch.filter.resonance ?? 0.7071],
    ['amp.level', patch.amp.level],
  ];
  for (const name of OSCS) {
    const osc = patch[name];
    if (!osc) continue;
    values.push([`${name}.level`, osc.level], [`${name}.detune`, osc.detune ?? 0], [`${name}.width`, osc.width ?? 0.5]);
  }
  for (const name of LFOS) {
    const lfo = patch[name];
    if (!lfo) continue;
    values.push([`${name}.rate`, lfo.rate]);
    for (const [target, amount] of lfo.to) values.push([`${name}.${target}`, amount]);
  }
  return values;
}

/** What the free (track-wide) LFO chain is built from; a change means rebuilding it */
function freeChainKey(patch: SubtractivePatch): string {
  return JSON.stringify(LFOS.map(n => patch[n] && (patch[n].mode ?? 'free') === 'free' && [patch[n].wave, patch[n].to.map(([t]) => t)]));
}

export class SubtractiveInstrument {
  /** Connect this to the track's channel */
  public readonly output: GainNode;
  private readonly input: GainNode;
  private readonly level: GainNode;
  private readonly controls = new Map<string, ConstantSourceNode>();
  private readonly mods: Partial<Record<'pitch' | 'cutoff' | 'resonance' | `${OscName}.width` | `${OscName}.level`, GainNode>> = {};
  private minusHalf?: ConstantSourceNode;
  private voices: Voice[] = [];
  private oscs: [OscName, Osc][] = [];
  /** Long-lived sources this instrument started (controls, free LFOs), to stop on dispose */
  private readonly owned: AudioScheduledSourceNode[] = [];
  /** The free LFO chain between `level` and `output` */
  private chain: Chain | null = null;

  public constructor(
    private readonly ctx: BaseAudioContext,
    private patch: SubtractivePatch,
    private readonly params: ParamRegistry,
    private readonly id: string,
    private readonly seed: number,
    start: number,
  ) {
    this.input = ctx.createGain();
    // The output chain: level, then the track-wide tremolo and auto-pan
    this.level = gain(ctx, patch.amp.level);
    this.output = ctx.createGain();
    this.input.connect(this.level);
    params.add(`${id}.amp.level`, this.level.gain, patch.amp.level);
    this.setPatch(patch, start);
  }

  /** The patch the next notes use */
  public get current(): SubtractivePatch {
    return this.patch;
  }

  /**
   * Use a different or edited patch from now on. New controls are made for
   * values the old patch didn't have, and the free LFO chain is rebuilt if
   * its shape changed. The caller sets the values (they're in the registry).
   */
  public setPatch(patch: SubtractivePatch, time = this.ctx.currentTime) {
    this.patch = patch;
    this.oscs = OSCS.filter(n => patch[n]).map(n => [n, patch[n]!]);
    for (const [name, value] of controlValues(patch)) {
      // The level isn't a control: it's the output gain itself
      if (this.controls.has(name) || name === 'amp.level') continue;
      const c = this.own(constant(this.ctx, 0, time));
      this.controls.set(name, c);
      if (name.endsWith('.rate')) this.params.addRate(`${this.id}.${name}`, c.offset, value);
      else this.params.add(`${this.id}.${name}`, c.offset, value as number);
    }
    // Shared by every tremolo
    if (LFOS.some(n => patch[n]?.to.some(([target]) => target === 'amp'))) this.half();
    if (this.chain?.key !== freeChainKey(patch)) this.buildChain(time);
  }

  private own<T extends AudioScheduledSourceNode>(source: T): T {
    this.owned.push(source);
    return source;
  }

  /** (Re)build the free LFO chain from `level` to `output` */
  private buildChain(time: number) {
    if (this.chain) {
      for (const s of this.chain.sources) stopSafely(s, time);
      for (const n of this.chain.nodes) n.disconnect();
      for (const [from, to] of this.chain.links) from.disconnect(to as AudioParam);
      this.level.disconnect();
    }
    const chain: Chain = { key: freeChainKey(this.patch), sources: [], nodes: [], links: [] };
    let out: AudioNode = this.level;
    for (const name of LFOS) {
      const lfo = this.patch[name];
      if (!lfo || (lfo.mode ?? 'free') !== 'free') continue;
      out = this.freeLfo(name, lfo, out, time, chain);
    }
    out.connect(this.output);
    this.chain = chain;
  }

  /** Stop everything this instrument started */
  public dispose(time = this.ctx.currentTime) {
    for (const s of this.owned) stopSafely(s, time);
    for (const s of this.chain?.sources ?? []) stopSafely(s, time);
  }

  private ctl(name: string): ConstantSourceNode {
    return this.controls.get(name)!;
  }

  private half(): ConstantSourceNode {
    return (this.minusHalf ??= this.own(constant(this.ctx, -0.5)));
  }

  private mod(name: keyof SubtractiveInstrument['mods']): GainNode {
    return (this.mods[name] ??= this.ctx.createGain());
  }

  /** A free-running LFO, shared by all voices. Returns the end of the output chain. */
  private freeLfo(name: LfoName, lfo: Lfo, chainEnd: AudioNode, start: number, chain: Chain): AudioNode {
    const ctx = this.ctx;
    const rand = stream(this.seed, this.id, name);
    const src = lfoSource(ctx, lfo.wave, hash(this.seed, this.id, name));
    // Everything made here is torn down if the chain is rebuilt
    const made = <T extends AudioNode>(node: T): T => {
      chain.nodes.push(node);
      return node;
    };
    // Controls also feed voices, so only their links into the chain are undone
    const link = (from: AudioNode, to: Dest) => {
      from.connect(to as AudioParam);
      chain.links.push([from, to]);
    };
    made(src.output);
    const scale = src.rateScale === 1 ? null : made(gain(ctx, src.rateScale));
    if (scale) {
      link(this.ctl(`${name}.rate`), scale);
      scale.connect(src.rate);
    } else link(this.ctl(`${name}.rate`), src.rate);
    chain.sources.push(keep(src.source));
    // A random phase: start part of a cycle early
    if (src.source instanceof AudioBufferSourceNode) src.source.start(start, rand() * src.source.buffer!.duration);
    else src.source.start(Math.max(0, start - rand() / Math.max(0.01, this.params.get(`${this.id}.${name}.rate`)!.value)));

    let out = chainEnd;
    for (const [target] of lfo.to) {
      const amount = made(gain(ctx, 0));
      link(this.ctl(`${name}.${target}`), amount.gain);
      if (target === 'amp') {
        // gain = 1 + amount·(lfo − 1)/2, from 1 down to 1 − amount
        const uni = made(ctx.createGain());
        const halfLfo = made(gain(ctx, 0.5));
        src.output.connect(halfLfo).connect(uni);
        link(this.half(), uni);
        uni.connect(amount);
        const tremolo = made(ctx.createGain());
        amount.connect(tremolo.gain);
        out.connect(tremolo);
        out = tremolo;
      } else if (target === 'pan') {
        const panner = made(ctx.createStereoPanner());
        panner.pan.value = 0;
        src.output.connect(amount).connect(panner.pan);
        out.connect(panner);
        out = panner;
      } else {
        src.output.connect(amount);
        const dest = this.mod(target);
        if (target === 'cutoff') amount.connect(made(gain(ctx, 1200))).connect(dest);
        else amount.connect(dest);
      }
    }
    return out;
  }

  /** Start a note; `end` is when it's released, or Infinity to hold it until `noteOff` */
  public noteOn(time: number, key: number, velocity: number, end: number, noteSeed: number): Voice {
    const patch = this.patch;
    // Forget voices that have finished
    this.voices = this.voices.filter(v => v.stopTime > time);

    const maxVoices = Math.max(1, patch.voices ?? 8);
    if (maxVoices === 1 && this.voices.length) {
      const current = this.voices[this.voices.length - 1];
      if (current.end > time && !current.ended) return this.legato(current, time, key, end);
    }
    while (this.voices.length >= maxVoices) {
      const oldest = this.voices.shift()!;
      this.kill(oldest, time);
    }

    const v = velocity / 127;
    const sensitivity = patch.amp.velocity ?? 0.5;
    const voice = new Voice(time, end, key, 1 - sensitivity + sensitivity * v);
    this.build(voice, time, key, v, noteSeed);
    this.voices.push(voice);
    if (Number.isFinite(end)) this.noteOff(voice, end);
    return voice;
  }

  /** Release a note at a time */
  public noteOff(voice: Voice, time: number) {
    voice.end = time;
    const amp = this.patch.amp;
    release(voice.vca.gain, time, amp.release);
    const fenv = this.patch.filter.env;
    if (fenv) for (const p of voice.filterDetunes) release(p, time, fenv.release, voice.filterBase);
    voice.stopAt(time + Math.max(0.02, amp.release * 2) + 0.05);
  }

  /** Silence every voice quickly, from a time (stop, seek) */
  public allOff(time: number) {
    for (const voice of this.voices) if (voice.stopTime > time) this.kill(voice, time);
    this.voices = [];
  }

  private kill(voice: Voice, time: number) {
    voice.vca.gain.cancelAndHoldAtTime(time);
    voice.vca.gain.setTargetAtTime(0, time, STEAL_FADE);
    voice.end = Math.min(voice.end, time);
    voice.stopAt(time + STEAL_FADE * 8);
  }

  /** Mono legato: keep the voice and its envelopes, and glide to the new pitch */
  private legato(voice: Voice, time: number, key: number, end: number): Voice {
    const glide = this.patch.glide ?? 0;
    for (const { osc, ratio } of voice.oscs) {
      const f = midiToHz(key) * ratio;
      if (glide > 0) osc.frequency.setTargetAtTime(f, time, glide / 3);
      else osc.frequency.setValueAtTime(f, time);
    }
    for (const scale of voice.widthScales) scale.gain.setValueAtTime(1 / midiToHz(key), time);
    // Cancel the old release, and settle back to sustain
    const amp = this.patch.amp;
    voice.vca.gain.cancelAndHoldAtTime(time);
    voice.vca.gain.setTargetAtTime(voice.peak * amp.sustain, time, Math.max(0.005, amp.decay / 3));
    const fenv = this.patch.filter.env;
    if (fenv) {
      for (const p of voice.filterDetunes) {
        p.cancelAndHoldAtTime(time);
        p.setTargetAtTime(voice.filterBase + fenv.amount * 1200 * fenv.sustain, time, Math.max(0.005, fenv.decay / 3));
      }
    }
    voice.key = key;
    voice.end = end;
    if (Number.isFinite(end)) this.noteOff(voice, end);
    else {
      // Held until noteOff: push the old stop far away (the last stop() call wins)
      voice.stopTime = Infinity;
      for (const s of voice.sources) s.stop(1e9);
    }
    return voice;
  }

  private build(voice: Voice, time: number, key: number, v: number, noteSeed: number) {
    const ctx = this.ctx;
    const patch = this.patch;
    const rand = stream(this.seed, this.id, noteSeed);
    const freq = midiToHz(key);

    // Filter
    const f = patch.filter;
    const stages = f.slope === 24 ? 2 : 1;
    const filters: BiquadFilterNode[] = [];
    voice.filterBase = (f.keyTrack ?? 0) * (key - 60) * 100 + (f.velocity ?? 0) * 1200 * v;
    for (let i = 0; i < stages; i++) {
      const bq = ctx.createBiquadFilter();
      bq.type = f.type;
      kRate(bq.frequency, bq.detune, bq.Q);
      bq.frequency.value = 0;
      bq.detune.value = voice.filterBase;
      voice.filterDetunes.push(bq.detune);
      voice.link(this.ctl('filter.cutoff'), bq.frequency);
      if (this.mods.cutoff) voice.link(this.mods.cutoff, bq.detune);
      if (i === stages - 1) {
        bq.Q.value = 0;
        voice.link(this.ctl('filter.resonance'), bq.Q);
        if (this.mods.resonance) voice.link(this.mods.resonance, bq.Q);
      } else bq.Q.value = 0.7071;
      if (i > 0) filters[i - 1].connect(bq);
      filters.push(bq);
    }

    // VCA
    voice.vca = ctx.createGain();
    voice.vca.gain.value = 0;
    filters[filters.length - 1].connect(voice.vca);
    voice.out = voice.vca;

    // Per-voice LFOs: pitch, cutoff and the rest get their own targets here
    const noteMods = new Map<LfoTarget, AudioNode[]>();
    for (const name of LFOS) {
      const lfo = patch[name];
      if (!lfo || lfo.mode !== 'note') continue;
      for (const [target, node] of this.noteLfo(voice, name, lfo, time)) {
        noteMods.set(target, [...(noteMods.get(target) || []), node]);
      }
    }
    for (const node of noteMods.get('cutoff') || []) for (const bq of filters) node.connect(bq.detune);
    for (const node of noteMods.get('resonance') || []) node.connect(filters[filters.length - 1].Q);
    const tremolos = noteMods.get('amp') || [];
    if (tremolos.length) {
      const tremolo = ctx.createGain();
      for (const node of tremolos) node.connect(tremolo.gain);
      voice.vca.connect(tremolo);
      voice.out = tremolo;
    }
    voice.out.connect(this.input);

    // Oscillators
    const drift = patch.drift ?? 0;
    const driftPoints = Array.from({ length: 8 }, () => drift * (rand() * 2 - 1));
    for (const [name, osc] of this.oscs) {
      const level = ctx.createGain();
      kRate(level.gain);
      level.gain.value = 0;
      voice.link(this.ctl(`${name}.level`), level.gain);
      const levelMod = this.mods[`${name}.level`];
      if (levelMod) voice.link(levelMod, level.gain);
      for (const node of noteMods.get(`${name}.level`) || []) node.connect(level.gain);
      level.connect(filters[0]);

      if (osc.wave === 'noise') {
        const noise = ctx.createBufferSource();
        noise.buffer = noiseBuffer(ctx);
        noise.loop = true;
        noise.start(time, rand() * noise.buffer.duration);
        noise.connect(level);
        voice.sources.push(noise);
        continue;
      }

      const ratio = Math.pow(2, (osc.octave ?? 0) + (osc.semi ?? 0) / 12);
      const unison = osc.unison && osc.unison.voices > 1 ? osc.unison : null;
      const count = unison ? Math.round(unison.voices) : 1;
      const sum = count > 1 ? gain(ctx, 1 / Math.sqrt(count)) : level;
      if (sum !== level) sum.connect(level);

      // Pulse width: a control in 0–1, scaled by the period into a delay time
      let width: GainNode | null = null;
      if (osc.wave === 'pulse') {
        width = gain(ctx, 1 / (freq * ratio));
        kRate(width.gain);
        voice.link(this.ctl(`${name}.width`), width);
        const widthMod = this.mods[`${name}.width`];
        if (widthMod) voice.link(widthMod, width);
        for (const node of noteMods.get(`${name}.width`) || []) node.connect(width);
        voice.widthScales.push(width);
      }

      for (let u = 0; u < count; u++) {
        const spreadCents = unison ? unison.detune * (count > 1 ? u / (count - 1) - 0.5 : 0) : 0;
        const o = ctx.createOscillator();
        o.type = osc.wave === 'saw' || osc.wave === 'pulse' ? 'sawtooth' : osc.wave;
        kRate(o.frequency, o.detune);
        o.frequency.value = freq * ratio;
        voice.link(this.ctl(`${name}.detune`), o.detune);
        if (this.mods.pitch) voice.link(this.mods.pitch, o.detune);
        for (const node of noteMods.get('pitch') || []) node.connect(o.detune);
        // Drift: a slow seeded wander, as analog oscillators do
        o.detune.value = spreadCents + driftPoints[0];
        if (drift > 0) {
          const until = Number.isFinite(voice.end) ? voice.end + patch.amp.release * 2 : time + DRIFT_STEP * 7;
          for (let k = 1; k < driftPoints.length && time + DRIFT_STEP * (k - 1) < until; k++) {
            o.detune.linearRampToValueAtTime(spreadCents + driftPoints[k], time + DRIFT_STEP * k);
          }
        }
        // A random start phase: start the oscillator part of a cycle early, while the VCA is closed
        o.start(Math.max(0, time - rand() / (freq * ratio)));
        voice.sources.push(o);
        voice.oscs.push({ osc: o, ratio });

        let out: AudioNode = o;
        if (width) {
          // A band-limited pulse: a saw minus the same saw delayed by width × period
          const pulse = gain(ctx, 0.5);
          const delay = ctx.createDelay(0.1);
          kRate(delay.delayTime);
          delay.delayTime.value = 0;
          width.connect(delay.delayTime);
          o.connect(pulse);
          o.connect(delay).connect(gain(ctx, -1)).connect(pulse);
          out = pulse;
        }
        if (unison && unison.spread > 0 && count > 1) {
          const pan = ctx.createStereoPanner();
          pan.pan.value = unison.spread * ((2 * u) / (count - 1) - 1);
          out.connect(pan);
          out = pan;
        }
        out.connect(sum);
      }
    }

    // Envelopes
    attack(voice.vca.gain, time, voice.peak, patch.amp);
    if (f.env) for (const p of voice.filterDetunes) attack(p, time, f.env.amount * 1200, f.env, voice.filterBase);

    const anchor = voice.sources[0];
    anchor.onended = () => voice.cleanUp();
  }

  private noteLfo(voice: Voice, name: LfoName, lfo: Lfo, time: number): [LfoTarget, AudioNode][] {
    const ctx = this.ctx;
    const src = lfoSource(ctx, lfo.wave, hash(this.seed, this.id, name, voice.start));
    if (src.rateScale === 1) voice.link(this.ctl(`${name}.rate`), src.rate);
    else {
      const scale = gain(ctx, src.rateScale);
      voice.link(this.ctl(`${name}.rate`), scale);
      scale.connect(src.rate);
    }
    if (src.source instanceof AudioBufferSourceNode) src.source.start(time, 0);
    else src.source.start(time);
    voice.sources.push(src.source);

    // Delayed fade-in, as a gain that opens after `delay` over `fade` seconds
    const fader = () => {
      const g = ctx.createGain();
      kRate(g.gain);
      const delay = lfo.delay ?? 0;
      g.gain.value = 0;
      g.gain.setValueAtTime(0, time + delay);
      g.gain.linearRampToValueAtTime(1, time + delay + Math.max(0.005, lfo.fade ?? 0));
      return g;
    };
    const fade = fader();
    src.output.connect(fade);

    const out: [LfoTarget, AudioNode][] = [];
    for (const [target] of lfo.to) {
      const amount = gain(ctx, 0);
      kRate(amount.gain);
      voice.link(this.ctl(`${name}.${target}`), amount.gain);
      if (target === 'amp') {
        // As the free tremolo: 1 + amount·(lfo − 1)/2, faded in as a whole
        const uni = ctx.createGain();
        src.output.connect(gain(ctx, 0.5)).connect(uni);
        voice.link(this.half(), uni);
        uni.connect(fader()).connect(amount);
        // The tremolo gain's own value is 1; this adds the (≤ 0) modulation
        out.push([target, amount]);
      } else if (target === 'pan') {
        // Pan is track-wide; a per-note pan LFO isn't supported, so it's ignored
        continue;
      } else {
        fade.connect(amount);
        out.push([target, target === 'cutoff' ? amount.connect(gain(ctx, 1200)) : amount]);
      }
    }
    return out;
  }
}

/**
 * Modulated filter and pitch params run once per 128-sample block instead
 * of every sample: an a-rate biquad recomputes its coefficients for every
 * sample, which made voices several times more expensive. Envelopes and
 * LFOs at 2.7 ms resolution sound the same; the VCA stays a-rate so it
 * can't click.
 */
function kRate(...params: AudioParam[]) {
  for (const p of params) p.automationRate = 'k-rate';
}

/** Attack to `peak`, then decay towards sustain */
function attack(param: AudioParam, time: number, peak: number, env: Env, base = 0) {
  const a = Math.max(0.002, env.attack);
  param.setValueAtTime(base, time);
  param.linearRampToValueAtTime(base + peak, time + a);
  param.setTargetAtTime(base + peak * env.sustain, time + a, Math.max(0.003, env.decay / 3));
}

/** From wherever the envelope is, fall to 0 */
function release(param: AudioParam, time: number, seconds: number, base = 0) {
  param.cancelAndHoldAtTime(time);
  param.setTargetAtTime(base, time, Math.max(0.002, seconds / 4));
}

function stopSafely(source: AudioScheduledSourceNode, time: number) {
  try {
    source.stop(time);
  } catch {
    // Never started, or already stopped
  }
}
