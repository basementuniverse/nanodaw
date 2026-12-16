// The song format, version 1. A song is plain JSON: notes, synth patches,
// effects, routing and automation. The runtime plays it; the DAW edits it.

// ---- primitives -------------------------------------------------------

/** A position or length in ticks: `Song.ppq` ticks per quarter note */
export type Tick = number;

/**
 * A note value: "1/4" (a quarter note), "1/8." (dotted eighth), "1/8t"
 * (eighth triplet), "2/1" (two whole notes). Resolved through the tempo map.
 */
export type NoteValue = `${number}/${number}` | `${number}/${number}.` | `${number}/${number}t`;

/** Seconds (a number) or a tempo-synced note value (a string) */
export type Duration = number | NoteValue;

/** Hz (a number) or the length of one cycle as a note value (a string) */
export type Rate = number | NoteValue;

/** How a value moves from the previous point to this one */
export type Curve = 'lin' | 'exp' | 'step';

/** Key and velocity are 0 to 127, as in MIDI */
export type Note = [tick: Tick, length: Tick, key: number, velocity: number];

/** 'lin' ramps the tempo from the previous point to this one */
export type TempoPoint = [tick: Tick, bpm: number, curve?: 'step' | 'lin'];

export type MeterPoint = [tick: Tick, beats: number, unit: number];

export type AutoPoint = [tick: Tick, value: number, curve?: Curve];

// ---- song -------------------------------------------------------------

export interface Song {
  version: 1;
  title: string;
  composer?: string;
  /** Where the notes came from, and their licence */
  source?: string;
  /** Seeds every bit of generated randomness (impulse responses, drift, phases) */
  seed?: number;
  ppq: number;
  tempo: TempoPoint[];
  meter: MeterPoint[];
  /** Where the song ends; defaults to the end of the last note */
  end?: Tick;
  loop?: [Tick, Tick];
  markers?: Marker[];
  /** Synth patches, and stacks that play several of them */
  patches: Record<string, AnyPatch>;
  tracks: Track[];
  /** Buses and effects */
  nodes: Record<string, FxNode>;
  /** Routing between tracks, nodes and "master" */
  edges: Edge[];
  master?: Master;
  /** Target path → points; see `docs/phase-1-proposal.md` */
  automation?: Record<string, AutoPoint[]>;
  /** Named controls that each set several values at once; see `Macro` */
  macros?: Macro[];
  /** Editor state (node positions, zoom, solo); the runtime ignores it */
  ui?: unknown;
}

export interface Marker {
  tick: Tick;
  name: string;
}

export interface Track {
  /** Unique across tracks and nodes; used in edges and automation paths */
  id: string;
  name: string;
  /** A key into `Song.patches`: a synth patch or a stack */
  patch: string;
  /** The stem group the game can fade, such as "melody" or "bass" */
  layer?: string;
  /** Linear, 1 by default */
  gain?: number;
  /** -1 to 1 */
  pan?: number;
  /** Semitones */
  transpose?: number;
  mute?: boolean;
  /** Plays the notes as an arpeggio (or repeated chords) rather than as they are */
  arp?: Arp;
  notes: Note[];
}

// ---- note effects -----------------------------------------------------

/**
 * How the arpeggiator picks from the keys held down:
 *
 * - up, down: lowest to highest, or highest to lowest, then round again;
 * - updown, downup: there and back, without playing the ends twice;
 * - played: in the order the keys went down;
 * - random: any held key, chosen by a seeded hash of the step's tick;
 * - chord: every held key at once, on every step (a rhythmic chord).
 */
export type ArpMode = 'up' | 'down' | 'updown' | 'downup' | 'played' | 'random' | 'chord';

/**
 * A track's arpeggiator. The track's notes are the keys held down; while
 * any are held, it plays one step per `rate`, on the song's grid. The
 * first step plays as the first key goes down (on the nearest grid step,
 * if it's close), so a phrase starts when you play it. It's applied as the
 * song plays, so the pattern, rhythm and rate can change after recording.
 */
export interface Arp {
  mode: ArpMode;
  /** One step: "1/16", "1/8t"... */
  rate: NoteValue;
  /**
   * The rhythm, one character a step, repeating from the song's start:
   * `x` plays, `X` plays accented, `-` rests, `_` holds the last step on.
   * "x" (every step) by default.
   */
  steps?: string;
  /** How much of its step a note lasts, 0.05 to 1 (legato). 0.5 by default */
  gate?: number;
  /** 1 to 4 octaves of the held keys, going up; in chord mode, each step climbs one. 1 by default */
  octaves?: number;
  /** Off, keeping the settings: the notes play as they are */
  bypass?: boolean;
}

/** From a track or node, to a node or "master", with a gain (1 by default). Post-fader. */
export type Edge = [from: string, to: string, gain?: number];

