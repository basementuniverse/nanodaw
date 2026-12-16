# Ideas for later

nanodaw does what it set out to do: compose minimal, classical-leaning
synth music in the browser and play it in a game through a small runtime.
This is a list of things it could do next. Nothing here is planned or
promised; it's a menu to pick from when a game needs something.

Each idea has a rough size:

- **S:** an afternoon to a day.
- **M:** a few days.
- **L:** a week or more, or a refactor.

The format is versioned (`SONG_VERSION` and `migrateSong()`), so ideas that
add fields to the song can do so without breaking old songs or games.

## Synthesis

- **Sampler (M–L).** One-shot and multi-sample instruments for textures,
  foley-like hits and real-instrument colour. It needs:
  - a place for audio in the song: inline base64 for short samples, or
    files next to the song that the game loads;
  - root key, key and velocity zones, loop points and an amp envelope;
  - a size budget, since the runtime's selling point is that songs are
    a few kilobytes.
- **Drum voice (M).** A synthesised kit for very subtle percussion, in
  the spirit of analog drum machines, so no samples are needed:
  - kick: a sine with a fast pitch drop and a click;
  - snare and hats: filtered noise with short envelopes, plus a tuned
    body for the snare;
  - one patch per kit, with notes mapped to pieces (GM numbers for MIDI
    import);
  - the Launchkey's pads could play it.
- **Physical modelling (M–L).** Karplus-Strong plucked strings (a short
  noise burst into a tuned feedback delay) for harp, harpsichord and
  guitar-like tones; that suits the classical repertoire. Needs an
  AudioWorklet, because Web Audio's feedback loops have a 128-sample
  minimum delay.
- **FM feedback (M, with a worklet).** Operator self-feedback, for the
  saw-like DX7 tones. See the AudioWorklet engine under Engine below.
- **More FM algorithms (S).** The DX7 has 32; a few more of its classic
  four-operator ones (stacks of three, three carriers on one modulator)
  would cover most sounds.
- **Wavetable from audio (M).** Import a short sound, take single
  cycles from it with an FFT, and turn them into frames. Also, let
  frames set phases, not only levels.
- **Additive resynthesis and spectral morphing (L).** A sound described
  by partials whose levels move over time; wavetables already cover
  part of this.
- **Granular textures (L).** Clouds of short grains from a sample or a
  wavetable, for ambient pads and transitions. Worklet territory.
- ~~**Unison and supersaw on subtractive patches (S).**~~ Done: both
  subtractive and wavetable oscillators have unison, with even, random,
  octave and fifth spreads and a blend of the outer copies against the
  centre (Thor's multi-oscillator, and the JP-8000 supersaw's mix).
  Still to do:
  - **Live spread (S–M):** spread, stereo and blend are note values, so
    automating them changes the next notes, not sounding ones.
- **Modulation matrix (M).** Today LFOs have fixed targets. A small
  matrix (source → destination × amount), with velocity, key, mod
  wheel, aftertouch, envelopes and LFOs as sources, is how most
  soft-synths do it.
- **MPE and aftertouch (M).** Per-note pitch bend and pressure from MPE
  controllers, and channel aftertouch from the Launchkey if it sends it.
- **Microtuning (S–M).** Alternative tunings: just intonation,
  meantone, Werckmeister and Scala files. Bach on a well-tempered
  synth is very much in the spirit of the project.

## Effects

- **Ducking (S–M).** Sidechain-style pumping from another track. The
  format doc's plan still holds: every note is known in advance, so
  schedule a gain dip on the target at each note of the key track. It's
  deterministic and needs no worklet.
- **Flanger (S).** The chorus with a shorter delay and feedback.
- **Bitcrush and sample-rate reduction (S, worklet).** For lo-fi
  colour or a "corrupted" game state.
- **Tape and vinyl (M).** Saturation, gentle wow and flutter (the delay
  already has this), hiss and crackle, and a high-cut, for warmth.
- **Algorithmic reverb (M–L).** A Schroeder or FDN reverb in a worklet,
  as an alternative to the convolver: cheaper to modulate, and its
  size could be automated. Shimmer (a pitch-shifted feedback loop)
  suits slow, cathedral-like pieces.
