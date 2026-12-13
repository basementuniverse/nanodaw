import { describe, expect, it } from 'vitest';
import { arpeggiate, ArpPicker } from '../src/engine/arp';
import type { Arp, Note } from '../src/format/types';
import { validateSong } from '../src/format/validate';

const PPQ = 480;
const S16 = PPQ / 4;
/** C major held for a bar */
const CHORD: Note[] = [
  [0, 1920, 60, 100],
  [0, 1920, 64, 90],
  [0, 1920, 67, 80],
];
const keys = (notes: Note[]) => notes.map(n => n[2]);
const run = (arp: Partial<Arp>, notes = CHORD) => arpeggiate(notes, { mode: 'up', rate: '1/16', ...arp }, PPQ);

describe('arpeggiate', () => {
  it('plays up, one key a step, with the default gate', () => {
    const out = run({});
    expect(out).toHaveLength(16);
    expect(keys(out.slice(0, 7))).toEqual([60, 64, 67, 60, 64, 67, 60]);
    expect(out.map(n => n[0]).slice(0, 4)).toEqual([0, S16, 2 * S16, 3 * S16]);
    expect(out[0][1]).toBe(S16 / 2);
    expect(out[1][3]).toBe(90);
  });

  it('plays down, there and back, and in the order played', () => {
    expect(keys(run({ mode: 'down' }).slice(0, 4))).toEqual([67, 64, 60, 67]);
    expect(keys(run({ mode: 'updown' }).slice(0, 7))).toEqual([60, 64, 67, 64, 60, 64, 67]);
    expect(keys(run({ mode: 'downup' }).slice(0, 5))).toEqual([67, 64, 60, 64, 67]);
    const played: Note[] = [
      [0, 960, 67, 100],
      [10, 950, 60, 100],
      [20, 940, 64, 100],
    ];
    expect(keys(run({ mode: 'played', rate: '1/8' }, played))).toEqual([67, 60, 64, 67]);
  });

  it('spans octaves', () => {
    const out = run({ octaves: 2 });
    expect(keys(out.slice(0, 7))).toEqual([60, 64, 67, 72, 76, 79, 60]);
  });

  it('is the same every time in random mode', () => {
    const a = keys(run({ mode: 'random' }));
    expect(keys(run({ mode: 'random' }))).toEqual(a);
    expect(new Set(a).size).toBeGreaterThan(1);
  });

  it('repeats the whole chord in chord mode, climbing octaves', () => {
    const out = run({ mode: 'chord', rate: '1/8', octaves: 2 });
    expect(out).toHaveLength(24);
    expect(keys(out.slice(0, 6))).toEqual([60, 64, 67, 72, 76, 79]);
    expect(out[3][0]).toBe(PPQ / 2);
  });

  it('lets a key join a chord mid-step', () => {
    const notes: Note[] = [
      [0, 960, 60, 100],
      [30, 930, 64, 100],
    ];
    const out = run({ mode: 'chord', rate: '1/4', gate: 1 }, notes);
    expect(out).toEqual([
      [0, 480, 60, 100],
      [30, 450, 64, 100],
      [480, 480, 60, 100],
      [480, 480, 64, 100],
    ]);
  });

  it('follows the rhythm: rests, accents and ties', () => {
    const out = run({ mode: 'chord', steps: 'X-x_', gate: 1 }, [[0, 960, 60, 100]]);
    expect(out).toEqual([
      [0, S16, 60, 127],
      [2 * S16, 2 * S16, 60, 100],
      [4 * S16, S16, 60, 127],
      [6 * S16, 2 * S16, 60, 100],
    ]);
  });

  it('lines the rhythm up with the song, not the phrase', () => {
    // Off-beats, starting on an off-beat: the first step plays
    expect(run({ mode: 'chord', steps: '-x', rate: '1/8' }, [[240, 720, 60, 100]]).map(n => n[0])).toEqual([240, 720]);
    // Starting on the beat: it waits for the off-beat
    expect(run({ mode: 'chord', steps: '-x', rate: '1/8' }, [[0, 960, 60, 100]]).map(n => n[0])).toEqual([240, 720]);
  });

  it('starts a phrase when it is played, then keeps to the grid', () => {
    // A little late: the first step plays at once, then on the grid
    const late = run({ mode: 'chord', rate: '1/4' }, [[20, 940, 60, 100]]);
    expect(late.map(n => n[0])).toEqual([20, 480]);
    // A little early: it counts as the next step, still played at once
    const early = run({ mode: 'chord', rate: '1/4', steps: '-x' }, [[470, 490, 60, 100]]);
    expect(early.map(n => n[0])).toEqual([470]);
  });

  it('ends notes when their keys are let go, and restarts the pattern each phrase', () => {
    const notes: Note[] = [
      [0, 300, 60, 100],
      [0, 300, 64, 100],
      [480, 480, 62, 100],
      [480, 480, 65, 100],
    ];
    const out = run({ rate: '1/8', gate: 1 }, notes);
    expect(out).toEqual([
      [0, 240, 60, 100],
      [240, 60, 64, 100],
      [480, 240, 62, 100],
      [720, 240, 65, 100],
    ]);
  });

  it('leaves the notes alone when bypassed', () => {
    expect(run({ bypass: true })).toBe(CHORD);
  });
});

describe('ArpPicker', () => {
  it('carries on from the last key when the held keys change', () => {
    const picker = new ArpPicker({ mode: 'up', rate: '1/16' });
    const held = (...k: number[]) => k.map((key, order) => ({ key, velocity: 100, order }));
    expect(picker.pick(held(60, 67), 0)[0].key).toBe(60);
    expect(picker.pick(held(60, 64, 67), 120)[0].key).toBe(64);
    expect(picker.pick(held(60, 64, 67), 240)[0].key).toBe(67);
    expect(picker.pick(held(62), 360)[0].key).toBe(62);
  });
});

describe('validation', () => {
  const song = (arp: unknown) => ({
    version: 1,
    title: 't',
    ppq: PPQ,
    tempo: [[0, 120]],
    meter: [[0, 4, 4]],
    patches: { p: { type: 'subtractive', osc1: { wave: 'saw', level: 1 }, filter: { type: 'lowpass', cutoff: 1000 }, amp: { attack: 0, decay: 0, sustain: 1, release: 0, level: 1 } } },
    tracks: [{ id: 't', name: 't', patch: 'p', arp, notes: [] }],
    nodes: {},
    edges: [['t', 'master']],
  });

  it('accepts an arpeggiator and rejects a broken one', () => {
    expect(validateSong(song({ mode: 'chord', rate: '1/8', steps: 'X-x_', gate: 0.8, octaves: 2 })).errors).toEqual([]);
    const errors = validateSong(song({ mode: 'sideways', rate: 3, steps: 'xo', gate: 2, octaves: 1.5 })).errors.map(e => e.path);
    expect(errors).toEqual(['tracks[0].arp.mode', 'tracks[0].arp.rate', 'tracks[0].arp.steps', 'tracks[0].arp.gate', 'tracks[0].arp.octaves']);
  });
});
