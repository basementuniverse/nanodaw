# nanodaw

A small browser DAW for making synth music for browser games, and the song runtime that plays its songs. The runtime is shared: the DAW and the games use the same player, so what you hear while editing is what the game plays.

All nine phases are built: the runtime and format, the DAW shell, the patch editor with live input, MIDI import with arranging, piano-roll editing, effects and automation with MIDI learn, recording, FM and wavetable synths, and export to the game (layers and markers for reactive music). The Portal game (`../portal-game`) plays its music with the runtime. Design notes and the phase list are in [docs/mini-daw-notes.md](docs/mini-daw-notes.md); the format is described in [docs/phase-1-proposal.md](docs/phase-1-proposal.md). Step-by-step instructions for building, running and publishing are in [docs/how-to.md](docs/how-to.md), and ideas for what could come next are in [docs/future-ideas.md](docs/future-ideas.md).

## Packages

| Package | What it is |
| --- | --- |
| [`packages/song-runtime`](packages/song-runtime) | `@basementuniverse/song-runtime`. It loads a song file and plays it with Web Audio, live or offline. It has no dependencies and is about 19 KB minified and gzipped. Games install this. |
| [`packages/song-tools`](packages/song-tools) | Private tools: the game export, the converter from the Portal game's old scores, and the WAV renderer. |
| [`packages/daw`](packages/daw) | `@basementuniverse/mini-daw`, the DAW: a Vite app in plain TypeScript. |

## Commands