- **Better ladder filter (M, worklet).** A Moog-style four-pole filter
  with self-oscillation and drive, for a more analog sound than the
  biquads.
- **Formant filter (S).** Vowel-like bandpass sets, for choirs and
  talking pads.
- **Multiband compressor and stereo widener (M).** Mastering tools for
  when songs sit next to sound effects in a game.
- **More from the EQ (S–M).** It has three bands, low and high cuts and
  a response curve. Next: dragging the curve's points to set frequency
  and gain, a second bell, and an EQ on master itself, so mastering
  doesn't need every track sent through a bus.
- **Per-effect presets (S).** Save and recall effect settings, like
  patches.

## Reactive music and the runtime

- **Transition rules in the song (M).** Let the composer write the rules
  the game uses, iMUSE-style: "from Explore to Combat, wait for the bar
  and play the Sting section first". The game then calls
  `player.transition('Combat')` and doesn't need to know the musical
  details. Includes:
  - stingers: short one-off phrases played over the music;
  - transition sections, played once between two sections;
  - per-section loops.
- **Horizontal resequencing (M).** A song as named sections with an
  order that the game drives, rather than one timeline with markers.
- ~~**Parameters, not just layers (M).**~~ Done as macros in 0.2.0
  (`player.setMacro`): see [instrument-racks.md](instrument-racks.md).
  Tempo isn't a macro target yet.
- **Tempo and key changes on demand (S–M).** `player.setTempo(scale)`
  for speeding up as a timer runs down; transposition for tension.
- **Generative variation (M).** Seeded, controlled randomness so a loop
  doesn't repeat exactly: humanised timing and velocity, alternate
  phrases chosen per pass, optional notes with a probability.
- **Beat events for the game (S).** `player.on('beat' | 'bar' |
  'marker', ...)`, so visuals can pulse in time. The scheduler already
  knows exactly when every beat sounds.
- **Spatial music (S).** Optionally route a layer through a
  `PannerNode`, so a sound source in the level can carry part of the
  score.
- **Lazy loading and streaming (M).** Build only the patches a section
  uses, and generate reverb impulses in the background, so a big song
  starts sooner.
- **Pre-rendered fallback (M).** Render a song (or its layers as stems)
  to compressed audio at build time, for low-end devices: the game
  plays the files and keeps layer fades. Costs download size, so it
  should be opt-in.
- **Sound effects from the same engine (M).** The runtime's synths
  could play short procedural sound effects (blips, whooshes, portal
  hums), so a game's music and effects share one mixer and one style.

## The DAW

- **Copy and paste ranges of bars (S–M).** Across all tracks, as the
  README's limitations note; duplicate covers part of it today.
- **Replace mode for recording, and loop recording into takes (M).**
- **Clips or patterns (L).** Reusable blocks of notes, as in pattern
  sequencers, so a repeated phrase is edited once. A big change to the
  format and the arrange view.
- **Score view (L).** Read-only notation for checking a transcription
  against the original; editing in notation is a much bigger job.
- **Chord and scale tools (S–M).** Highlight the scale in the piano roll,
  snap to it, and enter chords with one click.
- ~~**Arpeggiator (M).**~~ Done: `Track.arp`, with a Chord mode for
  rhythmic repeated chords, and a rhythm editor (click the step boxes).
  Still to do:
  - **Note-order patterns (S–M):** written orders ("1 3 2 4"), beyond the
    built-in modes, and per-step octave or velocity lanes.
  - **Swing, and latch/hold (S).**
- **Step sequencer for drums (M).** Goes with the drum voice.
- **Ghost notes (S).** Show other tracks faintly in the piano roll.
- **Patch browser and library (M).** Patches shared between songs,
  with tags, favourites and auditioning on hover.
- **Patch randomiser and morph (S–M).** "Give me a variation of this
  pad", and blending between two patches.
- **Spectrum analyser and meters (S).** Per track and master, with
  loudness (LUFS) so songs sit at a consistent level in games.
- **Mixer view (M).** All tracks' levels, pans, sends and meters in one
  place.
- **Project storage (M).** Saving to JSONPad or another backend, for
  working across machines, with version history.
- **Collaboration (L).** Shared editing on top of the same storage.
- **Accessibility (M).** Keyboard paths through the node graph and piano
  roll, and screen reader labels on every control.
