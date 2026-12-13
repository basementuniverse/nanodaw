# minidaw

A small browser DAW for making synth music for browser games, and the song runtime that plays its songs. The runtime is shared: the DAW and the games use the same player, so what you hear while editing is what the game plays.

Phases 1 to 5 are built: the runtime and format, the DAW shell, the patch editor with live input, MIDI import with arranging, and piano-roll editing. Design notes and the phase list are in [docs/mini-daw-notes.md](docs/mini-daw-notes.md); the format is described in [docs/phase-1-proposal.md](docs/phase-1-proposal.md).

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

## The DAW

Open it with `npm run daw`. It starts with your last session, or with Brandenburg 6.

- **Song menu:** new, open, save, save as, download a copy, import MIDI, and the demo songs from `songs/`. In Chrome, Save writes back to the file you opened, and it still knows that file after a reload. You can also drop a `.song.json` or a MIDI file anywhere on the window. The open song is kept in the browser as you work, so a reload loses nothing.
- **MIDI import** (`.mid`, `.midi`, `.kar` and `.rmi`): a dialog lists the file's parts, one per track and channel, with each part's instrument, range and note count.
  - Untick parts to leave them out, rename them, and pick each one's patch. It suggests patches from the instrument and the range: low parts get bass, harps and guitars get pluck, and so on. Drum parts start unticked, since there's no drum voice yet.
  - **Into:** a new song (with its own title), or this song from a bar you choose. Parts added to this song can use its patches, and they're routed like its first track.
  - **Tempo:** keep the file's tempo map, or use one tempo.
  - A new song gets the starter effects (delay, reverb and an ensemble chorus). Its tracks are panned apart and given layers: the highest part is the melody, low parts the bass. It ends on the bar line after the last note.
- **Transport:**
  - play, stop and go to start;
  - loop: drag in a ruler to set the range;
  - follow the playhead;
  - a position display (bar.beat.sixteenth and time);
  - tempo: changing it scales the whole tempo map;
  - master level, with a peak meter.