```bash
npm install
npm test                 # unit tests in Node, audio tests in your installed Chrome
npm run typecheck
npm run daw              # http://localhost:5181: the DAW
npm run build            # builds packages/song-runtime/dist and packages/daw/dist
npm run export -- songs/*.song.json --out ../portal-game/web/music   # songs as a game ships them
npm run convert          # the Portal game's old scores (resources/audio/scores) → songs/*.song.json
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

- **Song menu:** new, open, save, save as, download a copy, export, import MIDI, and the demo songs from `songs/`. In Chrome, Save writes back to the file you opened, and it still knows that file after a reload. You can also drop a `.song.json` or a MIDI file anywhere on the window. The open song is kept in the browser as you work, so a reload loses nothing.
- **Export:**
  - **Export for the game** checks the song, then saves it compactly, without the DAW's own state (node positions) or patches no track plays, as `<title>.song.json`. Chrome remembers the folder (the game's `web/music`) separately from where you save songs. It says how big the file is, and gzipped. Markers, layers and muted tracks stay: they're the game's to use.
  - **Export WAV** renders the whole song (48 kHz, 24-bit, with a 4 s tail), as the game would play it: mutes count, the DAW's solo doesn't.
- **MIDI import** (`.mid`, `.midi`, `.kar` and `.rmi`): a dialog lists the file's parts, one per track and channel, with each part's instrument, range and note count.
  - Untick parts to leave them out, rename them, and pick each one's patch. It suggests patches from the instrument and the range: low parts get bass, harps and guitars get pluck, organs organ, choirs choir, electric pianos epiano, and so on. Drum parts start unticked, since there's no drum voice yet.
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
- **Layers:** a game fades a song's layers (stems) in and out with `player.setLayer`, so each track can belong to one: click the tag under its name to choose melody, counter, harmony, bass, pad, drums or a new one (hover a track to see "+ layer" on one without). **Layers** in the arrangement's corner has a slider per layer, to hear what a game will do. It's a preview: the levels aren't saved, and the button lights up while a layer is down.
- **Markers** name places a game can jump to (`player.jump('Theme')`), such as the start of a section. Right-click a ruler to add one (or Edit → Add a marker at the cursor); a new one asks for its name. Drag a marker to move it (it snaps to the grid), double-click it to rename it, and right-click it to play from it or delete it. Names stay unique.
- **Arrangement:** every track's notes along the timeline. Click a row to select the track; double-click to look at that place in the piano roll.
- **Edit menu** (in the arrangement's corner): edits on the bars between the loop locators, so drag in a ruler to choose them first.
  - **Delete** the bars and close the gap, **insert** that many empty bars, **duplicate** them (Ctrl+D; the locators move onto the copy), or **keep only** them.
  - **Clear notes** in the bars, on every track or the selected one.
  - Tempo changes, automation and markers move with the time. A note that starts before a deleted range and sounds into it is shortened to end where the range starts.
  - **The song:** loop those bars in the game, or end the song at the right locator. When it's set, stop looping, or end after the last note. With tempo changes, use one tempo.
  - **Delete** the selected track.
- **Piano roll:** the selected track's notes, with the other tracks faintly behind, and a velocity lane. Hover a note for its pitch, position, length and velocity; click a key to hear it.
  - **Select:** click a note (Shift+click adds or removes one), or drag a box in empty space (with Ctrl, it adds to the selection). Ctrl+A selects every note, Escape none. A click in empty space also moves the playhead.
  - **Edit:** drag notes to move them (Ctrl+drag copies), and drag either end to resize. Double-click empty space to add a note, or a note to delete it. New notes take the length and velocity of the last note you touched.
  - **Draw mode** (the Draw button, or D): drag in empty space to draw a note as long as you drag, and click a note to delete it.
  - **Snap:** moves, resizes and new notes land on the grid chosen in the header. Auto follows the zoom; Alt while dragging ignores the grid.
  - **Velocity:** draw across the stems in the velocity lane. With notes selected, only they change; otherwise every note you cross does.
  - **Notes menu:** quantise starts (Q) or starts and ends (Shift+Q) to the grid, which the menu names, and legato (each note runs to the next). These act on the selection, or on every note when nothing is selected. Also octave up and down, louder and softer, and the clipboard.
  - **Keys** for the selection: ↑ ↓ transpose (Shift: an octave), ← → nudge by a grid step (Shift: a bar), + and − change velocity, Delete removes. Ctrl+C, Ctrl+X and Ctrl+V copy, cut and paste (at the playhead's position), and Ctrl+D puts a copy straight after the selection. With no notes selected, ↑ ↓ pick tracks and Ctrl+D duplicates bars as before.
  - Edits apply while the song plays. Undo brings back the selection along with the notes, and a drag is one undo step.
- **Patch** (a dock tab): the selected track's patch, as panels of knobs. There are three types of patch, each with its own sound source; all three share the filter, the amp, the voice settings and the LFOs.
  - **Subtractive:** three oscillators, each with wave, level, octave, semitone, fine tune, pulse width and unison.
  - **Unison** (on subtractive and wavetable oscillators) stacks up to seven copies of the oscillator, like Thor's multi-oscillator or a supersaw. Spread is how far apart they're detuned, Stereo how wide they're panned, and Blend the outer copies' level against the centre one (lower it for a focused supersaw; the loudness stays about the same). The mode says how the copies are spread:
    - Even: evenly across the spread;
    - Random: each copy detuned a little differently on every note, so the beating never repeats exactly;
    - Octaves and Fifths: copies stacked at those intervals (0, +12, −12, +24, −24; or 0, +7, +12, −12, +19), each also detuned by Spread.
  - **FM:** four operators, wired by one of eight algorithms. The algorithm panel draws how they're wired: carriers (teal) are heard, and modulators (amber) bend the pitch of the operators below them, which adds overtones. Each operator has:
    - a wave (sine, triangle, saw or square);
    - a ratio to the note's pitch, which settles on whole and half numbers as you turn it (Shift for fine), and a fine tune;
    - a level: a volume for a carrier, an index (how bright) for a modulator;
    - velocity and key scaling: how much playing harder, or higher up the keyboard, changes its level;
    - its own envelope. FM patches have no amp envelope: the carriers' envelopes shape the sound.
  - **Wavetable:** up to eight frames, each drawn as harmonic levels, which the oscillator morphs between.
    - Click a frame in the strip to edit it, and drag across its 32 harmonic bars to draw (Ctrl or the right button rubs out). Each stroke is one undo step.
    - + adds a copy of the frame, − removes it, and Shape starts it from a sine, saw, square, triangle, organ, hollow, bright or vowel shape, or silence.
    - Position picks where in the table you hear: between two frames, a blend of them. The amber marker in the strip shows it, and the preview beside the bars shows one cycle there (with the frame you're editing dimmed behind).
    - An envelope moves the position over each note, and LFOs and automation can move it too.
    - Then one oscillator, with level, octave, semitone, fine tune and unison.
  - **Shared panels:**
    - filter: type, slope, cutoff, resonance, key tracking, velocity, and an envelope. FM and wavetable patches can leave the filter out;
    - amp: envelope, level and velocity, plus voices, glide and drift;
    - two LFOs: free or per note, rate in Hz or synced to the tempo, delay and fade, and any number of targets (FM operator levels and the wavetable position included).
  - **Editing:**
    - drag a knob up or down (Shift for fine), or use the wheel or the arrow keys; double-click resets it;
    - edits apply while the song plays, to notes already sounding as well as new ones. Switching a track to a patch of another type rebuilds the song;
    - the round light on a panel turns that part on or off.
    - Every continuous knob can be automated, MIDI-learned and put on a macro: FM ratios and indexes and the wavetable position included. Envelope times and amounts, velocity and key response, unison spread, stereo and blend, glide, drift and a note LFO's delay and fade are note values: each note takes the value there is as it starts, and keeps it. Choices and counts (waves, slopes, voices, octave, semitone) aren't automatable.
  - **Patch management:** the header picks the track's patch and renames it. New gives the track a basic subtractive, FM or wavetable patch, a stack of this one (below), or a copy of a starter patch, and Duplicate a copy of this one. Remove unused deletes patches nothing plays. It warns when a patch is shared, since edits change every track (and stack) that uses it.
  - **Stacks** layer and split: one track plays several patches at once, each over its own **zone** of keys and velocities (Reason's Combinator calls these layers and splits; nanodaw calls them zones, because a *layer* is a stem the game fades). New → Stack turns the track's patch into a stack with one zone playing it, so it sounds the same as before. The rack on top of the Patch tab has a row per zone:
    - the patch it plays (any patch in the song, but not another stack), and + Zone adds one: a patch from this song, a new one or a starter patch;
    - its key range across the keyboard: drag either end, or the middle to move it. Zones that overlap layer; zones side by side split the keyboard;
    - level and pan (automatable), transpose, and a velocity range (softest to hardest note it plays), so a hard note can play a different sound;
    - mute, and × to remove it (a stack keeps one zone).
    - Click a zone to edit its patch in the panels below. Its knobs automate and MIDI-learn per zone (`v1.pad.filter.cutoff`), so two zones playing the same patch can be automated apart.
  - **Starter patches:** the Portal game's eight (lead, soft, pluck, bell, pad, bass, arp, string; the bell is FM, as in the game), an FM electric piano (`epiano`), and three wavetables: a drawbar `organ`, a `choir` that drifts between vowels, and `glass`.
- **Live input:** play the selected track from the computer keyboard or a MIDI keyboard. Notes go through the song's effects, and you can play along while the song plays.
  - **Keys** (or the <code>`</code> key) turns the computer keyboard into a piano. A to ’ are C to F, with W, E, T, Y, U, O and P as the black keys. Z and X change octave; C and V change velocity. While it's on, those letters play notes instead of their shortcuts.
  - **MIDI** connects to MIDI keyboards; Chrome asks the first time. After that it reconnects by itself, and it picks up devices you plug in later. Ports that carry a controller's DAW messages (the Launchkey's InControl port) are left alone.
