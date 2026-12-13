import type { FmPatch, Patch, WavetablePatch } from '@basementuniverse/song-runtime';

// The Portal game's eight instruments (web/src/audio/synth/instruments.ts),
// rebuilt as song patches. Levels, envelopes and filter shapes follow the
// originals. The game set cutoffs as multiples of each note's frequency;
// here that's key tracking of 1, with the cutoff given at middle C
// (261.6 Hz). On top of the originals they get a little analog life: drift,
// and slow free-running filter movement on the sustained sounds.
//
// The bell is the game's two-operator FM patch: a modulator at 3.5× the
// note, whose index falls over the ring as the carrier dies away.
//
// After the game's eight come starters for the other patch types: an FM
// electric piano, and wavetable organ, choir and glass sounds.

const C4 = 261.63;

export type InstrumentName = 'lead' | 'soft' | 'pluck' | 'bell' | 'pad' | 'bass' | 'arp' | 'string';

export type StarterName = InstrumentName | 'epiano' | 'organ' | 'choir' | 'glass';

export const STARTER_PATCHES: Record<StarterName, Patch> = {
  // A warm, singing lead: two detuned saws through a soft filter
  lead: {
    type: 'subtractive',
    osc1: { wave: 'saw', level: 1, detune: -7 },
    osc2: { wave: 'saw', level: 1, detune: 7 },
    filter: {
      type: 'lowpass',
      cutoff: Math.round(C4 * 3.5),
      resonance: 1.2,
      keyTrack: 1,
      velocity: 0.3,
      env: { amount: 0.78, attack: 0.08, decay: 0.9, sustain: 0, release: 0.35 },
    },
    amp: { attack: 0.03, decay: 0.3, sustain: 0.7, release: 0.35, level: 0.11, velocity: 0.5 },
    lfo1: { wave: 'sine', rate: 5.2, mode: 'note', delay: 0.15, fade: 0.5, to: [['pitch', 9]] },
    lfo2: { wave: 'random', rate: '1/1', to: [['cutoff', 0.15]] },
    drift: 3,
  },

  // A rounder lead for slow melodies: triangle and a quiet square
  soft: {
    type: 'subtractive',
    osc1: { wave: 'triangle', level: 1 },
    osc2: { wave: 'square', level: 0.25, detune: 4 },
    filter: { type: 'lowpass', cutoff: Math.round(C4 * 4), resonance: 0.9, keyTrack: 1 },
    amp: { attack: 0.06, decay: 0.5, sustain: 0.8, release: 0.6, level: 0.17, velocity: 0.5 },
    lfo1: { wave: 'sine', rate: 5.2, mode: 'note', delay: 0.2, fade: 0.55, to: [['pitch', 11]] },
    drift: 2,
  },

  // A classic analog pluck: a saw whose filter snaps shut
  pluck: {
    type: 'subtractive',
    osc1: { wave: 'saw', level: 1, detune: -4 },
    osc2: { wave: 'square', level: 0.3, octave: -1, detune: 3 },
    filter: {
      type: 'lowpass',
      cutoff: Math.round(C4 * 1.2),
      resonance: 2,
      keyTrack: 1,
      velocity: 0.5,
      env: { amount: 3.06, attack: 0, decay: 0.6, sustain: 0, release: 0.25 },
    },
    amp: { attack: 0.004, decay: 0.5, sustain: 0.15, release: 0.25, level: 0.1, velocity: 0.5 },
    drift: 2,
  },

  // A glassy two-operator FM bell: the modulator's index falls from 0.4 as it rings
  bell: {
    type: 'fm',
    algorithm: 1,
    op1: { ratio: 1, level: 1, velocity: 0.5, env: { attack: 0.004, decay: 1.9, sustain: 0, release: 1 } },
    op2: { ratio: 3.5, level: 0.4, env: { attack: 0, decay: 2.25, sustain: 0, release: 1 } },
    amp: { level: 0.09 },
  } satisfies FmPatch,

  // A slow, wide pad: a unison saw behind a dark filter that drifts open and shut
  pad: {
    type: 'subtractive',
    osc1: { wave: 'saw', level: 1, unison: { voices: 4, detune: 28, spread: 0.7 } },
    filter: { type: 'lowpass', cutoff: Math.round(C4 * 2.5), resonance: 0.5, keyTrack: 1 },
    amp: { attack: 1.2, decay: 1, sustain: 0.85, release: 1.8, level: 0.07, velocity: 0.4 },
    lfo1: { wave: 'sine', rate: 0.13, to: [['cutoff', 0.3]] },
    drift: 4,
  },

  // A round bass: a filtered saw over a sine
  bass: {
    type: 'subtractive',
    osc1: { wave: 'saw', level: 1 },
    osc2: { wave: 'sine', level: 0.6 },
    filter: {
      type: 'lowpass',
      cutoff: Math.round(C4 * 2.5),
      resonance: 1.5,
      keyTrack: 1,
      env: { amount: 1.49, attack: 0, decay: 0.24, sustain: 0, release: 0.15 },
    },
    amp: { attack: 0.01, decay: 0.25, sustain: 0.6, release: 0.15, level: 0.13, velocity: 0.4 },
    drift: 1.5,
  },

  // A short, bright pulse, for arpeggios and fast running parts
  arp: {
    type: 'subtractive',
    osc1: { wave: 'square', level: 1 },
    filter: {
      type: 'lowpass',
      cutoff: Math.round(C4 * 1.5),
      resonance: 3,
      keyTrack: 1,
      env: { amount: 2.2, attack: 0, decay: 0.35, sustain: 0, release: 0.35 },
    },
    amp: { attack: 0.003, decay: 0.2, sustain: 0.3, release: 0.35, level: 0.06, velocity: 0.5 },
    drift: 2,
  },

  // A bowed, string-machine sound for inner parts (it goes through the ensemble chorus)
  string: {
    type: 'subtractive',
    osc1: { wave: 'saw', level: 1, detune: -9 },
    osc2: { wave: 'saw', level: 1, detune: 9 },
    filter: { type: 'lowpass', cutoff: Math.round(C4 * 3), resonance: 0.6, keyTrack: 1 },
    amp: { attack: 0.12, decay: 0.4, sustain: 0.8, release: 0.45, level: 0.06, velocity: 0.5 },
    lfo1: { wave: 'sine', rate: 5.2, mode: 'note', delay: 0.1, fade: 0.4, to: [['pitch', 6]] },
    lfo2: { wave: 'random', rate: '2/1', to: [['cutoff', 0.2]] },
    drift: 3,
  },

  // An electric piano: two FM pairs, a warm body and a bright tine that fades
  // fast, both brighter when played harder and mellower up the keyboard
  epiano: {
    type: 'fm',
    algorithm: 5,
    op1: { ratio: 1, level: 1, velocity: 0.6, keyScale: -0.3, env: { attack: 0.002, decay: 2.5, sustain: 0.15, release: 0.4 } },
    op2: { ratio: 1, level: 1.2, velocity: 0.8, keyScale: -0.6, env: { attack: 0, decay: 1.2, sustain: 0.1, release: 0.3 } },
    op3: { ratio: 1, detune: 4, level: 0.3, velocity: 0.6, keyScale: -0.3, env: { attack: 0.002, decay: 1.5, sustain: 0.1, release: 0.4 } },
    op4: { ratio: 14, level: 0.6, velocity: 1, keyScale: -0.5, env: { attack: 0, decay: 0.08, sustain: 0, release: 0.08 } },
    amp: { level: 0.1 },
    lfo1: { wave: 'sine', rate: 4.5, to: [['amp', 0.1]] },
    drift: 1,
  } satisfies FmPatch,

  // A soft drawbar organ: flutes blended towards a fuller registration, with a gentle wobble
  organ: {
    type: 'wavetable',
    table: {
      frames: [
        [1, 0.4, 0, 0.15],
        [1, 0.7, 0.5, 0.5, 0, 0.3, 0, 0.25, 0, 0, 0, 0.12],
      ],
      position: 0.35,
    },
    osc1: { level: 1 },
    amp: { attack: 0.01, decay: 0.1, sustain: 1, release: 0.08, level: 0.06, velocity: 0.2 },
    lfo1: { wave: 'sine', rate: 6, to: [['pitch', 3], ['amp', 0.06]] },
    drift: 1,
  } satisfies WavetablePatch,

  // A choir pad: vowel-like frames from "oo" to "eh", wandering slowly between them
  choir: {
    type: 'wavetable',
    table: {
      frames: [
        [1, 0.5, 0.15, 0.05],
        [0.8, 0.9, 0.5, 0.25, 0.1, 0.05],
        [0.6, 0.9, 1, 0.7, 0.4, 0.25, 0.3, 0.35, 0.25, 0.1, 0.05],
        [0.5, 0.4, 0.6, 0.3, 0.2, 0.4, 0.5, 0.45, 0.3, 0.15, 0.1, 0.05],
      ],
      position: 0.55,
    },
    osc1: { level: 1, unison: { voices: 3, detune: 18, spread: 0.6 } },
    filter: { type: 'lowpass', cutoff: Math.round(C4 * 5), resonance: 0.7, keyTrack: 0.5 },
    amp: { attack: 0.35, decay: 0.5, sustain: 0.9, release: 0.8, level: 0.06, velocity: 0.4 },
    lfo1: { wave: 'random', rate: '2/1', to: [['position', 0.25]] },
    lfo2: { wave: 'sine', rate: 5, mode: 'note', delay: 0.3, fade: 0.6, to: [['pitch', 8]] },
    drift: 3,
  } satisfies WavetablePatch,

  // Glass: a bright, bell-like attack that settles to a hollow tone, with a slow shimmer
  glass: {
    type: 'wavetable',
    table: {
      frames: [
        [1, 0, 0, 0.3],
        [0.6, 0, 0.8, 0, 0.5, 0, 0.35, 0, 0.2],
        [0.3, 0.5, 0, 0.7, 0, 0, 0.5, 0.6, 0, 0, 0, 0.4],
      ],
      position: 0,
      env: { amount: 0.7, attack: 0.02, decay: 1.5, sustain: 0.3, release: 1.5 },
    },
    osc1: { level: 1, unison: { voices: 2, detune: 8, spread: 0.5 } },
    amp: { attack: 0.01, decay: 2.5, sustain: 0.4, release: 1.5, level: 0.07, velocity: 0.5 },
    lfo2: { wave: 'triangle', rate: '2/1', to: [['position', 0.15]] },
    drift: 2,
  } satisfies WavetablePatch,
};