- **Mobile and tablet (L).** Touch editing; probably a listening and
  mixing view rather than full editing.
- **Soft takeover for MIDI learn (S).** A knob doesn't change the value
  until it passes where the value is, so nothing jumps.

## Import and export

- **MIDI export (S–M).** Notes, tempo map, meters and markers, so songs
  can go to other DAWs or notation software.
- **WAV export with a progress bar (S),** plus exporting each layer or
  track as a stem (S).
- **MusicXML import (M–L).** Most public-domain scores (IMSLP, MuseScore
  and Mutopia) are available as MusicXML, with dynamics and
  articulations that MIDI loses.
- **Compressed audio export (S).** Opus or AAC through `MediaRecorder`
  or WebCodecs, for previews and sharing.
- **A smaller game format (S–M).** Delta-encoded note ticks, or a binary
  format, would shrink the bigger songs further. The gzipped JSON is
  already small (3–28 KB), so this only matters for large catalogues.

## Engine and performance

Nothing here is needed now: the latency that was noticeable on a
Launchkey turned out to be the Bluetooth headphones (see below), and
playback uses a modest share of one core.

- **AudioWorklet synth engine (L).** Run every voice of a track in one
  audio loop instead of a graph of nodes per note, as native DAWs and
  synth plugins do: a fixed set of voices, no allocation while audio
  runs, messages in from the interface thread. Written in TypeScript
  or compiled to WebAssembly (Faust, Rust or C++).
  - **Gains:**
    - much less CPU, since per-node overhead is most of today's cost;
    - per-sample modulation;
    - FM feedback and Karplus-Strong;
    - notes that always start at the same point in the waveform;
    - one codebase for every worklet effect above.
  - **Costs:**
    - rewriting the oscillators (with band-limiting, for example
      PolyBLEP), the filters, envelopes and the three voice types;
    - keeping offline rendering identical to live playback.
- **Voice pool (M).** Keep built voices ready for the selected track, as
  hardware polysynths do, so a note-on only sets a pitch and starts an
  envelope. Removes the rare 5–9 ms spikes on the wavetable patches.
- **Cheaper wavetables (S).** When nothing moves the position, mix the
  frames into one waveform per voice: the choir would go from 12
  oscillators a note to 3.
- **Rendering in a worker (M).** Use an `OfflineAudioContext` off the
  main thread (where supported), or render in chunks with progress, so
  the DAW stays responsive during a WAV export.
- **A low-latency setting (S).** `latencyHint: 0` saves about 9 ms of
  Chrome's own buffer, at some risk of crackles on heavy songs.
- **A live mode that skips lookahead effects (S).** Chrome's compressor
  delays its output by 6 ms, and the master limiter is one. Bypassing
  it for live input is what Logic's Low Latency Mode and Cubase's
  Constrain Delay Compensation do.
- **Latency calibration (S–M).** Play clicks and record them back
  through a microphone, as Reaper's and Ableton's tests do, so
  recording uses the true delay rather than what Chrome reports.

### What we measured (December 2026)

| Stage | Delay |
| --- | --- |
| Main thread, from MIDI event to note-on | 0–4 ms |
| Building a voice | 0.3–1.6 ms typically; up to 9 ms on wavetable patches |
| Master limiter (Chrome's compressor) | 6 ms |
| Chrome's audio buffer (`latencyHint: 'interactive'`) | 11.6 ms |
| Output (what Chrome reports for Bluetooth headphones) | 112 ms, and more inside the headphones |

On the laptop's speakers, playing feels instant. Bluetooth headphones
are fine for listening and mixing but not for playing live; use wired
output for that.

## Tooling and project

- **Publishing (S).** Publish song-runtime to npm, so games install a
  version rather than a local folder; maybe the DAW as a hosted page,
  for example on GitHub Pages.
- **Song linting (S).** Warnings for clipping, unused tracks, notes out
  of a patch's comfortable range, and missing layers or markers that
  the game expects.
- **A runtime demo page (S).** A small page that loads a song and shows
  the reactive API (layers, jumps), as living documentation for future
  games.
- **Visual regression tests for the DAW (M).** Screenshot tests for the
  canvas views.
- **Firefox and Safari testing (M).** The runtime has a Firefox fallback,
  but neither browser has been played through end to end.