- **Arpeggiator:** **Arp** in the dock's header gives the selected track an arpeggiator, or turns it off (keeping its settings). While it's on, a row under the tabs has its settings, and the keys you hold play as a pattern: live, while recording, and as the song plays, in the WAV render and in the game.
  - **Mode:** up, down, up & down, down & up, as played, random, or **Chord**, which plays every held key at once on each step: a rhythmic, repeated chord.
  - **Rhythm:** which steps play, rest, hold on or are accented. Pick one from the built-in list (every step, off-beats, gallop, tresillo, son clave and so on), or edit the step boxes beside it: click a step to move it on through play (half lit), accent (lit), rest (empty) and hold on (a bar through it); Shift+click or right-click goes back. + adds a step (Shift+click doubles the rhythm) and − removes the last, up to 64 steps. An edited rhythm shows as Custom. It lines up with the song's bars.
  - **Rate** (one step, from a quarter to a 32nd, with dotted and triplet values), **gate** (how much of its step each note lasts; 100% is legato) and **octaves** (1 to 4 going up; in Chord mode each step climbs one).
  - **The track keeps the keys you held**, not the pattern, so the pattern, rhythm and rate can change after recording. The piano roll shows the held keys dimmed and the notes the arpeggiator plays as bright bars over them. Draw or edit held keys as usual; notes that overlap make a phrase, and the pattern starts again with each new phrase.
  - **Timing:** a phrase's first step plays as you press the first key, then the steps keep to the song's grid (counting from the first key when the song is stopped). A key added to a sounding chord in Chord mode joins it at once.
  - Previews (clicking a key or a note) aren't arpeggiated.