- **Tracks:** each row has the name (double-click to rename), patch, layer, mute, solo, level and pan. Ctrl+click S solos only that track; Alt+click the colour bar to hear the patch.
- **Arrangement:** every track's notes along the timeline. Click a row to select the track; double-click to look at that place in the piano roll.
- **Edit menu** (in the arrangement's corner): edits on the bars between the loop locators, so drag in a ruler to choose them first.
  - **Delete** the bars and close the gap, **insert** that many empty bars, **duplicate** them (Ctrl+D; the locators move onto the copy), or **keep only** them.
  - **Clear notes** in the bars, on every track or the selected one.
  - Tempo changes, automation and markers move with the time. A note that starts before a deleted range and sounds into it is shortened to end where the range starts.
  - **The song:** loop those bars in the game, or end the song at the right locator. When it's set, stop looping, or end after the last note. With tempo changes, use one tempo.
  - **Delete** the selected track.
- **Piano roll:** the selected track's notes, with the other tracks faintly behind, and a velocity lane. Hover a note for its pitch, position, length and velocity; click a key to hear it.
  - **Select:** click a note (Shift+click adds or removes one), or drag a box in empty space (with Shift, it adds to the selection). Ctrl+A selects every note, Escape none. A click in empty space also moves the playhead.
  - **Edit:** drag notes to move them (Ctrl+drag copies), and drag either end to resize. Double-click empty space to add a note, or a note to delete it. New notes take the length and velocity of the last note you touched.
  - **Draw mode** (the Draw button, or D): drag in empty space to draw a note as long as you drag, and click a note to delete it.
  - **Snap:** moves, resizes and new notes land on the grid chosen in the header. Auto follows the zoom; Alt while dragging ignores the grid.
  - **Velocity:** draw across the stems in the velocity lane. With notes selected, only they change; otherwise every note you cross does.
  - **Notes menu:** quantise starts (Q) or starts and ends (Shift+Q) to the grid, which the menu names, and legato (each note runs to the next). These act on the selection, or on every note when nothing is selected. Also octave up and down, louder and softer, and the clipboard.
  - **Keys** for the selection: ↑ ↓ transpose (Shift: an octave), ← → nudge by a grid step (Shift: a bar), + and − change velocity, Delete removes. Ctrl+C, Ctrl+X and Ctrl+V copy, cut and paste (at the playhead's position), and Ctrl+D puts a copy straight after the selection. With no notes selected, ↑ ↓ pick tracks and Ctrl+D duplicates bars as before.
  - Edits apply while the song plays. Undo brings back the selection along with the notes, and a drag is one undo step.
- **Patch** (a dock tab): the selected track's patch, as panels of knobs.
  - **Panels:**
    - three oscillators, each with wave, level, octave, semitone, fine tune, pulse width and unison;
    - filter: type, slope, cutoff, resonance, key tracking, velocity, and an envelope;
    - amp: envelope, level and velocity, plus voices, glide and drift;
    - two LFOs: free or per note, rate in Hz or synced to the tempo, delay and fade, and any number of targets.
  - **Editing:**
    - drag a knob up or down (Shift for fine), or use the wheel or the arrow keys; double-click resets it;
    - edits apply while the song plays, to notes already sounding as well as new ones;
    - the round light on a panel turns that part on or off.
  - **Patch management:** the header picks the track's patch and renames it. New and Duplicate give the track a patch of its own, and Remove unused deletes patches no track plays. It warns when a patch is shared, since edits change every track that uses it.
- **Live input:** play the selected track from the computer keyboard or a MIDI keyboard. Notes go through the song's effects, and you can play along while the song plays.
  - **Keys** (or the <code>`</code> key) turns the computer keyboard into a piano. A to ’ are C to F, with W, E, T, Y, U, O and P as the black keys. Z and X change octave; C and V change velocity. While it's on, those letters play notes instead of their shortcuts.
  - **MIDI** connects to MIDI keyboards; Chrome asks the first time. After that it reconnects by itself, and it picks up devices you plug in later. Ports that carry a controller's DAW messages (the Launchkey's InControl port) are left alone.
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
  | Ctrl+D | Duplicate the selected notes, or the bars between the locators |
  | D | Draw mode in the piano roll |
  | Q, Shift+Q | Quantise starts, or starts and ends |
  | <code>`</code> | Computer keyboard on or off |

  In the views, Ctrl+wheel zooms time, Shift+wheel scrolls sideways, and Alt+wheel zooms the piano roll's keys.

Edits go to the runtime through `SongPlayer.update(song)`. Patches (and which patch a track plays), levels, pans, mutes, sends and notes change in place while the song plays. Other edits, such as effect, routing, tempo or automation changes, rebuild the song and carry on from the same place.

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
- `player.update(song)` applies an edited song while it plays, patch edits included; `player.setSolo(ids)` solos tracks.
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
- **CPU:** Brandenburg 6 renders at about 6× real time on one core. Live playback would use roughly 15% of a core; the convolution tail moves to a background thread live, so slightly less in practice. Most of the cost is per-node overhead in the voices. Giving each voice fixed values in place of the shared control signals was tried in phase 3 and made no measurable difference (63 s of Brandenburg 6 rendered in 13 to 14.5 s either way), so the shared signals stay: they're what let patch edits reach sounding notes.
- **Pan LFOs:** a per-note (`mode: 'note'`) pan LFO is ignored. Pan LFOs are track-wide.
- **Automating synced values:** automating a tempo-synced value (`delay.time`, `lfo1.rate`) takes seconds or Hz and overrides the sync.
- **Render repeatability:** two renders of the same song match to within about 1e-5 (−100 dB), not exactly. That's Chrome's convolver and compressor; everything the runtime randomises is seeded.
- **Limiter:** Chrome's `DynamicsCompressorNode` adds its own make-up gain, so the limiter removes it again and catches overshoot with a soft clipper.
- **Rebuilds:** an edit that rebuilds the song while it plays (an effect change, for example) cuts reverb and delay tails. The old build fades out over about 30 ms, so there's no click.
- **Structural patch edits:** turning a free LFO on or off, or changing its wave or targets, rebuilds that track's LFO chain, which can click on notes that are sounding. Other patch edits are smooth.
- **MIDI import:** there's no preview of a part in the dialog; import it and listen. The MIDI reader is our own (about 200 lines, no dependency); files with SMPTE timing aren't supported. Copying and pasting a range of bars isn't done yet; duplicate covers the common case.
- **Latency:** playing the Launchkey has slight latency. Chrome reports about 100 to 116 ms of output latency here; looking into it is deferred.
- **Launchkey knobs:** the keys play notes (and so do the pads, when they send notes), but the knobs do nothing yet. Mapping them is MIDI learn, in phase 6.
- **graph-builder:** version 1.7's ESM build exports only the `GraphBuilder` class, not the enums its types declare (`PortType`, `PortSide` and so on). The DAW uses their string values instead. Only one graph-builder can run on a page, because of how its input manager works.
