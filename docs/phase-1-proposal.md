# Phase 1 proposal: song runtime and format

Status: **agreed, with chorus pulled into phase 1, and built** (2026-12-12). See the README for what was built and its known limitations. The format below is the agreed sketch; the source of truth is now `packages/song-runtime/src/format/types.ts`, which adds `ChorusFx` and `Master`.

## 1. Project layout

This is a monorepo with npm workspaces. It holds two publishable packages and one private package for tools.

```
nanodaw/
  package.json                 workspaces, shared scripts (test, build, render, convert)
  tsconfig.base.json           strict TS, ES2022, DOM lib
  vitest.config.ts             two projects: "node" (pure logic) and "browser" (real Chrome)
  packages/
    song-runtime/              @basementuniverse/song-runtime: published, zero dependencies
      src/
        index.ts               public API
        format/                types.ts, validate.ts, migrate.ts, note-value.ts ("1/8." → beats)
        time/                  tempo-map.ts (tick ⇄ seconds), automation.ts (curves → AudioParam events)
        synth/                 subtractive.ts, oscillators.ts (pulse/PWM, noise, unison), envelope.ts, lfo.ts
        fx/                    delay.ts, reverb.ts (seeded generated IR), bus.ts, master.ts
        graph/                 build.ts (tracks + nodes + edges → Web Audio), checks for cycles
        engine/                SongPlayer.ts (live), render.ts (offline, chunked), scheduler.ts
        util/                  random.ts (seeded PRNG), math.ts
      test/
      playground/              tiny Vite page: load a song JSON and play it live in Chrome
    song-tools/                private: Node CLIs and converters (never shipped to games)
      src/
        convert-game-score.ts  game score + arrangement → Song
        starter-patches.ts     the game's 8 instruments rebuilt as patches
        cli/convert.ts, cli/render.ts, wav.ts
      fixtures/portal-arrangements.json   the 4 arrangements from portal-game score.ts, copied once
    daw/                       @basementuniverse/mini-daw: Vite app, from phase 2 on (empty in phase 1)
  songs/                       converted and example songs (*.song.json)
  out/                         rendered WAVs (gitignored)
  docs/
```

Games install `@basementuniverse/song-runtime` from npm, or use `npm link`/`file:` while developing. The DAW depends on it through the workspace.

## 2. Song format v1

### Types

