# Mini DAW: notes and ideas

A small browser DAW for making the music in the Portal game (and later
projects). You bring in a public-domain MIDI file, trim and arrange it,
design synth patches and effects, play and record with a MIDI keyboard
(a Novation Launchkey Mini), then export a song file. The game plays
that file live on its own synth, so the music stays small, sounds the
same as in the DAW, and can react to play.

## What we learned from the Portal game's synth

The game already has a live Web Audio synth (`web/src/audio/synth/` in
portal-game):

- **Score JSON:** `{ source, ppq, tempos, meter, parts: [{ name, notes: [[tick, length, key, velocity]] }] }`.
- **Arrangement:** a separate object that maps each part to an instrument,
  with gain, pan, transpose and a delay send. It also sets an optional
  harmony pad, the reverb level and the delay time.
- **Eight fixed patches:** lead, soft, pluck, bell, pad, bass, arp and
  string. They are built from oscillators, a biquad low-pass and ADSR
  envelopes.
- **One shared effects chain:** a ping-pong delay and a convolver reverb.

The music has the right minimalism and feel, but it sounds "too MIDI":

- filters are static per note, with no sweeps over time;
- there is no modulation across the track;
- the delay is not rhythmic or animated;
- there is only one kind of synthesis.

The DAW should fix exactly that, and its output should replace the
score-plus-arrangement pair.

## The key design decision: one shared runtime

Build the playback engine as its own small TypeScript library, used by
both the DAW and the game. Call it something like `song-runtime`; it
could live in the DAW repo and be published to npm.

- It loads a song file, builds the Web Audio graph and schedules notes
  and automation.
- It plays to an `AudioContext` live, or to an `OfflineAudioContext` to
  render a WAV.
- The DAW is a UI around it: editing changes the song object, and the
  runtime plays it.
- What you hear in the DAW is then exactly what the game plays. The
  game swaps its current synth for the runtime.
- Keep the runtime free of UI and of dependencies, and keep it small:
  the game ships it.

## Song format (first sketch)

JSON with a `version` field, so it can change safely.

```jsonc
{
  "version": 1,
  "title": "Brandenburg 6, first movement",
  "source": "Bach-Gesellschaft vol. 19 (1871); public domain",
  "ppq": 480,
  "tempo": [[0, 96]],              // [tick, bpm] tempo map
  "meter": [[0, 2, 2]],            // [tick, beats, unit]
  "loop": [0, 249600],             // loop start/end in ticks (optional)
  "markers": [{ "tick": 0, "name": "A" }],   // sections, for reactive music later
  "patches": { "warm-lead": { /* synth definition, see below */ } },
  "buses": { "delay": { /* effect chain */ }, "reverb": { } },
  "tracks": [{
    "name": "Viola 1",
    "patch": "warm-lead",
    "layer": "melody",             // for fading stems in and out in the game
    "gain": 0.7, "pan": -0.35,
    "sends": { "delay": 0.2, "reverb": 0.3 },
    "effects": [ /* insert chain */ ],
    "notes": [[0, 240, 70, 96]],   // [tick, length, key, velocity]
    "automation": { "filter.cutoff": [[0, 400], [7680, 3000, "exp"]] }
  }]
}
```

Notes:

- Store notes as arrays, not objects, so the files stay small.
- Patches are data: a small, fixed set of node types with parameters. The
  runtime knows how to build each type. Avoid arbitrary graphs at first.
- Automation targets name a parameter path (`filter.cutoff`, `lfo1.rate`,
  `fx.delay.feedback`). Points are `[tick, value, curve?]`.
- Tempo-synced values (delay time, LFO rate) are written in beats, such as
  `"1/8."`, and resolved through the tempo map.
- Add a converter from the game's current score JSON, so the four existing
  pieces come across.

## Synthesis

Start with one strong subtractive voice, then add the others.

1. **Subtractive (first):**
   - 2 or 3 oscillators (saw, square or pulse, triangle, sine, noise),
     with octave, detune and level, and unison with spread.
   - A filter (LP, HP or BP, 12/24 dB) with a cutoff envelope, key
     tracking and resonance.
   - An amp ADSR, plus a glide/portamento and mono/poly mode.
2. **LFOs:** one or two per patch, free-running or tempo-synced, routed
   to cutoff, pitch, pan or amp. This is most of the "less MIDI"
   movement.
3. **FM:** 2 to 4 operators with ratios, indexes and envelopes, in a few
   fixed algorithms. Web Audio does this natively by connecting
   oscillators to `frequency`. It suits bells, electric pianos and
   glassy tones.
4. **Wavetable/additive:** `PeriodicWave` from harmonics drawn in the UI.
5. **Later:**
   - a simple sampler (one-shot or multi-sample) for textures;
   - a drum voice for very subtle percussion.

Every patch parameter should be automatable, and each knob in the UI
should be MIDI-learnable.

## Effects

Each track has an insert chain, plus shared send buses (delay and reverb)
like the game has now:

- a filter, with automation and an LFO; this is the sweeping low-pass;
- a tempo-synced delay: ping-pong, dotted and triplet times, feedback
  filtering, and wow/flutter modulation;
