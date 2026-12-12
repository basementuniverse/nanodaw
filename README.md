# minidaw

A small browser DAW for making synth music for browser games, and the song runtime that plays its songs. The runtime is shared: the DAW and the games use the same player, so what you hear while editing is what the game plays.

Phase 1 (runtime and format) and phase 2 (the DAW shell) are built. Design notes and the phase list are in [docs/mini-daw-notes.md](docs/mini-daw-notes.md); the format is described in [docs/phase-1-proposal.md](docs/phase-1-proposal.md).

## Packages

| Package | What it is |
| --- | --- |
| [`packages/song-runtime`](packages/song-runtime) | `@basementuniverse/song-runtime`. It loads a song file and plays it with Web Audio, live or offline. It has no dependencies and is about 14 KB minified and gzipped. Games install this. |
| [`packages/song-tools`](packages/song-tools) | Private Node tools: the converter from the Portal game's music and the WAV renderer. |
| [`packages/daw`](packages/daw) | `@basementuniverse/mini-daw`, the DAW: a Vite app in plain TypeScript. |

## Commands

```bash
npm install
npm test                 # unit tests in Node, audio tests in your installed Chrome
npm run typecheck
npm run daw              # http://localhost:5181: the DAW
npm run build            # builds packages/song-runtime/dist and packages/daw/dist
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

## The DAW (phase 2)

Open it with `npm run daw`. It starts with your last session, or with Brandenburg 6.

- **Song menu:** new, open, save, save as, download a copy, and the demo songs from `songs/`. In Chrome, Save writes back to the file you opened, and it still knows that file after a reload. You can also drop a `.song.json` anywhere on the window. The open song is kept in the browser as you work, so a reload loses nothing.
- **Transport:**
  - play, stop and go to start;
  - loop: drag in a ruler to set the range;
  - follow the playhead;
  - a position display (bar.beat.sixteenth and time);
  - tempo: changing it scales the whole tempo map;
  - master level, with a peak meter.
- **Tracks:** each row has the name (double-click to rename), patch, layer, mute, solo, level and pan. Ctrl+click S solos only that track; Alt+click the colour bar to hear the patch.
- **Arrangement:** every track's notes along the timeline. Click a row to select the track; double-click to look at that place in the piano roll.
- **Piano roll** (read-only until phase 5):
  - notes for the selected track, with the other tracks faintly behind, and a velocity lane;
  - hover a note for its pitch, position, length and velocity;
  - click a note or a key to hear it.
- **Routing:** tracks, effects and master as a graph (with [graph-builder](https://github.com/basementuniverse/graph-builder)), with each track's sends listed on it. Hover an edge for its level. You can move nodes, and their positions are saved in the song's `ui` field. Adding effects and rewiring come in phase 6.
- **Undo and redo** cover every change to the song. A fader drag is one step.
- **Shortcuts:**

  | Key | Action |
  | --- | --- |
  | Space | Play or stop |
  | Enter | Go to start |
  | L | Loop |
  | F | Follow |
  | G | Show other tracks in the piano roll |
  | M, S | Mute or solo the selected track |
  | ↑ / ↓ | Select a track |
  | Ctrl+Z, Ctrl+Shift+Z | Undo, redo |
  | Ctrl+S, Ctrl+Shift+S | Save, save as |
  | Ctrl+O | Open |

  In the views, Ctrl+wheel zooms time, Shift+wheel scrolls sideways, and Alt+wheel zooms the piano roll's keys.

Edits go to the runtime through `SongPlayer.update(song)`. Levels, pans, mutes, sends and notes change in place while the song plays. Other edits, such as patch, effect, routing or tempo changes, rebuild the song and carry on from the same place.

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
- `stringifySong(song)` writes song JSON that's easy to read and diff.
- `player.update(song)` applies an edited song while it plays; `player.setSolo(ids)` solos tracks.
- `player.position` is the position you hear, allowing for output latency, so it can drive visuals.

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

## Known limitations

- **Bell:** the Portal game's bell was FM. Until the FM voice (phase 8) it's a subtractive stand-in, so Ave Maria and Brandenburg 2 won't sound quite like the game.
- **CPU:** Brandenburg 6 renders at about 6× real time on one core. Live playback would use roughly 15% of a core; the convolution tail moves to a background thread live, so slightly less in practice. Most of the cost is per-node overhead in the voices. The planned fix fits the patch-editor phase: parameters with no automation and no LFO get fixed values on each voice instead of a shared control signal.
- **Pan LFOs:** a per-note (`mode: 'note'`) pan LFO is ignored. Pan LFOs are track-wide.
- **Automating synced values:** automating a tempo-synced value (`delay.time`, `lfo1.rate`) takes seconds or Hz and overrides the sync.
- **Render repeatability:** two renders of the same song match to within about 1e-5 (−100 dB), not exactly. That's Chrome's convolver and compressor; everything the runtime randomises is seeded.
- **Limiter:** Chrome's `DynamicsCompressorNode` adds its own make-up gain, so the limiter removes it again and catches overshoot with a soft clipper.
- **Rebuilds:** an edit that rebuilds the song while it plays (a patch change, for example) cuts reverb and delay tails. The old build fades out over about 30 ms, so there's no click.
- **graph-builder:** version 1.7's ESM build exports only the `GraphBuilder` class, not the enums its types declare (`PortType`, `PortSide` and so on). The DAW uses their string values instead. Only one graph-builder can run on a page, because of how its input manager works.