```ts
// ---- primitives -------------------------------------------------------
export type Tick = number;                         // integer; song.ppq ticks per quarter note
/** A note value: "1/4", "1/8." (dotted), "1/8t" (triplet), "2/1" (two whole notes) */
export type NoteValue = `${number}/${number}${'' | '.' | 't'}`;
export type Duration = number | NoteValue;         // number = seconds, string = tempo-synced
export type Rate = number | NoteValue;             // number = Hz, string = length of one cycle
export type Curve = 'lin' | 'exp' | 'step';        // how a value moves from the previous point to this one

export type Note = [tick: Tick, length: Tick, key: number, velocity: number];   // key and velocity 0–127, as MIDI
export type TempoPoint = [tick: Tick, bpm: number, curve?: 'step' | 'lin'];     // 'lin' ramps from the previous point
export type MeterPoint = [tick: Tick, beats: number, unit: number];
export type AutoPoint = [tick: Tick, value: number, curve?: Curve];

// ---- song -------------------------------------------------------------
export interface Song {
  version: 1;
  title: string;
  composer?: string;
  source?: string;                  // provenance and licence
  seed?: number;                    // all generated randomness (IRs, drift, phases) comes from this
  ppq: number;
  tempo: TempoPoint[];
  meter: MeterPoint[];
  end?: Tick;                       // defaults to the end of the last note
  loop?: [Tick, Tick];
  markers?: { tick: Tick; name: string }[];   // a game jumps to them by name, so keep names unique
  patches: Record<string, Patch>;
  tracks: Track[];
  nodes: Record<string, FxNode>;    // buses and effects
  edges: Edge[];                    // routing between tracks, nodes and "master"
  master?: { gain?: number; limiter?: boolean };
  automation?: Record<string, AutoPoint[]>;   // target path → points (see below)
  ui?: unknown;                     // editor state (node positions, zoom, solo); runtime ignores it
}

export interface Track {
  id: string;            // unique across tracks and nodes; used in edges and automation paths
  name: string;
  patch: string;         // key into song.patches
  layer?: string;        // stem group the game can fade, e.g. "melody", "bass"
  gain?: number;         // linear, default 1 (the DAW shows dB)
  pan?: number;          // -1 to 1
  transpose?: number;    // semitones
  mute?: boolean;
  notes: Note[];
}

/** [from, to, gain]: from a track or node, to a node or "master". Post-fader. */
export type Edge = [from: string, to: string, gain?: number];

// ---- patches ----------------------------------------------------------
export type Patch = SubtractivePatch | FmPatch | WavetablePatch;   // FM and wavetable since phase 8

export interface Env { attack: number; decay: number; sustain: number; release: number }  // seconds; sustain 0–1

export interface SubtractivePatch {
  type: 'subtractive';
  voices?: number;                  // polyphony; 1 = mono. Default 8
  glide?: number;                   // seconds of portamento (mono legato)
  osc1: Osc; osc2?: Osc; osc3?: Osc;
  filter: {
    type: 'lowpass' | 'highpass' | 'bandpass';
    slope?: 12 | 24;
    cutoff: number;                 // Hz at middle C (key 60), before envelope and velocity
    resonance?: number;             // Q
    keyTrack?: number;              // 0–1; 1 = cutoff follows pitch exactly
    velocity?: number;              // octaves added at full velocity
    env?: Env & { amount: number }; // amount in octaves (negative closes)
  };
  amp: Env & { level: number; velocity?: number };   // velocity: 0 = ignore, 1 = full range
  lfo1?: Lfo; lfo2?: Lfo;
  drift?: number;                   // cents of slow, seeded pitch wander per voice
}

export interface Osc {
  wave: 'saw' | 'square' | 'pulse' | 'triangle' | 'sine' | 'noise';
  level: number;
  octave?: number; semi?: number; detune?: number;   // detune in cents
  width?: number;                   // pulse width 0–1 (PWM target "osc1.width")
  unison?: { voices: number; detune: number; spread: number };   // cents of spread, stereo 0–1
}

// Phase 8. Both share voices, glide, drift and lfo1/lfo2 with the subtractive patch.
// `Filter` is the subtractive patch's `filter` above, and `Unison` an `Osc`'s `unison`.
export interface FmPatch {
  type: 'fm';
  algorithm: number;                // 1–8: how the operators are wired (FM_ALGORITHMS)
  op1: FmOp; op2?: FmOp; op3?: FmOp; op4?: FmOp;
  filter?: Filter;                  // optional
  amp: { level: number };           // no amp envelope: the carriers' envelopes shape the sound
}

export interface FmOp {
  ratio: number;                    // × the note's frequency; automatable ("v1.op2.ratio")
  detune?: number;                  // cents
  level: number;                    // carrier: output level 0–1; modulator: index (deviation ÷ its frequency)
  wave?: 'sine' | 'triangle' | 'saw' | 'square';
  env: Env;
  velocity?: number;                // 0–1, default 0
  keyScale?: number;                // level × 2^(keyScale × octaves above middle C)
}

export interface WavetablePatch {
  type: 'wavetable';
  table: {
    frames: number[][];             // 1–8 frames of harmonic levels 0–1 (up to 64), each played at a peak of 1
    position: number;               // 0–1 across the frames; automatable ("v1.table.position")
    env?: Env & { amount: number }; // moves the position per note, amount −1 to 1
  };
  osc1: { level: number; octave?: number; semi?: number; detune?: number; unison?: Unison };
  filter?: Filter;                  // optional
  amp: Env & { level: number; velocity?: number };
}

export interface Lfo {
  wave: 'sine' | 'triangle' | 'saw' | 'square' | 'random';   // random = smooth, seeded
  rate: Rate;
  mode?: 'free' | 'note';           // free: one shared LFO per track (default); note: restarts per note
  delay?: number; fade?: number;    // note mode: wait, then fade in (vibrato that grows)
  to: [target: LfoTarget, amount: number][];
}
export type LfoTarget = 'pitch' | 'cutoff' | 'resonance' | 'amp' | 'pan'
  | 'osc1.width' | 'osc2.width' | 'osc3.width' | 'osc1.level' | 'osc2.level' | 'osc3.level'
  | 'op1.level' | 'op2.level' | 'op3.level' | 'op4.level' | 'position';
// amounts: pitch in cents, cutoff in octaves, amp and pan and levels 0–1, resonance in Q,
// operator levels in their own units (an index, for modulators), position 0–1

// ---- effects (phase 1: bus, delay, reverb) -----------------------------
export type FxNode =
  | { type: 'bus'; gain?: number }
  | { type: 'delay'; time: Duration; feedback: number; pingPong?: boolean;
      tone?: number;                // low-pass in the feedback path, Hz
      lowCut?: number;              // high-pass in the feedback path, Hz
      wow?: { rate: Rate; depth: number };   // depth in ms of time modulation
      mix?: number }                // 1 = wet only (for sends), default 1
  | { type: 'reverb'; decay: number;         // seconds to −60 dB
      size?: number;                // 0–1: early-reflection density and stereo width
      damping?: number;             // 0–1: how fast the highs die away
      preDelay?: Duration; lowCut?: number; mix?: number };
```

