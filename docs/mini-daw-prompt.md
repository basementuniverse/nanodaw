I want to build a small browser-based DAW for making synth music for my browser games, starting with a Portal-inspired puzzle game (repo at ~/Projects/portal-game). Notes and ideas are in `mini-daw-notes.md` in this folder; please read them first.

The short version:

- I import public-domain MIDI files, trim and arrange them, and set the BPM.
- I edit notes in a piano roll.
- I design synth patches (subtractive first, then FM and wavetable) and assign them to tracks.
- I add effects and automation (filter sweeps, tempo-synced delay, reverb, chorus and so on).
- I play and record with my Novation Launchkey Mini over Web MIDI.
- I export a JSON song file that my games play live.

The style I'm after is minimal, classical scores on analog-style synths, with subtle reverb and delay. It should feel "intellectual, refined, with a modern high-tech twist", and less "MIDI-sounding" than plain oscillators.

The most important design decision: the playback engine is a separate, dependency-free TypeScript library (a "song runtime") that both the DAW and my games use. What I hear in the DAW is then exactly what the game plays.

Have a look at the existing game synth for reference, to see where we're starting from:

- `~/Projects/portal-game/web/src/audio/synth/` (instruments.ts, Player.ts, score.ts)
- `~/Projects/portal-game/web/music/*.json`

I'm on Ubuntu with Chrome. Please use TypeScript, Vite and Vitest.

To start:

1. Read the notes and the game's synth code.
2. Propose the project layout, a first version of the song format (types plus an example), and a plan for phase 1 (runtime and format). Raise anything in the notes you disagree with.
3. Once I agree, build phase 1:
   - the song types;
   - a subtractive synth voice with filter envelope and LFOs;
   - send effects (tempo-synced delay and generated-IR reverb);
   - a scheduler with a tempo map and automation;
   - a converter from the game's current score JSON;
   - a script that renders a song to WAV, so we can listen to Brandenburg 6 through the new runtime.
