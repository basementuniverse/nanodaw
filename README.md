# minidaw

A small browser DAW for making synth music for browser games, and the song runtime that plays its songs. The runtime is shared: the DAW and the games use the same player, so what you hear while editing is what the game plays.

Phase 1 (runtime and format) is built. The DAW itself starts in phase 2. Design notes are in [docs/mini-daw-notes.md](docs/mini-daw-notes.md); the format and plan are in [docs/phase-1-proposal.md](docs/phase-1-proposal.md).

## Packages

| Package | What it is |
| --- | --- |
| [`packages/song-runtime`](packages/song-runtime) | `@basementuniverse/song-runtime`. It loads a song file and plays it with Web Audio, live or offline. It has no dependencies and is about 12 KB minified and gzipped. Games install this. |
| [`packages/song-tools`](packages/song-tools) | Private Node tools: the converter from the Portal game's music and the WAV renderer. |
| `packages/daw` | The DAW app (phase 2). |

## Commands

```bash
npm install
npm test                 # unit tests in Node, audio tests in your installed Chrome
npm run typecheck
npm run build            # builds packages/song-runtime/dist
npm run convert          # the Portal game's four pieces → songs/*.song.json
npm run render -- songs/brandenburg-6-allegro.song.json   # → out/brandenburg-6-allegro.wav
npm run playground       # http://localhost:5180: play songs live, mute tracks, fade layers, play notes from the keyboard
```

`render` options:
- `--from` and `--to` (in ticks);
- `--tail` (seconds, default 4);
- `--rate` (default 48000);
- `--bits 16|24` (default 24);
- `--out`.

It prints the peak, the RMS, the loudest 400 ms and the largest sample-to-sample step.

## Using the runtime in a game

```ts
import { SongPlayer } from '@basementuniverse/song-runtime';

const player = new SongPlayer(new AudioContext());
player.load(await (await fetch('music/brandenburg-6-allegro.song.json')).json());
player.play();
player.setLayer('melody', 0, { fade: 4 });   // fade a stem out, for reactive music
player.onEnd = () => { /* next piece */ };
```

Other entry points:
- `renderSong(song, options)` renders to an `AudioBuffer` in an `OfflineAudioContext`.
- `validateSong(song)` returns every problem it finds without throwing.
- `parseSong(json)` migrates and validates the song, and throws a `SongError` if it's invalid.

## How it works

- **Format** (`src/format`): the types are the source of truth. `validateSong` checks shapes, references and routing loops, and `migrateSong` is where future version steps go.
- **Time** (`src/time`):
  - a tempo map with steps and linear ramps, exact in both directions;
  - automation lanes (`lin`, `exp`, `step`), written to `AudioParam`s a window at a time. Each ramp is in place before it starts moving.
- **Synth** (`src/synth/subtractive.ts`):
  - up to three oscillators: saw, square, band-limited pulse with PWM, triangle, sine, or seeded noise, each with unison;
  - a 12 or 24 dB filter with an envelope, key tracking and velocity;
  - an amp ADSR, mono legato with glide, and two LFOs (free per track or restarting per note);
  - seeded drift and random start phase.
  - Every continuous parameter is a control signal shared by all of a track's voices, so automation moves notes that are already sounding too.
- **Effects** (`src/fx`):
  - a tempo-synced ping-pong delay with tone, low cut and wow;
  - a reverb with a generated, seeded impulse response (decay, size, damping, pre-delay);
  - an ensemble chorus and a bus;
  - a master limiter.
- **Graph** (`src/graph/build.ts`): tracks, effect nodes and edges become Web Audio nodes. Edges are post-fader and post-layer.
- **Scheduler** (`src/engine/scheduler.ts`): notes, automation and tempo-synced values are scheduled in windows. Live playback runs it from a timer and widens the lookahead when a background tab throttles timers. Offline rendering runs it between `suspend()` calls.

## Known limitations (phase 1)

- **Bell:** the Portal game's bell was FM. Until the FM voice (phase 8) it's a subtractive stand-in, so Ave Maria and Brandenburg 2 won't sound quite like the game.
- **CPU:** Brandenburg 6 renders at about 6× real time on one core. Live playback would use roughly 15% of a core; the convolution tail moves to a background thread live, so slightly less in practice. Most of the cost is per-node overhead in the voices. The planned fix fits the patch-editor phase: parameters with no automation and no LFO get fixed values on each voice instead of a shared control signal.
- **Pan LFOs:** a per-note (`mode: 'note'`) pan LFO is ignored. Pan LFOs are track-wide.
- **Automating synced values:** automating a tempo-synced value (`delay.time`, `lfo1.rate`) takes seconds or Hz and overrides the sync.
- **Render repeatability:** two renders of the same song match to within about 1e-5 (−100 dB), not exactly. That's Chrome's convolver and compressor; everything the runtime randomises is seeded.
- **Limiter:** Chrome's `DynamicsCompressorNode` adds its own make-up gain, so the limiter removes it again and catches overshoot with a soft clipper.
