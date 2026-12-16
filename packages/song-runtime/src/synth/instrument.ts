import type { AnyPatch, Env, Lfo, LfoName, LfoTarget, Patch, Rate } from '../format/types';
import type { ParamRegistry } from '../engine/params';
import { holdAt, midiToHz } from '../util/math';
import { hash, stream } from '../util/random';
import { fm, OPS } from './fm';
import { constant, gain, keep, lfoSource } from './sources';
import { subtractive } from './subtractive';
import { kRate, release, Voice, type Build, type Dest, type Source } from './voice';
import { wavetable } from './wavetable';

// A synth, one instance per track. Every patch type shares the same voice:
//
//   source ─► [filter (12/24 dB)] ─► VCA ─► [tremolo] ─► level ─► [tremolo] ─► [pan LFO] ─► track
//
// The source is what differs: subtractive oscillators, FM operators or a
// wavetable (see subtractive.ts, fm.ts and wavetable.ts).
//
// Every continuous parameter is a control signal (a ConstantSourceNode)
// owned by the instrument, which each voice connects to its own nodes. So
// automating "v1.filter.cutoff" moves every voice, including ones that
// start later. Filter modulation (envelope, key tracking, velocity, LFOs)
// drives the biquad's `detune`, in cents, so it moves in octaves as on an
// analog synth. Free LFOs run once per track; note LFOs restart per voice.
//
// Values a note only reads as it starts (envelopes, velocity and key
// response, unison spread and blend, glide: see `noteValues`) aren't controls. Each
// note asks the registry whether automation or a macro sets them then.
//
// The patch can be swapped while playing (`setPatch`), for one of the same
// type: the next notes use it, and its continuous values reach sounding
// notes through the controls. A different type rebuilds the song.

const LFOS: LfoName[] = ['lfo1', 'lfo2'];
const STEAL_FADE = 0.005;
const DRIFT_STEP = 1.7;

const SOURCES: { [T in Patch['type']]: Source<Extract<Patch, { type: T }>> } = { subtractive, fm, wavetable };

function sourceOf(patch: Patch): Source<Patch> {
  return SOURCES[patch.type] as Source<Patch>;
}

/** The free LFO chain: what to stop and disconnect when it's rebuilt */
interface Chain {
  key: string;
  sources: AudioScheduledSourceNode[];
  nodes: AudioNode[];
  links: [AudioNode, Dest][];
}

/**
 * Every continuous value of a patch, by control name ("filter.cutoff",
 * "lfo1.rate", "lfo2.pitch", "op2.level"...). Registered as `${trackId}.${name}`.
 */
export function controlValues(patch: Patch): [name: string, value: number | Rate][] {
  const values: [string, number | Rate][] = [];
  if (patch.filter) values.push(['filter.cutoff', patch.filter.cutoff], ['filter.resonance', patch.filter.resonance ?? 0.7071]);
  values.push(['amp.level', patch.amp.level], ...sourceOf(patch).values(patch));
  for (const name of LFOS) {
    const lfo = patch[name];
    if (!lfo) continue;
    values.push([`${name}.rate`, lfo.rate]);
    for (const [target, amount] of lfo.to) values.push([`${name}.${target}`, amount]);
  }
  return values;
}

/**
 * Every value of a patch that a note reads as it starts, by name: its path
 * in the patch ("amp.attack", "filter.env.decay", "op2.keyScale",
 * "osc1.unison.detune", "glide"). A note keeps the value it started with.
 * Registered as `${trackId}.${name}`, alongside `controlValues`. Only
 * values the patch uses are listed (glide when it's mono, a note LFO's
 * delay and fade).
 */