### Automation paths

Automation lives at song level, keyed by a target path, because buses and edges need lanes too.

| Path | Meaning |
| --- | --- |
| `v1.filter.cutoff`, `v1.osc2.detune`, `v1.lfo1.rate`, `v1.op2.level`, `v1.op3.ratio`, `v1.table.position` | a patch parameter on track `v1`'s instance of its patch |
| `v1.gain`, `v1.pan` | track channel |
| `delay.feedback`, `reverb.mix` | an effect node parameter |
| `v1>reverb` | an edge's gain (a send level) |

A lane overrides the patch's value for the whole song. Before its first point, it holds the first value.

Most parameters move continuously, because they map to an `AudioParam`: cutoff, resonance, levels, detune, LFO rate and amounts, pan, sends and effect levels. Parameters that don't, such as envelope times and unison voice counts, are read at each note-on.

### Example (Brandenburg 6, abridged)

```jsonc
{
  "version": 1,
  "title": "Brandenburg Concerto No. 6, first movement",
  "composer": "J. S. Bach, BWV 1051",
  "source": "Transcribed from the Bach-Gesellschaft edition, vol. 19 (1871); public domain",
  "seed": 1051,
  "ppq": 384,
  "tempo": [[0, 96]],
  "meter": [[0, 2, 2]],
  "markers": [{ "tick": 0, "name": "A" }],
  "patches": {
    "warm-lead": {
      "type": "subtractive",
      "osc1": { "wave": "saw", "level": 0.5, "detune": -7 },
      "osc2": { "wave": "saw", "level": 0.5, "detune": 7 },
      "filter": { "type": "lowpass", "cutoff": 900, "resonance": 1.2, "keyTrack": 1, "velocity": 0.5,
                  "env": { "amount": 1.5, "attack": 0.02, "decay": 0.3, "sustain": 0.3, "release": 0.3 } },
      "amp": { "attack": 0.03, "decay": 0.3, "sustain": 0.7, "release": 0.35, "level": 0.5, "velocity": 0.5 },
      "lfo1": { "wave": "sine", "rate": 5.2, "mode": "note", "delay": 0.25, "fade": 0.4, "to": [["pitch", 9]] },
      "lfo2": { "wave": "triangle", "rate": "2/1", "to": [["cutoff", 0.25]] },
      "drift": 3
    }
  },
  "tracks": [
    { "id": "v1", "name": "Viola 1", "patch": "warm-lead", "layer": "melody", "gain": 0.7, "pan": -0.35,
      "notes": [[0, 96, 70, 80], [96, 96, 69, 80], [192, 288, 70, 80]] }
  ],
  "nodes": {
    "delay":  { "type": "delay", "time": "1/8.", "feedback": 0.35, "pingPong": true, "tone": 2600,
                "wow": { "rate": 0.3, "depth": 1.5 } },
    "reverb": { "type": "reverb", "decay": 3.8, "size": 0.8, "damping": 0.6, "preDelay": 0.02 }
  },
  "edges": [["v1", "master"], ["v1", "delay", 0.2], ["v1", "reverb", 0.4],
            ["delay", "master", 0.5], ["reverb", "master"]],
  "master": { "gain": 0.9, "limiter": true },
  "automation": { "v1.filter.cutoff": [[0, 600], [24576, 1800, "exp"]] }
}
```

## 3. Runtime API (sketch)

```ts
const player = new SongPlayer(ctx, { destination: ctx.destination });
player.load(song);                    // builds the graph and generates IRs (seeded)
player.play({ from: 0 });             // live: lookahead scheduler
player.seek(tick); player.stop();
player.setLoop([start, end] | null);
player.setLayer('melody', 0.2, { fade: 2 });   // for reactive music
player.jump('B', { at: 'bar' });      // phase 9: to a marker, seamlessly, on the next bar line
player.position;                      // current tick
player.noteOn(trackId, key, velocity); player.noteOff(trackId, key);   // live keyboard (Launchkey)
player.update(song);                  // DAW edits: rebuild only what changed (phase 2+)

const buffer = await renderSong(song, { sampleRate: 48000, from, to, tail: 4 });  // OfflineAudioContext
```

The voice is built around note-on and note-off from the start, not a fixed (start, length) pair. That way the Launchkey can play the same voices later without a rewrite.

## 4. Where I'd change the notes