export interface Master {
  /** Linear, 1 by default */
  gain?: number;
  /** A brick-wall-ish limiter just under 0 dBFS; on by default */
  limiter?: boolean;
}

// ---- macros -----------------------------------------------------------

/**
 * A named control, 0 to 1, that sets several values at once, each over its
 * own range: one knob for "brightness" that opens two filters and turns the
 * reverb down. While a value is a macro's target, the macro sets it (its
 * own setting in the song is ignored), and it can't also have an automation
 * lane. The macro itself is a value like any other, at `macro.<id>`: it can
 * be automated, and a game sets it with `player.setMacro`.
 */
export interface Macro {
  /** Unique among macros, without "." or ">"; the macro's path is `macro.<id>` */
  id: string;
  /** What it's called in the DAW (and what a game might show); the id by default */
  name?: string;
  /** 0 to 1 */
  value: number;
  to: MacroTarget[];
}

/**
 * A value the macro sets: its path ("lead.filter.cutoff", "reverb.mix",
 * "lead>reverb"), and its value when the macro is at 0 and at 1. `min` may
 * be above `max`. 'exp' moves evenly in ratio (for Hz), and needs both ends
 * above 0; 'lin' by default.
 */
export type MacroTarget = [path: string, min: number, max: number, curve?: 'lin' | 'exp'];

// ---- patches ----------------------------------------------------------

/** A synth patch: a sound source through a filter and an amp */
export type Patch = SubtractivePatch | FmPatch | WavetablePatch;

export type PatchType = Patch['type'];

/** Anything in `Song.patches`: a synth patch, or a stack of them */
export type AnyPatch = Patch | StackPatch;

/**
 * Several synth patches played as one instrument, each over a zone of keys
 * and velocities: overlapping zones layer, zones side by side split the
 * keyboard. Each zone's param paths are `<track>.<zone>.<name>`
 * ("lead.pad.filter.cutoff"), and its level and pan `<track>.<zone>.gain`
 * and `.pan`.
 */
export interface StackPatch {
  type: 'stack';
  zones: Zone[];
}

export interface Zone {
  /** Unique in the stack, without "." or ">" */
  id: string;
  /** A synth patch in `Song.patches` (not a stack) */
  patch: string;
  /** The lowest and highest key it plays, inclusive; every key by default */
  keys?: [low: number, high: number];
  /** The lowest and highest velocity it plays, inclusive; every velocity by default */
  velocity?: [low: number, high: number];
  /** Semitones, added after the zone is chosen */
  transpose?: number;
  /** Linear, 1 by default */
  gain?: number;
  /** -1 to 1 */
  pan?: number;
  mute?: boolean;
}

/** Seconds, except sustain (0 to 1) */
export interface Env {
  attack: number;
  decay: number;
  sustain: number;
  release: number;
}

export type OscName = 'osc1' | 'osc2' | 'osc3';
export type OpName = 'op1' | 'op2' | 'op3' | 'op4';
export type LfoName = 'lfo1' | 'lfo2';

/** The amp envelope, the patch's output level, and how much velocity changes it */
export interface Amp extends Env {
  level: number;
  /** 0 ignores velocity; 1 uses its full range. 0.5 by default */
  velocity?: number;
}

/** What every patch type has: polyphony, glide, drift and two LFOs */
interface Voicing {
  /** Polyphony; 1 is mono. 8 by default */
  voices?: number;
  /** Seconds of portamento between overlapping notes (mono only) */
  glide?: number;
  /** Cents of slow, seeded pitch wander per voice, for an analog feel */
  drift?: number;
  lfo1?: Lfo;
  lfo2?: Lfo;
}

/** Oscillators through a filter and an amp: the analog sound */
export interface SubtractivePatch extends Voicing {
  type: 'subtractive';
  osc1: Osc;
  osc2?: Osc;
  osc3?: Osc;
  filter: Filter;
  amp: Amp;
}

/**
 * Frequency modulation: up to four sine operators, wired by an algorithm
 * (see `FM_ALGORITHMS`). Carriers are heard; modulators bend the pitch of
 * the operators they feed, which adds overtones. Bells, electric pianos,
 * glassy and metallic tones.
 */
export interface FmPatch extends Voicing {
  type: 'fm';
  /** 1 to 8 */
  algorithm: number;
  op1: FmOp;
  op2?: FmOp;
  op3?: FmOp;
  op4?: FmOp;
  /** Optional; most FM sounds don't need one */
  filter?: Filter;
  /** The carriers' envelopes shape the sound; this is only the output level */
  amp: { level: number };
}

export type OpWave = 'sine' | 'triangle' | 'saw' | 'square';