- **Routing:** tracks, effects and master as a graph (with [graph-builder](https://github.com/basementuniverse/graph-builder)), with each track's sends listed on it. Hover an edge for its level. Node positions are saved in the song's `ui` field.
  - **Add an effect** with + Effect: filter (with a slow sweep), 3-band EQ (with low and high cuts), drive, compressor, chorus, phaser, delay, reverb or bus. With a track or effect selected, the new effect goes into its path to master (an insert); otherwise it feeds master, ready to be connected.
  - **Connect** by dragging from an output (right) to an input (left). A send into a delay or reverb starts at −12 dB. Feedback loops are refused. Ctrl+click a connection to cut it.
  - **Remove** the selected effect with Delete or its Remove button. Whatever fed it is connected to whatever it fed, so taking out an insert doesn't silence the track.
  - **The EQ** has a low shelf, a bell and a high shelf, and a low cut and a high cut (12 or 24 dB per octave, flat with no bump at the cutoff) that are off until switched on. The inspector draws its response, measured from the same filters the runtime plays. To EQ the whole mix, send every track into a bus, and the bus through the EQ into master.
  - **The inspector** (on the right) shows the selected node: an effect's switches and knobs and its outputs, a track's level, pan and sends, master's level and limiter, or a macro. Each connection has its own level fader, and + Connect to… adds one. Rates and times can be locked to the tempo (Sync).
  - Knob edits apply while the song plays, without a gap. Switches, and the reverb's decay, size and damping, rebuild the effect when you let go (a reverb's impulse response is generated from them).
- **Macros:** one knob that sets several values, each over its own range: a "brightness" knob that opens two filters and turns the reverb down, say. Any number, each with a name.
  - **Add one** with + Macro in Routing, or right-click any knob and choose a macro (or New macro) under *Add to macro*. A new target's range starts at the value's current setting at both ends, so nothing changes until you set the ends. In Routing you can also drag from a macro's output (its bottom) to a node's control input (its top) and pick a value.
  - **The macro's inspector:** its name and knob, and each value it sets, grouped by node, with two knobs: its value with the macro at 0 and at 1 (either can be the higher one, to turn something down as the macro goes up). Exp moves in even ratios, for frequencies and rates. + Set a value… adds a target, and × removes one. In the graph, a purple control edge runs to each node with a value the macro sets (hover it to see which); Ctrl+click one to drop those targets.
  - The macro sets the value: its own knob follows the macro (in purple) and can't be turned by hand until you take it off the macro (right-click → Remove from macro). A value has one driver, so a value with an automation lane can't join a macro; automate the macro instead.
  - **The macro strip**, under the dock's tabs, has every macro's knob in reach from every tab. Click a name to open the macro in Routing. A macro's knob automates and MIDI-learns like any other (`macro.m1`), and a game sets it with `player.setMacro`.
- **Automation** (a dock tab): one lane per automated value, along the song's timeline.
  - **Start a lane** by right-clicking any knob or fader (patch, effect, track level and pan, sends, master) and choosing Automate, or with + Lane. A new lane holds the current value, so nothing changes until you edit it.
  - **Edit:** click to add a point and drag it, drag a point to move it (snapped to the piano roll's grid; Alt for free), Shift+drag to draw a run of points, and double-click or Delete to remove one. Right-click a point for the curve into it: straight, exponential (even in pitch and loudness: use it for cutoff sweeps and fades) or a step.
  - A lane holds its first value before its first point and its last after its last. While a value has a lane, the lane sets it during playback; its knob turns orange.
  - Lane edits apply while the song plays.
- **MIDI learn:** right-click a knob or fader and choose MIDI learn, then move a knob on your controller. From then on that controller knob drives it (an M on the knob). The CC numbers aren't hard-coded, because they differ between Launchkey models and modes. A CC drives one value; learning it again moves it. Mappings are kept in this browser rather than in the song, by the value's path (`v1.filter.cutoff`, `reverb.mix`), so they carry over to songs with the same track and effect ids (renaming a track keeps its id). The status bar shows the last CC received and what it drives. Esc cancels learning.
- **Recording:** press Record (or R) to record what you play into the track you play it on (the selected track). From a stop, the metronome counts in a bar and the song plays from the cursor; while the song plays, recording starts at once (punch in). Press Record again to stop recording and keep playing, or Stop to stop both.
  - Notes are added to what's there. With the loop on, each pass adds more, and a note held over the loop's jump back ends at the loop's end. A note played up to half a beat before the count-in ends lands on the first beat; earlier ones are practice and aren't kept.
  - A whole take is one undo step, and the notes appear as you let go of each key.
  - **Knobs:** while recording, a knob mapped with MIDI learn writes its moves into the value's automation lane instead of changing the song's value. From the first move it replaces what the lane had (it "latches"), until recording stops or the loop jumps back; then the lane goes back to what it was. Knobs on screen aren't recorded.
  - **Options** (the arrow by the metronome): count-in of none, one or two bars; quantise note starts to the piano roll's grid (sixteenths when it's on Auto); and a timing offset. These are kept in this browser.
  - **Timing:** a note lands where you played it against what you could hear, allowing for the output latency the status bar shows. If your notes still land late (a USB keyboard takes a few milliseconds to send), set a positive timing offset.
- **Metronome:** the metronome button clicks each beat while the song plays, higher on the first beat of a bar. It follows tempo and meter changes and loops, and it isn't part of the song (it isn't exported or rendered).
- **Undo and redo** cover every change to the song. A fader drag is one step.
- **Shortcuts:**

  | Key | Action |
  | --- | --- |
  | Space | Play or stop |
  | Enter | Go to start |
  | L | Loop |
  | R | Record, or stop recording |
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
  | Delete | Remove the selected effect (routing) or automation point |
  | ? | Keyboard shortcuts (also the keyboard button at the top right) |

  In the views, Shift+drag (or a middle drag) pans, Ctrl+wheel zooms time, Shift+wheel scrolls sideways, and Alt+wheel zooms the piano roll's keys. The tracks and the piano roll have a scroll bar along the bottom.

