import type { SubtractivePatch } from '@basementuniverse/song-runtime';

// The Portal game's eight instruments (web/src/audio/synth/instruments.ts),
// rebuilt as song patches. Levels, envelopes and filter shapes follow the
// originals. The game set cutoffs as multiples of each note's frequency;
// here that's key tracking of 1, with the cutoff given at middle C
// (261.6 Hz). On top of the originals they get a little analog life: drift,
// and slow free-running filter movement on the sustained sounds.
//
// The bell was a two-operator FM patch. FM comes in a later phase, so for
// now it's a subtractive stand-in: a sine plus an inharmonic sine at 3.5×,
// which a closing filter darkens over the ring, much as the FM index fell.

const C4 = 261.63;

export type InstrumentName = 'lead' | 'soft' | 'pluck' | 'bell' | 'pad' | 'bass' | 'arp' | 'string';

export const STARTER_PATCHES: Record<InstrumentName, SubtractivePatch> = {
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

  // A glassy bell (a subtractive stand-in for the FM original)
  bell: {
    type: 'subtractive',
    osc1: { wave: 'sine', level: 1 },
    osc2: { wave: 'sine', level: 0.35, octave: 1, semi: 9.69 },
    filter: {
      type: 'lowpass',
      cutoff: Math.round(C4 * 1.5),
      keyTrack: 1,
      env: { amount: 2.5, attack: 0, decay: 1.2, sustain: 0, release: 1 },
    },
    amp: { attack: 0.004, decay: 1.5, sustain: 0, release: 1.2, level: 0.09, velocity: 0.5 },
  },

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
};
