# @basementuniverse/song-runtime

Plays synth music in browser games. A song is a small JSON file: notes,
synth patches (subtractive, FM and wavetable), effects (delay, reverb,
chorus, filter, EQ, drive, compressor, phaser), automation and a tempo
map. The runtime builds it into a Web Audio graph and plays it, live or
rendered offline.

- No dependencies, and about 19 KB minified and gzipped.
- No samples: every sound, including the reverb, is synthesised, so songs
  are a few kilobytes (3–30 KB gzipped for whole pieces).
- **Reactive music:** fade layers (stems) in and out, and jump between
  sections on the next bar line, without a gap.
- **Deterministic:** everything random (drift, noise, reverb impulses) is
  seeded, so a song sounds the same every time.

Songs are made in **nanodaw**, a small browser DAW that uses this same
runtime, so what you hear while editing is what the game plays. Its
**Song → Export for the game** saves a compact song file for this
package.

## Installing

```bash
npm install @basementuniverse/song-runtime
```

There's an ES module build and a CommonJS one, each with its own typings.
It works with bundlers, with TypeScript 4.9 or newer (including
`"moduleResolution": "node16"` or `"nodenext"`), and in projects that
compile to CommonJS.

## Playing a song

```ts
import { SongPlayer } from '@basementuniverse/song-runtime';

const ctx = new AudioContext();
const player = new SongPlayer(ctx);
player.load(await (await fetch('music/theme.song.json')).json());

// Browsers only start audio after a click, tap or key press
addEventListener('pointerdown', async () => {
  await ctx.resume();
  player.play();
}, { once: true });

player.onEnd = () => { /* play the next piece */ };
```

`load` takes a song object or its JSON text. It migrates older songs and
throws a `SongError` if the song is invalid.

Options for the constructor:

- `destination`: where the song plays (an `AudioNode`); the context's
  destination by default. Route it through your own gain node for a music
  volume control.
- `lookahead`: seconds scheduled ahead of the audio clock; 0.2 by
  default.
- `interval`: milliseconds between scheduling passes; 25 by default.

## Controlling playback

- `player.play({ from, at })`: start at a tick (the start by default), at
  a context time if you give one.
- `player.stop()`, `player.seek(tick)`, `player.setLoop([start, end])` or
  `setLoop(null)`.
- `player.playing`; `player.position`: the tick you can hear right now,
  allowing for output latency, so it can drive visuals.
- `player.setMute(trackId, muted)` and `player.setSolo(trackIds)`.
- `player.dispose()` disconnects everything.

To pause and resume, keep the position:

```ts
const at = player.position;
player.stop();
// later
player.play({ from: at });
```

## Reactive music

Each track can belong to a **layer**, such as `melody`, `counter`,
`harmony`, `bass` or `pad`, and a song can have named **markers**.

```ts
// The player died: the tune drops out, the accompaniment carries on
player.setLayer('melody', 0, { fade: 1.5 });
player.setLayer('melody', 1, { fade: 3 });   // and back

// Move to a section when the music reaches the next bar line
player.jump('Chorus');
player.jump('Calm', { at: 'marker' });       // or the next beat, marker, a tick, or 'now'
player.cancelJump();
```

- `setLayer(layer, level, { fade })` fades every track in a layer to a
  level from 0 to 1 over `fade` seconds (1 by default).
- `jump(markerOrTick, { at })` returns the context time the jump will
  happen, or `null` if there's no such marker. A later call replaces it.
  Notes held across the jump end there; reverb and delay tails carry on.
  `'now'` means as soon as possible: about 0.2 s ahead, the lookahead.
- `player.markers` lists the markers, `player.markerTick(name)` finds
  one, and `nextBoundary(tick, 'bar' | 'beat', ppq, meter)` gives the next
  bar line or beat.
- `player.setMacro(id, value, { fade })` turns one of the song's macro
  knobs (0 to 1) over `fade` seconds (0.05 by default); it returns false
  if there's no such macro. A macro sets any number of values, each
  over its own range (filter cutoffs, effect mixes, track and layer
  levels), so the song decides what a knob such as `tension` does and
  the game only says how much. `player.macros` lists them (id and name),
  and `player.macro(id)` is a macro's value as the song sets it.
- `player.onSchedule = (from, to, timeOf) => { ... }` is called as each
  stretch of the song is scheduled, a little ahead, with the context time
  of any tick in it. Use it for things that must stay in time with the
  music, such as game events on the beat.

## Rendering offline

```ts
import { renderSong } from '@basementuniverse/song-runtime';

const buffer = await renderSong(song, { sampleRate: 48000, tail: 4 });   // an AudioBuffer
```

Options: `sampleRate`, `from` and `to` (ticks), and `tail` (seconds after
the end, for releases and reverb; 3 by default). A render uses the same
code as live playback.

## Other exports

- `validateSong(song)` returns every problem it finds, without throwing;
  `parseSong(json)` migrates and validates, and throws a `SongError`.
- `stringifySong(song)` writes song JSON that's easy to read and diff.
- `player.update(song)` applies an edited song while it plays.
- `player.noteOn(trackId, key, velocity)` and `noteOff(trackId, key)` play
  a track's instrument live; `playNote(trackId, key, velocity, time, end)`
  and `stopNote(note)` play one at a context time, for live input with its
  own clock.
- `arpeggiate(notes, arp, ppq)`: a track's notes through its arpeggiator
  (`Track.arp`), as the player plays them. `ArpPicker`, `ARP_RHYTHMS` and
  the other `arp*` helpers are the step logic, for live input.
- All of the format's types (`Song`, `Track`, `Patch`, `StackPatch`,
  `Macro`, `FxNode` and so on) and `SONG_VERSION`.
- `livePaths(song)` and `liveValues(song)`: every value that can move while
  the song plays, by its path (`v1.filter.cutoff`, `reverb.mix`,
  `macro.tension`). `usedPatches(song)` names the patches the song's
  tracks and stacks play. `noteValues(patch)` lists a patch's values that
  each note reads as it starts (`amp.attack`, `filter.env.decay`): a lane
  or macro on one sets it note by note.
- Tempo and time helpers: `TempoMap`, `barBeatAt`, `barToTick`,
  `songEnd`, `noteValueToBeats`.

## Browsers

Built and tested in Chrome. In Firefox, which has no
`AudioParam.cancelAndHoldAtTime`, a ramp interrupted half way jumps to its
end instead of holding.

## Licence

MIT
