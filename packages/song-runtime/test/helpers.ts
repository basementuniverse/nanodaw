import type { Song } from '../src/format/types';

/** A small valid song: one track, a delay and a reverb */
export function smallSong(overrides: Partial<Song> = {}): Song {
  return {
    version: 1,
    title: 'Test',
    seed: 1,
    ppq: 96,
    tempo: [[0, 120]],
    meter: [[0, 4, 4]],
    patches: {
      lead: {
        type: 'subtractive',
        osc1: { wave: 'saw', level: 0.5, detune: -6 },
        osc2: { wave: 'pulse', level: 0.5, detune: 6, width: 0.3 },
        filter: {
          type: 'lowpass', cutoff: 800, resonance: 1.5, keyTrack: 1, velocity: 0.5,
          env: { amount: 2, attack: 0.01, decay: 0.3, sustain: 0.2, release: 0.3 },
        },
        amp: { attack: 0.01, decay: 0.2, sustain: 0.7, release: 0.3, level: 0.5 },
        lfo1: { wave: 'sine', rate: 5, mode: 'note', delay: 0.1, fade: 0.2, to: [['pitch', 10]] },
        lfo2: { wave: 'triangle', rate: '1/1', to: [['cutoff', 0.5]] },
        drift: 3,
      },
    },
    tracks: [
      {
        id: 'lead', name: 'Lead', patch: 'lead', layer: 'melody', gain: 0.8, pan: -0.2,
        notes: [[0, 96, 60, 100], [96, 96, 64, 90], [192, 96, 67, 80], [288, 192, 72, 110]],
      },
    ],
    nodes: {
      delay: { type: 'delay', time: '1/8.', feedback: 0.4, pingPong: true, tone: 3000, wow: { rate: 0.5, depth: 1 } },
      reverb: { type: 'reverb', decay: 2, size: 0.7, damping: 0.5, preDelay: 0.01 },
      ensemble: { type: 'chorus', rate: 0.6, depth: 3, mix: 0.5 },
    },
    edges: [
      ['lead', 'ensemble'],
      ['ensemble', 'master'],
      ['lead', 'delay', 0.3],
      ['lead', 'reverb', 0.3],
      ['delay', 'master', 0.5],
      ['reverb', 'master'],
    ],
    master: { gain: 1, limiter: true },
    automation: { 'lead.filter.cutoff': [[0, 400], [384, 2000, 'exp']] },
    ...overrides,
  };
}