export interface FmOp {
  /** Its frequency as a multiple of the note's: 1 is the note, 2 an octave up, 3.5 inharmonic */
  ratio: number;
  /** Cents */
  detune?: number;
  /**
   * A carrier's output level (0 to 1), or a modulator's index: how far it
   * bends the operators it feeds, in multiples of its own frequency (0 to
   * about 10). The envelope runs from 0 up to this and back.
   */
  level: number;
  /** 'sine' by default */
  wave?: OpWave;
  env: Env;
  /** 0 ignores velocity; 1 uses its full range. On a modulator, velocity makes it brighter. 0 by default */
  velocity?: number;
  /**
   * How the level changes with pitch: multiplied by 2^(keyScale × octaves
   * above middle C). −1 halves it each octave up, as on acoustic bells and
   * pianos, whose high notes have fewer overtones. 0 by default
   */
  keyScale?: number;
}

/**
 * A wavetable: frames of harmonics, drawn in the editor, which the
 * oscillator morphs between. Through a filter and an amp, as subtractive.
 */
export interface WavetablePatch extends Voicing {
  type: 'wavetable';
  table: Wavetable;
  osc1: TableOsc;
  /** Optional */
  filter?: Filter;
  amp: Amp;
}

export interface Wavetable {
  /**
   * 1 to 8 frames. Each is the levels of harmonics 1, 2, 3..., 0 to 1, up to
   * 64 of them. Each frame is played at the same loudness.
   */
  frames: number[][];
  /** 0 is the first frame, 1 the last; in between blends the two nearest */
  position: number;
  /** Moves the position over each note, by `amount` (−1 to 1) at the envelope's peak */
  env?: Env & { amount: number };
}

/** The wavetable's oscillator: pitch, level and unison, as a subtractive oscillator */
export interface TableOsc {
  level: number;
  octave?: number;
  semi?: number;
  /** Cents */
  detune?: number;
  unison?: Unison;
}

export interface Filter {
  type: 'lowpass' | 'highpass' | 'bandpass';
  /** dB per octave; 12 by default */
  slope?: 12 | 24;
  /** Hz at middle C (key 60), before the envelope and velocity */
  cutoff: number;
  /** Q; 0.7 by default */
  resonance?: number;
  /** 0 to 1; at 1 the cutoff follows the pitch exactly. 0 by default */
  keyTrack?: number;
  /** Octaves added to the cutoff at full velocity */
  velocity?: number;
  /** Amount in octaves; negative closes the filter */
  env?: Env & { amount: number };
}

export type Wave = 'saw' | 'square' | 'pulse' | 'triangle' | 'sine' | 'noise';

export interface Osc {
  wave: Wave;
  level: number;
  octave?: number;
  semi?: number;
  /** Cents */
  detune?: number;
  /** Pulse width, 0 to 1 (0.5 is square); pulse only */
  width?: number;
  unison?: Unison;
}

/**
 * Stacked copies of an oscillator, like Thor's multi-oscillator or a
 * supersaw. Each copy sits in a slot from the left to the right of the
 * stereo field (`spread`) and is detuned by its slot (`detune`); the mode
 * says how:
 *
 * - even: evenly from −detune/2 to +detune/2 (the default);
 * - random: each copy moved by a seeded random amount within its slot,
 *   fresh for every note, so the beating never repeats exactly;
 * - octaves: copies an octave apart (0, +12, −12, +24, −24, then again),
 *   each also detuned by its slot;
 * - fifths: a power chord (0, +7, +12, −12, +19, then again), each also
 *   detuned by its slot.
 */
export type UnisonMode = 'even' | 'random' | 'octaves' | 'fifths';

export interface Unison {
  voices: number;
  /** Total spread in cents */
  detune: number;
  /** Stereo spread, 0 to 1 */
  spread: number;
  /** 'even' by default */
  mode?: UnisonMode;
  /**
   * The level of the outer copies against the centre one(s), 0 to 1: at 0
   * only the centre is heard, at 1 every copy is equal (the default). The
   * total loudness stays about the same.
   */
  blend?: number;
}

export type LfoWave = 'sine' | 'triangle' | 'saw' | 'square' | 'random';

export type LfoTarget =
  | 'pitch'
  | 'cutoff'
  | 'resonance'
  | 'amp'
  | 'pan'
  | 'osc1.width'
  | 'osc2.width'
  | 'osc3.width'
  | 'osc1.level'
  | 'osc2.level'
  | 'osc3.level'
  | 'op1.level'
  | 'op2.level'
  | 'op3.level'
  | 'op4.level'
  | 'position';