- reverb: a convolver with generated impulse responses (size, decay,
  damping, pre-delay), with no sample files needed;
- chorus and ensemble, which are a must for analog-style pads;
- phaser and flanger;
- saturation (waveshaper), bitcrush and sample-rate reduction;
- a compressor (built in), and ducking keyed from a track (soft
  sidechain pumping);
- a 3-band EQ (biquads);
- master: a gentle compressor or limiter.

Use plain Web Audio nodes where possible. Use an `AudioWorklet` only
where needed, for example for bitcrush or a better ladder filter.

## Editing features (MVP first)

- **MIDI import:** `@tonejs/midi` parses well. Show the tracks, and pick
  which to keep and which patch each one gets.
- **Transport:**
  - play, stop and loop a selection;
  - BPM and tempo map, metronome and count-in;
  - follow mode.
- **Arrange:**
  - set the song's start and end;
  - select a range of bars to cut, copy, delete or keep;
  - mute and solo per track.
- **Piano roll:**
  - draw, delete, move and resize notes, with snap and quantise;
  - a velocity lane, and transpose.
- **Automation lanes:** draw breakpoints, or record knob moves.
- **Undo and redo** from the start: keep edits as commands on the song
  object.
- **Save and load:** the song JSON. Use the File System Access API in
  Chrome, or download and upload files. JSONPad storage could come
  later.
- **Export:**
  - the song JSON for the game;
  - a WAV render through `OfflineAudioContext`, for previews;
  - a MIDI export.

## MIDI keyboard (Launchkey Mini)

- Use the Web MIDI API. Chrome on Ubuntu supports it; it needs a secure
  context (localhost is fine) and a permission prompt.
- The keys play the selected track's patch live. Add an "arm" button and
  record into the piano roll, with optional input quantise.
- The knobs send CCs. Use MIDI learn instead of hard-coding numbers,
  because the CC numbers differ between Launchkey Mini versions and
  modes.
- The pads (on their own channel) can trigger clips or sections, or play
  drums.
- Latency:
  - Use `latencyHint: 'interactive'` and schedule slightly ahead.
  - Show the measured output latency.
  - When recording, shift by the known latency.

## Things the game will want later

- **Layers or stems per track**, so the game can fade layers in and out
  by puzzle state, Portal 2 style.
- **Markers, loop points and transition rules**, for iMUSE-style
  section changes on the bar line.
- **A lightweight runtime:** fast to start, with no big dependencies and
  no samples, if we can avoid them.
- **Deterministic randomness**, such as humanise and a random LFO
  phase, so a song sounds the same every time.

## Tech suggestions

- TypeScript with Vite, and plain DOM or a light UI layer. Canvas for
  the piano roll and automation lanes, where DOM would get slow.
- Gordon's own libraries may help (`@basementuniverse/camera` for
  zooming and panning the piano roll, `input-manager`, `vec`). Use them
  where they fit; don't force it.
- Vitest for the runtime: scheduling, the tempo map, automation
  interpolation and format round-trips. Use offline render tests to
  check for clicks, silence and clipping.
- Keep the song format in its own module, with a JSON schema or zod
  types and a version migration function.

## Suggested phases

1. **Runtime and format:**
   - the song types, the subtractive synth, send effects and the
     scheduler;
   - render a test song to WAV;
   - convert the game's Brandenburg 6 score into it.
2. **DAW shell:**
   - load and save songs, and a transport;
   - a track list with patch, gain, pan, mute and solo;
   - a read-only piano roll.
3. **Patch editor:** a knob-panel UI for the synth and LFOs, with live
   preview from the computer keyboard and the Launchkey.
4. **MIDI import and arranging:** track picking, range select, trim,
   BPM and the loop.
5. **Piano-roll editing** and undo.
6. **Effects** and **automation lanes**, with MIDI learn.
7. **Recording** from the Launchkey.
8. **FM and wavetable voices.**
9. **Export to the game:** swap the Portal game's synth for the runtime,
   and add stems and markers for reactive music.

## Open questions for Gordon

- Which browser on Ubuntu? Chrome or Chromium has Web MIDI; Firefox
  needs more setup. Answer: Chrome
- A new repo, or a folder inside portal-game? A separate repo with the
  runtime published to npm keeps the game clean. Answer: a separate repo for the DAW, and another separate repo for the player which can easily be integrated into future games (or maybe both projects in the same repo i.e. a monorepo setup, but as separate NPM packages so I can publish the player and the DAW separately - games could then install the player package) 
- How much of Reason's look and feel do you want? For example, a rack
  of devices versus a modern panel UI. Answer: Reason, but with a graph UI with free-floating nodes connected with edges. We might be able to use https://github.com/basementuniverse/graph-builder (demo here: https://basementuniverse.github.io/graph-builder/demo.html, and the repo is cloned locally at `/home/gordon/Projects/graph-builder`, the NPM package is `@basementuniverse/graph-builder`).
- Any music to start with besides the four existing pieces? Answer: any of the MIDI files at `/home/gordon/Projects/portal-game/resources/audio/midi` can be used for testing or initial trials.