export function noteValues(patch: Patch): [name: string, value: number][] {
  const values: [string, number][] = [];
  const env = (at: string, e: Env) =>
    values.push([`${at}.attack`, e.attack], [`${at}.decay`, e.decay], [`${at}.sustain`, e.sustain], [`${at}.release`, e.release]);
  if (patch.type === 'fm') {
    for (const name of OPS) {
      const op = patch[name];
      if (!op) continue;
      env(`${name}.env`, op.env);
      values.push([`${name}.velocity`, op.velocity ?? 0], [`${name}.keyScale`, op.keyScale ?? 0]);
    }
  } else {
    env('amp', patch.amp);
    values.push(['amp.velocity', patch.amp.velocity ?? 0.5]);
  }
  const f = patch.filter;
  if (f) {
    values.push(['filter.keyTrack', f.keyTrack ?? 0], ['filter.velocity', f.velocity ?? 0]);
    if (f.env) {
      values.push(['filter.env.amount', f.env.amount]);
      env('filter.env', f.env);
    }
  }
  if (patch.type === 'wavetable' && patch.table.env) {
    values.push(['table.env.amount', patch.table.env.amount]);
    env('table.env', patch.table.env);
  }
  const oscs = patch.type === 'subtractive' ? [patch.osc1, patch.osc2, patch.osc3] : patch.type === 'wavetable' ? [patch.osc1] : [];
  oscs.forEach((osc, i) => {
    const unison = osc?.unison;
    if (unison && unison.voices > 1) {
      values.push([`osc${i + 1}.unison.detune`, unison.detune], [`osc${i + 1}.unison.spread`, unison.spread], [`osc${i + 1}.unison.blend`, unison.blend ?? 1]);
    }
  });
  if ((patch.voices ?? 8) === 1) values.push(['glide', patch.glide ?? 0]);
  values.push(['drift', patch.drift ?? 0]);
  for (const name of LFOS) {
    const lfo = patch[name];
    if (lfo?.mode === 'note') values.push([`${name}.delay`, lfo.delay ?? 0], [`${name}.fade`, lfo.fade ?? 0]);
  }
  return values;
}

/** A copy of a patch with one value changed, at a path of keys */
function withValue<T>(target: T, path: string[], value: number): T {
  const [key, ...rest] = path;
  const node = target as Record<string, unknown>;
  if (!rest.length) return { ...node, [key]: value } as T;
  const child = node[key];
  if (typeof child !== 'object' || child === null) return target;
  return { ...node, [key]: withValue(child, rest, value) } as T;
}

/** The longest release in a patch: how long its notes ring after they end */
export function patchRelease(patch: Patch): number {
  if (patch.type === 'fm') return Math.max(0, ...OPS.map(n => patch[n]?.env.release ?? 0));
  return patch.amp.release;
}

/** What the free (track-wide) LFO chain is built from; a change means rebuilding it */
function freeChainKey(patch: Patch): string {
  return JSON.stringify(LFOS.map(n => patch[n] && (patch[n].mode ?? 'free') === 'free' && [patch[n].wave, patch[n].to.map(([t]) => t)]));
}

/**
 * What plays a track's notes: one synth (`Instrument`), or a stack of them
 * (`StackInstrument`). The scheduler and live input only use this.
 */
export interface TrackSound {
  /** Connect this to the track's channel */
  readonly output: AudioNode;
  /** Start a note; `end` is when it's released, or Infinity to hold it until `noteOff`. Returns what `noteOff` takes */
  noteOn(time: number, key: number, velocity: number, end: number, noteSeed: number): unknown;
  noteOff(note: unknown, time: number): void;
  /** Release every note still held at a time, as if it ended there */
  releaseAll(time: number): void;
  /** Silence every note quickly, from a time */
  allOff(time: number): void;
  /** Stop everything it started */
  dispose(time?: number): void;
  /**
   * Play an edited patch (`patches` is the song's, for a stack's zones) from
   * now. The caller makes sure its shape hasn't changed (the same type, and
   * for a stack the same zones). True if anything changed.
   */
  follow(patch: AnyPatch, patches: Record<string, AnyPatch>, time: number): boolean;
}

export class Instrument implements TrackSound {
  /** Connect this to the track's channel */
  public readonly output: GainNode;
  private readonly input: GainNode;
  private readonly level: GainNode;
  private readonly controls = new Map<string, ConstantSourceNode>();
  /** Free LFOs' outputs, by target, which every voice connects to */
  private readonly mods = new Map<LfoTarget, GainNode>();
  private minusHalf?: ConstantSourceNode;
  private voices: Voice[] = [];
  /** Long-lived sources this instrument started (controls, free LFOs), to stop on dispose */
  private readonly owned: AudioScheduledSourceNode[] = [];
  /** The free LFO chain between `level` and `output` */
  private chain: Chain | null = null;
  /** The patch's note values (`noteValues`), which automation or a macro may set as each note starts */
  private noteNames: string[] = [];