export interface Lfo {
  /** 'random' is a smooth, seeded wander */
  wave: LfoWave;
  rate: Rate;
  /** free: one LFO per track, shared by all its voices (default); note: restarts with each note */
  mode?: 'free' | 'note';
  /** note mode: seconds before the LFO starts */
  delay?: number;
  /** note mode: seconds to fade in, after the delay */
  fade?: number;
  /**
   * Targets and amounts: pitch in cents, cutoff in octaves, resonance in Q,
   * amp, pan, widths and levels 0 to 1, operator levels in their own units
   * (an index, for modulators), and wavetable position 0 to 1
   */
  to: [target: LfoTarget, amount: number][];
}

// ---- effects ----------------------------------------------------------

export type FxNode = BusFx | DelayFx | ReverbFx | ChorusFx | FilterFx | EqFx | DriveFx | CompressorFx | PhaserFx;

export type FxType = FxNode['type'];

export interface BusFx {
  type: 'bus';
  gain?: number;
}

export interface DelayFx {
  type: 'delay';
  time: Duration;
  /** 0 to about 0.95 */
  feedback: number;
  pingPong?: boolean;
  /** Low-pass in the feedback path, Hz */
  tone?: number;
  /** High-pass in the feedback path, Hz */
  lowCut?: number;
  /** Tape-style time modulation: depth in milliseconds */
  wow?: { rate: Rate; depth: number };
  /** 0 is dry only, 1 is wet only (for sends). 1 by default */
  mix?: number;
}

export interface ReverbFx {
  type: 'reverb';
  /** Seconds to fall by 60 dB */
  decay: number;
  /** 0 to 1: early-reflection density and stereo width. 0.5 by default */
  size?: number;
  /** 0 to 1: how much faster the highs die away. 0.5 by default */
  damping?: number;
  preDelay?: Duration;
  /** High-pass before the reverb, Hz */
  lowCut?: number;
  /** 1 by default */
  mix?: number;
}

export interface ChorusFx {
  type: 'chorus';
  rate: Rate;
  /** Milliseconds of delay modulation */
  depth: number;
  /** Base delay in milliseconds; 12 by default */
  delay?: number;
  /** Delay lines, spread across the stereo field; 3 by default */
  voices?: number;
  /** 0.5 by default */
  mix?: number;
}

/** A filter, with an optional LFO on the cutoff: the slow analog sweep */
export interface FilterFx {
  type: 'filter';
  mode: 'lowpass' | 'highpass' | 'bandpass';
  /** dB per octave; 12 by default */
  slope?: 12 | 24;
  /** Hz */
  cutoff: number;
  /** Q; 0.7 by default */
  resonance?: number;
  /** Sweeps the cutoff: depth in octaves either side */
  lfo?: { wave?: 'sine' | 'triangle'; rate: Rate; depth: number };
  /** 1 by default */
  mix?: number;
}

/**
 * Three bands: low and high shelves, and a bell in the middle, with gains in
 * dB; and optional low and high cuts at the ends, for taking out rumble or
 * fizz. Each cut is off unless it's set.
 */
export interface EqFx {
  type: 'eq';
  /** High-pass, Hz */
  lowCut?: number;
  /** Low-pass, Hz */
  highCut?: number;
  /** The cuts' dB per octave; 12 by default */
  slope?: 12 | 24;
  low?: number;
  /** Hz; 200 by default */
  lowFreq?: number;
  mid?: number;
  /** Hz; 1000 by default */
  midFreq?: number;
  /** 0.8 by default */
  midQ?: number;
  high?: number;
  /** Hz; 5000 by default */
  highFreq?: number;
}

/** Soft saturation, like an overdriven tape or valve stage */
export interface DriveFx {
  type: 'drive';
  /** Input gain into the saturation, 1 (clean) to 50 */
  drive: number;
  /** Low-pass after the saturation, Hz; 12000 by default */
  tone?: number;
  /** Output level; 1 by default */
  level?: number;
  /** 1 by default */
  mix?: number;
}

/** The built-in compressor */
export interface CompressorFx {
  type: 'compressor';
  /** dBFS */
  threshold: number;
  ratio: number;
  /** Seconds; 0.01 by default */
  attack?: number;
  /** Seconds; 0.25 by default */
  release?: number;
  /** dB; 6 by default */
  knee?: number;
  /** Linear make-up gain; 1 by default */
  gain?: number;
}

/** All-pass stages swept by an LFO, with feedback */
export interface PhaserFx {
  type: 'phaser';
  rate: Rate;
  /** 0 to 1: how far the sweep goes (up to two octaves either side) */
  depth: number;
  /** Centre of the sweep, Hz; 800 by default */
  frequency?: number;
  /** 2, 4, 6 or 8; 4 by default */
  stages?: number;
  /** 0 to 0.9; 0.3 by default */
  feedback?: number;
  /** 0.5 by default */
  mix?: number;
}

/** The current format version */
export const SONG_VERSION = 1;