1. **Routing is a graph (`nodes` plus `edges`), not per-track `effects`, `sends` and `buses`.** The DAW's UI will be a node graph. The edges map one to one onto graph-builder's edges, and a chain of inserts is simply nodes in series. Building it costs the runtime very little. Cycles are refused; feedback stays inside the devices that need it, such as the delay.
2. **Automation sits at song level, keyed by a path.** Lanes then cover buses and send levels too, not only tracks.
3. **Patches use fixed slots** (`osc1`–`osc3`, `lfo1`, `lfo2`) instead of arrays, so paths like `lfo1.rate` stay stable when the UI reorders things.
4. **No zod.** The runtime must stay dependency-free, so it gets the TS types plus a small hand-written `validate()` and `migrate()`. A JSON Schema can be generated from the types later, for editor autocomplete.
5. **The WAV render runs in your installed Chrome, headless,** through `playwright-core`; `OfflineAudioContext` doesn't exist in Node. A Node implementation (`node-web-audio-api`) would be lighter, but it's a different engine: its filters and convolver differ slightly from Chrome's. That would undo "what I hear is what the game plays". The audio tests run in Chrome too, through Vitest's browser mode. Pure logic tests, such as the tempo map, automation and format, run in Node.
6. **Sidechain ducking (later):** `DynamicsCompressorNode` has no sidechain input. Because every note is known in advance, the runtime can schedule ducking instead: a gain dip on the target at each note of the key track. It's deterministic, and it needs no worklet.
7. **The converter needs the arrangements as well as the score JSON.** Instruments, gains, BPM and sections live in `score.ts`, so I'll copy the four arrangements into a JSON fixture once. Repeats (`sections`) are unfolded into plain notes. The generated harmony pad is baked into a real "Pad" track, so the song file holds every note it plays.
8. **The bell is FM,** and FM is phase 8. Until then the converter gives it a subtractive stand-in, so Ave Maria and Brandenburg 2 won't sound quite right. Brandenburg 6 doesn't use the bell. (Done in phase 8: the bell is now the game's two-operator FM patch.)
9. **Suggestion: pull chorus into phase 1.** It's small: two modulated delay lines. Strings and pads without it are the most "MIDI" thing left in the Brandenburg 6 render.

### Where the less "MIDI" sound comes from in phase 1

- Filter envelopes, key tracking and velocity-to-cutoff. All modulation drives the biquad's `detune`, so it moves in octaves, as on an analog synth.
- Free-running LFOs shared per track: one slow movement across all voices, not one per note.
- Per-note delayed vibrato.
- Seeded analog drift and random oscillator start phase. An oscillator started a little early, silent, gives a random phase, so unison stops phasing identically on every note.
- Automation lanes.
- A delay with wow and a darkened feedback path.
- A generated reverb with damping and pre-delay.

## 5. Phase 1 plan

1. **Scaffold:** git init, workspaces, strict TS, Vite, and Vitest with the node and browser projects.
2. **Format:** the types, `validate`, `migrate`, note-value parsing and the example song. Tests: validation errors and round trips.
3. **Time:** a tempo map with steps and linear ramps (tick ⇄ seconds both ways) and bar and beat maths. Automation evaluation, plus conversion to `AudioParam` events, scheduled in windows so it works with loops and seeking. Tests for both.
4. **Subtractive voice:** oscillators (saw, square, pulse with PWM, triangle, sine, seeded noise), unison, two LFOs (free and note), 12/24 dB filter with envelope and key tracking, amp ADSR, mono with glide, drift and random phase.
5. **Graph and effects:**
   - track channels (gain, pan, layer gain) and edges;
   - a bus;
   - a tempo-synced ping-pong delay (tone, low cut, wow);
   - a reverb with a seeded generated IR (decay, size, damping, pre-delay);
   - a master with an optional limiter;
   - chorus, if you agree.
6. **Scheduler:**
   - live playback: lookahead, seek, loop, layer fades and voice clean-up;
   - offline rendering in chunks, with suspend and resume, so long songs keep a small graph.
   - Browser tests: render short songs and check for silence, clipping, NaN, clicks (sample-step spikes) and determinism (two renders must be identical).
7. **Converter:**
   - the 8 starter patches rebuilt from `instruments.ts`;
   - all four game pieces converted into `songs/`.
8. **Render CLI:** `npm run render -- songs/brandenburg-6-allegro.song.json` writes `out/brandenburg-6-allegro.wav` and prints its peak and loudness.
9. **Playground page:** load a song and play it live in Chrome, to check the live scheduler against the WAV.

**Done when:** Brandenburg 6 renders to WAV through the new runtime; the tests pass; and the runtime builds to a small, dependency-free ESM bundle. The target is under about 20 KB gzipped; I'll measure it.

I can check levels, clipping, clicks and spectra, but I can't listen. The patch voicing will need your ears, and a round of tuning after you hear the first render.