  public constructor(
    private readonly ctx: BaseAudioContext,
    private patch: Patch,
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
  public get current(): Patch {
    return this.patch;
  }

  public follow(patch: AnyPatch, _patches: Record<string, AnyPatch>, time: number): boolean {
    if (patch === this.patch || patch.type === 'stack') return false;
    this.setPatch(patch, time);
    return true;
  }

  /**
   * Use an edited patch (of the same type) from now on. New controls are
   * made for values the old patch didn't have, and the free LFO chain is
   * rebuilt if its shape changed. The caller sets the values (they're in
   * the registry).
   */
  public setPatch(patch: Patch, time = this.ctx.currentTime) {
    this.patch = patch;
    for (const [name, value] of controlValues(patch)) {
      // The level isn't a control: it's the output gain itself
      if (this.controls.has(name) || name === 'amp.level') continue;
      const c = this.own(constant(this.ctx, 0, time));
      this.controls.set(name, c);
      if (name.endsWith('.rate')) this.params.addRate(`${this.id}.${name}`, c.offset, value);
      else this.params.add(`${this.id}.${name}`, c.offset, value as number);
    }
    this.noteNames = noteValues(patch).map(([name, value]) => {
      const path = `${this.id}.${name}`;
      if (!this.params.get(path)) this.params.addNote(path, value);
      return name;
    });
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

  private mod(target: LfoTarget): GainNode {
    let node = this.mods.get(target);
    if (!node) this.mods.set(target, (node = this.ctx.createGain()));
    return node;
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

  /** The patch as a note starting at a context time plays it: with the note values automation and macros set then */
  private patchAt(time: number): Patch {
    let patch = this.patch;
    for (const name of this.noteNames) {
      const value = this.params.noteValue(`${this.id}.${name}`, time);
      if (value !== undefined && Number.isFinite(value)) patch = withValue(patch, name.split('.'), value);
    }
    return patch;
  }

  /** Start a note; `end` is when it's released, or Infinity to hold it until `noteOff` */
  public noteOn(time: number, key: number, velocity: number, end: number, noteSeed: number): Voice {
    const patch = this.patchAt(time);
    // Forget voices that have finished
    this.voices = this.voices.filter(v => v.stopTime > time);

    const maxVoices = Math.max(1, patch.voices ?? 8);
    if (maxVoices === 1 && this.voices.length) {
      const current = this.voices[this.voices.length - 1];
      if (current.end > time && !current.ended) return this.legato(current, patch, time, key, end);
    }
    while (this.voices.length >= maxVoices) {
      const oldest = this.voices.shift()!;
      this.kill(oldest, time);
    }

    const v = velocity / 127;
    // FM operators take velocity themselves
    const sensitivity = patch.type === 'fm' ? 0 : (patch.amp.velocity ?? 0.5);
    const voice = new Voice(time, end, key, 1 - sensitivity + sensitivity * v);
    this.build(voice, patch, time, key, v, noteSeed);
    this.voices.push(voice);
    if (Number.isFinite(end)) this.noteOff(voice, end);
    return voice;
  }

  /** Release a note at a time */
  public noteOff(note: unknown, time: number) {
    const voice = note as Voice;
    voice.end = time;
    for (const e of voice.envs) release(e.param, time, e.env.release, e.base);
    voice.stopAt(time + Math.max(0.02, voice.tail * 2) + 0.05);
  }

  /** Release every voice still held at a time, as if its note ended there (a jump to another section) */
  public releaseAll(time: number) {
    for (const voice of this.voices) if (voice.end > time && voice.stopTime > time) this.noteOff(voice, time);
  }

  /** Silence every voice quickly, from a time (stop, seek) */
  public allOff(time: number) {
    for (const voice of this.voices) if (voice.stopTime > time) this.kill(voice, time);
    this.voices = [];
  }

  private kill(voice: Voice, time: number) {
    holdAt(voice.vca.gain, time);
    voice.vca.gain.setTargetAtTime(0, time, STEAL_FADE);
    voice.end = Math.min(voice.end, time);
    voice.stopAt(time + STEAL_FADE * 8);
  }

  /** Mono legato: keep the voice and its envelopes, and glide to the new pitch */
  private legato(voice: Voice, patch: Patch, time: number, key: number, end: number): Voice {
    const glide = patch.glide ?? 0;
    const hz = midiToHz(key);
    const to = (param: AudioParam, value: number) => {
      if (glide > 0) param.setTargetAtTime(value, time, glide / 3);
      else param.setValueAtTime(value, time);
    };
    for (const { osc, ratio } of voice.oscs) to(osc.frequency, hz * ratio);
    for (const { param, value } of voice.scaled) to(param, value(hz));
    // Cancel the releases, and settle back to sustain
    for (const e of voice.envs) {
      holdAt(e.param, time);
      e.param.setTargetAtTime(e.base + e.peak * e.env.sustain, time, Math.max(0.005, e.env.decay / 3));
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

  private build(voice: Voice, patch: Patch, time: number, key: number, v: number, noteSeed: number) {
    const ctx = this.ctx;
    const rand = stream(this.seed, this.id, noteSeed);
    const freq = midiToHz(key);

    // Per-voice LFOs, by target
    const noteMods = new Map<LfoTarget, AudioNode[]>();
    for (const name of LFOS) {
      const lfo = patch[name];
      if (!lfo || lfo.mode !== 'note') continue;
      for (const [target, node] of this.noteLfo(voice, name, lfo, time)) {
        noteMods.set(target, [...(noteMods.get(target) || []), node]);
      }
    }
    const modulate = (target: LfoTarget, param: AudioParam) => {
      const free = this.mods.get(target);
      if (free) voice.link(free, param);
      for (const node of noteMods.get(target) || []) node.connect(param);
    };

    // VCA
    voice.vca = ctx.createGain();
    voice.vca.gain.value = 0;
    voice.out = voice.vca;
    let dest: AudioNode = voice.vca;

    // Filter
    const f = patch.filter;
    if (f) {
      const stages = f.slope === 24 ? 2 : 1;
      const filters: BiquadFilterNode[] = [];
      const base = (f.keyTrack ?? 0) * (key - 60) * 100 + (f.velocity ?? 0) * 1200 * v;
      for (let i = 0; i < stages; i++) {
        const bq = ctx.createBiquadFilter();
        bq.type = f.type;
        kRate(bq.frequency, bq.detune, bq.Q);
        bq.frequency.value = 0;
        bq.detune.value = base;
        voice.link(this.ctl('filter.cutoff'), bq.frequency);
        modulate('cutoff', bq.detune);
        if (f.env) voice.envelope(bq.detune, time, f.env, f.env.amount * 1200, base);
        if (i === stages - 1) {
          bq.Q.value = 0;
          voice.link(this.ctl('filter.resonance'), bq.Q);
          modulate('resonance', bq.Q);
        } else bq.Q.value = 0.7071;
        if (i > 0) filters[i - 1].connect(bq);
        filters.push(bq);
      }
      filters[filters.length - 1].connect(voice.vca);
      dest = filters[0];
    }

    // Tremolo per note, after the VCA
    const tremolos = noteMods.get('amp') || [];
    if (tremolos.length) {
      const tremolo = ctx.createGain();
      for (const node of tremolos) node.connect(tremolo.gain);
      voice.vca.connect(tremolo);
      voice.out = tremolo;
    }
    voice.out.connect(this.input);

    // The source
    const drift = patch.drift ?? 0;
    const driftPoints = Array.from({ length: 8 }, () => drift * (rand() * 2 - 1));
    const until = Number.isFinite(voice.end) ? voice.end + patchRelease(patch) * 2 : time + DRIFT_STEP * 7;
    const b: Build = {
      ctx,
      voice,
      time,
      key,
      freq,
      velocity: v,
      rand,
      dest,
      ctl: name => this.ctl(name),
      modulate,
      pitch: (o, ratio, detune, cents = 0) => {
        kRate(o.detune);
        if (ratio !== null) {
          kRate(o.frequency);
          o.frequency.value = freq * ratio;
          voice.oscs.push({ osc: o, ratio });
        }
        if (detune) voice.link(this.ctl(detune), o.detune);
        modulate('pitch', o.detune);
        // Drift: a slow seeded wander, as analog oscillators do
        o.detune.value = cents + driftPoints[0];
        if (drift > 0) {
          for (let k = 1; k < driftPoints.length && time + DRIFT_STEP * (k - 1) < until; k++) {
            o.detune.linearRampToValueAtTime(cents + driftPoints[k], time + DRIFT_STEP * k);
          }
        }
      },
    };
    sourceOf(patch).build(b, patch);

    // The amp envelope; FM's operators have their own, so its VCA just opens
    if (patch.type === 'fm') voice.vca.gain.setValueAtTime(1, time);
    else voice.envelope(voice.vca.gain, time, patch.amp, voice.peak);

    const anchor = voice.sources[0];
    if (anchor) anchor.onended = () => voice.cleanUp();
    else voice.cleanUp();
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

function stopSafely(source: AudioScheduledSourceNode, time: number) {
  try {
    source.stop(time);
  } catch {
    // Never started, or already stopped
  }
}