Edits go to the runtime through `SongPlayer.update(song)`. Patches (and which patch a track or zone plays), levels, pans, mutes, sends, notes, arpeggiators, effect values, zone settings, macro values and ranges, and automation change in place while the song plays. Other edits (adding or removing effects, zones or macro targets, rewiring, an effect's switches, tempo) rebuild the song and carry on from the same place.

## Using the runtime in a game

```ts
import { SongPlayer } from '@basementuniverse/song-runtime';

const player = new SongPlayer(new AudioContext());
player.load(await (await fetch('music/brandenburg-6-allegro.song.json')).json());
player.play();
player.setLayer('melody', 0, { fade: 4 });   // fade a stem out, for reactive music
player.jump('Theme');                         // move to a marker on the next bar line
player.setMacro('tension', 0.8, { fade: 2 }); // turn one of the song's macro knobs
player.onEnd = () => { /* next piece */ };
```

Reactive music:
- `player.setLayer(layer, level, { fade })` fades every track in a layer.
- `player.jump(marker or tick, { at })` moves to a marker without a gap, when the music reaches the next bar line (the default), the next beat (`'beat'`), the next marker (`'marker'`), a tick, or as soon as it can (`'now'`). It returns the context time of the jump; a later call replaces it, and `cancelJump()` forgets it. Notes held across the jump end there.
- `player.markers` lists the markers and `player.markerTick(name)` finds one; `nextBoundary(tick, 'bar' | 'beat', ppq, meter)` is the next bar line or beat.
- `player.setMacro(id, value, { fade })` turns a macro (0 to 1) over `fade` seconds (0.05 by default), moving every value it sets. `player.macros` lists the song's macros. So the song decides what "tension" means and the game only says how much.

Installing it: the package has an ESM build and a CommonJS one, each with its own typings, so it works with bundlers, with TypeScript's `"moduleResolution": "node16"` or `"nodenext"`, and in a game that compiles to CommonJS (the Portal game does). Until it's on npm, a game installs it from this folder: `npm install ../nanodaw/packages/song-runtime` (rebuild it with `npm run build` after changing it). In Firefox, which has no `AudioParam.cancelAndHoldAtTime`, a ramp interrupted mid-way jumps to its end.

Other entry points:
- `renderSong(song, options)` renders to an `AudioBuffer` in an `OfflineAudioContext`.
- `validateSong(song)` returns every problem it finds without throwing.
- `parseSong(json)` migrates and validates the song, and throws a `SongError` if it's invalid.
- `stringifySong(song)` writes song JSON that's easy to read and diff.
- `player.update(song)` applies an edited song while it plays, patch edits included; `player.setSolo(ids)` solos tracks.
- `player.position` is the position you hear, allowing for output latency, so it can drive visuals. `player.positionAt(time)` is the position sounding at a context time.
- `player.play({ from, at })` starts at a tick, and at a context time if you give one (to line up with something, such as a count-in).
- `player.onSchedule(from, to, timeOf)` is called as each stretch of the song is scheduled, a little ahead, with the context time of any tick in it: for sounds that must stay in time with the music, such as a metronome, or game events on the beat.

## How it works

- **Format** (`src/format`): the types are the source of truth. `validateSong` checks shapes, references and routing loops, and `migrateSong` is where future version steps go.
- **Time** (`src/time`):
  - a tempo map with steps and linear ramps, exact in both directions;
  - automation lanes (`lin`, `exp`, `step`), written to `AudioParam`s a window at a time. Each ramp is in place before it starts moving.
- **Synth** (`src/synth`): one instrument per track (`instrument.ts`), or for a stack one per zone (`stack.ts`: each note goes to the zones whose key and velocity ranges hold it, then through the zone's level and pan into the track), with a sound source per patch type:
  - subtractive (`subtractive.ts`): up to three oscillators: saw, square, band-limited pulse with PWM, triangle, sine, or seeded noise, each with unison (`unison.ts`: even, random, octave or fifth spreads, and a blend of the outer copies);
  - FM (`fm.ts`): four operators in eight algorithms. An operator's frequency is its ratio control times the note's, and a modulator drives the frequency of the operators it feeds by its index times its own frequency. Operators start in phase, so every note has the same tone;
  - wavetable (`wavetable.ts`): one `PeriodicWave` per frame, all playing in phase; a waveshaper per frame turns the position signal into that frame's weight, so the position can sweep sounding notes;
  - shared by all three: an optional 12 or 24 dB filter with an envelope, key tracking and velocity, an amp ADSR (FM's carriers have their own), mono legato with glide, two LFOs (free per track or restarting per note), and seeded drift and random start phase.
  - Every continuous parameter is a control signal shared by all of a track's voices, so automation moves notes that are already sounding too. Values a note only reads as it starts (envelopes, velocity and key response, unison spread and blend, glide, drift: `noteValues`) aren't signals: each note asks the param registry whether a lane or a macro sets them at its start time.
- **Effects** (`src/fx`):
  - a tempo-synced ping-pong delay with tone, low cut and wow;
  - a reverb with a generated, seeded impulse response (decay, size, damping, pre-delay);
  - an ensemble chorus and a bus;
  - a filter (low-, high- or band-pass, 12 or 24 dB) with an optional LFO sweeping its cutoff, free or tempo-synced;
  - a 3-band EQ (shelves and a bell) with optional Butterworth low and high cuts (`eqFilters` builds them, for the DAW's response curve too), soft tanh drive with a tone control, a compressor with make-up gain, and a phaser (2 to 8 all-pass stages with feedback);
  - a master limiter.
  - `fxValues(node)` lists each effect's live values: those are its automation paths, and `update` changes them in place. Everything else about an effect is its structure.
- **Graph** (`src/graph/build.ts`): tracks, effect nodes and edges become Web Audio nodes. Edges are post-fader and post-layer.
- **Macros** (`src/engine/macros.ts`): each macro is a constant source wired into the audio params of every value it sets, through a gain for a straight range, or a fixed 2^x wave shaper for an exp one. So a macro moves its targets at audio rate, sounding notes included, and its ranges change in place. A value a macro sets ignores its own setting and automation lane.
- **Scheduler** (`src/engine/scheduler.ts`): notes, automation and tempo-synced values are scheduled in windows. Live playback runs it from a timer and widens the lookahead when a background tab throttles timers. Offline rendering runs it between `suspend()` calls.

## Known limitations

- **FM feedback:** operators have no self-feedback, the usual way to get saw-like FM tones. Web Audio only allows a loop with at least a block's delay (128 samples), which doesn't behave like feedback. Use the saw and square operator waves instead. At high indexes those (and high ratios) can alias a little.
- **Wavetable cost:** each voice runs one oscillator per frame per unison copy: the choir (4 frames, 3 copies) is 12 oscillators a note. Eight such notes render at about 11× real time, against about 29× for the subtractive pad. Fewer frames or less unison is cheaper.
- **Wavetable frames:** harmonics are sines in phase, at levels 0 to 1, so a frame can't set phases (a triangle drawn this way sounds like one but looks different). The format allows 64 harmonics; the editor shows the first 32. Frames can't be imported from audio.
- **CPU:** Brandenburg 6 renders at about 6× real time on one core. Live playback would use roughly 15% of a core; the convolution tail moves to a background thread live, so slightly less in practice. Most of the cost is per-node overhead in the voices. Giving each voice fixed values in place of the shared control signals was tried in phase 3 and made no measurable difference (63 s of Brandenburg 6 rendered in 13 to 14.5 s either way), so the shared signals stay: they're what let patch edits reach sounding notes.
- **Pan LFOs:** a per-note (`mode: 'note'`) pan LFO is ignored. Pan LFOs are track-wide.
- **Automating synced values:** automating a tempo-synced value (`delay.time`, `lfo1.rate`) takes seconds or Hz and overrides the sync.
- **Render repeatability:** two renders of the same song match to within about 1e-5 (−100 dB), not exactly. That's Chrome's convolver and compressor; everything the runtime randomises is seeded.
- **Limiter:** Chrome's `DynamicsCompressorNode` adds its own make-up gain, so the limiter removes it again and catches overshoot with a soft clipper.
- **Rebuilds:** an edit that rebuilds the song while it plays (adding an effect or changing its switches, for example) cuts reverb and delay tails. The old build fades out over about 30 ms, so there's no click.
- **Structural patch edits:** turning a free LFO on or off, or changing its wave or targets, rebuilds that track's LFO chain, which can click on notes that are sounding. Other patch edits are smooth.
- **MIDI import:** there's no preview of a part in the dialog; import it and listen. The MIDI reader is our own (about 200 lines, no dependency); files with SMPTE timing aren't supported. Copying and pasting a range of bars isn't done yet; duplicate covers the common case.
- **Latency:** playing live through Bluetooth headphones has a noticeable delay (Chrome reports about 112 ms, and the headphones add more); on wired output or the laptop's speakers it feels instant. Recording allows for the latency Chrome reports, which doesn't include the headphones' own buffering. Measurements and ideas for going lower are in [docs/future-ideas.md](docs/future-ideas.md#engine-and-performance).
- **MIDI learn:** a controller knob sets the value directly (it jumps to where the knob is), with no soft takeover. When not recording, moving a knob changes the song's value; if the value has an automation lane, the lane still sets it during playback.
- **Recording:** a take replaces nothing: there's no replace mode, so to redo a part, undo the take (or delete the notes) and record again. Knob moves are thinned to about one point per 64th note. A knob's lane while it's recorded is written by the DAW a frame at a time, so its points can be up to a frame (about 17 ms) late.
- **Ducking:** there's no sidechain compressor; ducking is planned as automation on a track's level.
- **Arpeggiator:** a live phrase keeps the tempo it started at, and its rhythm counts on past a loop's jump back (so a rhythm only lines up across the loop when the loop is a whole number of its repeats). Playback has neither limit.
- **Stacks:** each zone is a full instrument, so a stack of three zones costs what three tracks do. Zones go into the track's own output, so they share its effects and sends: there are no effects per zone yet, and no crossfades between velocity ranges. Macros are the song's, not a stack's, so a stack copied into another song leaves its macros behind.
- **Note values:** automating an envelope time or another note value (see Synths) changes notes as they start, not notes already sounding, and a long note keeps its release from when it started. With the song stopped, notes played live use the patch's own value, not the lane's.
- **Reverb:** a reverb's decay, size and damping shape its impulse response, so they can't be automated or MIDI-learned: changing one renders a new response.
- **Macros:** a value a macro sets can't also be automated (automate the macro). Adding or removing a target, or changing its curve, rebuilds the song; moving a range's ends doesn't. A macro set from a value that's tempo-synced takes seconds or Hz and overrides the sync, as automation does.
- **Export:** there's no MIDI export. The game export and WAV export use Chrome's save picker; elsewhere they download. A WAV render takes a while for a long song, with no progress bar: about a sixth of the song’s length (Brandenburg 6, five and a half minutes, takes about a minute; see CPU below).
- **Jumps:** `jump` lands no sooner than what's already scheduled (about 0.2 s ahead), so `'now'` isn't instant. Jumping restarts automation lanes and tempo-synced values from the new place, as a seek does; reverb and delay tails carry over.
- **Layers in the DAW:** the Layers preview is the DAW's own state, so a rebuild keeps it, but it isn't saved and opening another song resets it.
- **graph-builder:** version 1.7's ESM build exports only the `GraphBuilder` class, not the enums its types declare (`PortType`, `PortSide` and so on). The DAW uses their string values instead. Only one graph-builder can run on a page, because of how its input manager works.
