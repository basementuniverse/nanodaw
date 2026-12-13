import { describe, expect, it } from 'vitest';
import { renderSong } from '../src/engine/render';
import { SongPlayer } from '../src/engine/SongPlayer';
import type { FmPatch, Patch, Song, WavetablePatch } from '../src/format/types';
import type { BuiltSong } from '../src/graph/build';
import { FM_ALGORITHMS } from '../src/synth/fm';

// FM and wavetable voices, in Chrome. Pitches are measured with the
// Goertzel algorithm: the level of one frequency in a stretch of samples.

const SR = 48000;
const A4 = 440;

function oneTrack(patch: Patch, notes: Song['tracks'][0]['notes'], extra: Partial<Song> = {}): Song {
  return {
    version: 1,
    title: 'Voice',
    ppq: 96,
    tempo: [[0, 120]],
    meter: [[0, 4, 4]],
    patches: { p: patch },
    tracks: [{ id: 's', name: 'Voice', patch: 'p', notes }],
    nodes: {},
    edges: [['s', 'master']],
    master: { limiter: false },
    ...extra,
  };
}

const ENV = { attack: 0.005, decay: 0.1, sustain: 1, release: 0.05 };

/** The track's centre pan takes 3 dB off each channel; at this level a full-scale source comes out at 0.5 */
const HALF = Math.SQRT1_2;

/** A sine carrier at the note, with a ratio-1 modulator of a given index */
function twoOp(index: number, extra: Partial<FmPatch> = {}): FmPatch {
  return {
    type: 'fm',
    algorithm: 1,
    op1: { ratio: 1, level: 1, env: ENV },
    op2: { ratio: 1, level: index, env: ENV },
    amp: { level: HALF },
    ...extra,
  };
}

/** The amplitude of one frequency between two times, in seconds */
function level(data: Float32Array, from: number, to: number, hz: number): number {
  const a = Math.floor(from * SR);
  const n = Math.floor(to * SR) - a;
  const k = 2 * Math.cos((2 * Math.PI * hz) / SR);
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < n; i++) {
    const s = data[a + i] + k * s1 - s2;
    s2 = s1;
    s1 = s;
  }
  return (2 * Math.sqrt(Math.max(0, s1 * s1 + s2 * s2 - k * s1 * s2))) / n;
}

function check(buffer: AudioBuffer) {
  let peak = 0;
  let nan = 0;
  let sum = 0;
  const data = buffer.getChannelData(0);
  for (const v of data) {
    if (!Number.isFinite(v)) nan++;
    peak = Math.max(peak, Math.abs(v));
    sum += v * v;
  }
  return { peak, nan, rms: Math.sqrt(sum / data.length) };
}

async function render(song: Song, tail = 0.2): Promise<Float32Array> {
  return (await renderSong(song, { sampleRate: SR, tail })).getChannelData(0);
}

describe('FM', () => {
  it('plays a pure sine with no modulation, and adds overtones as the index rises', async () => {
    const note: Song['tracks'][0]['notes'] = [[0, 192, 69, 100]];
    const plain = await render(oneTrack(twoOp(0), note));
    const bright = await render(oneTrack(twoOp(2), note));
    // A sine at 0.5
    expect(level(plain, 0.2, 0.8, A4)).toBeCloseTo(0.5, 1);
    expect(level(plain, 0.2, 0.8, 2 * A4)).toBeLessThan(0.005);
    // Index 2 with a ratio of 1: strong second and third harmonics (Bessel J1(2), J2(2) and their mirrors)
    expect(level(bright, 0.2, 0.8, 2 * A4)).toBeGreaterThan(0.1);
    expect(level(bright, 0.2, 0.8, 3 * A4)).toBeGreaterThan(0.05);
  });

  it('follows the ratio: automating op1.ratio from 1 to 2 moves the carrier up an octave', async () => {
    const song = oneTrack(twoOp(0), [[0, 384, 69, 100]], { automation: { 's.op1.ratio': [[0, 1], [192, 1, 'step'], [193, 2, 'step']] } });
    const data = await render(song);
    expect(level(data, 0.2, 0.9, A4)).toBeGreaterThan(0.3);
    expect(level(data, 1.2, 1.9, 2 * A4)).toBeGreaterThan(0.3);
    expect(level(data, 1.2, 1.9, A4)).toBeLessThan(0.02);
  });

  it('scales operators by velocity and key', async () => {
    const patch = twoOp(0, { op1: { ratio: 1, level: 1, env: ENV, velocity: 1, keyScale: -1 } });
    const data = await render(oneTrack(patch, [[0, 96, 69, 127], [192, 96, 69, 32], [384, 96, 81, 127]]));
    const loud = level(data, 0.1, 0.45, A4);
    const soft = level(data, 1.1, 1.45, A4);
    const high = level(data, 2.1, 2.45, 2 * A4);
    expect(soft / loud).toBeCloseTo(32 / 127, 1);
    // An octave higher with keyScale −1: half the level (A4 is 9 semitones above middle C, A5 21)
    expect(high / loud).toBeCloseTo(0.5, 1);
  });

  it('runs every algorithm, wave and LFO target without NaN, and the same every time', async () => {
    for (let algorithm = 1; algorithm <= FM_ALGORITHMS.length; algorithm++) {
      const patch: FmPatch = {
        type: 'fm',
        algorithm,
        voices: algorithm % 2 ? 1 : 4,
        glide: 0.05,
        drift: 3,
        op1: { ratio: 1, level: 0.5, env: { attack: 0.01, decay: 0.3, sustain: 0.5, release: 0.3 }, velocity: 0.5 },
        op2: { ratio: 3.5, level: 1.5, wave: 'triangle', env: { attack: 0, decay: 0.5, sustain: 0.1, release: 0.5 }, keyScale: -0.5 },
        op3: { ratio: 2, detune: 7, level: 0.8, wave: 'saw', env: ENV },
        op4: { ratio: 0.5, level: 2, wave: 'square', env: ENV },
        filter: { type: 'lowpass', cutoff: 3000, env: { amount: 1, attack: 0, decay: 0.3, sustain: 0, release: 0.3 } },
        amp: { level: 0.3 },
        lfo1: { wave: 'sine', rate: 5, mode: 'note', to: [['pitch', 10], ['op2.level', 0.5], ['amp', 0.3]] },
        lfo2: { wave: 'random', rate: '1/4', to: [['op4.level', 1], ['cutoff', 0.5], ['pan', 0.3]] },
      };
      const song = oneTrack(patch, [[0, 150, 48, 100], [100, 200, 55, 60], [300, 96, 67, 127]]);
      const a = check(await renderSong(song, { sampleRate: SR }));
      expect(a.nan, `algorithm ${algorithm}`).toBe(0);
      expect(a.rms, `algorithm ${algorithm}`).toBeGreaterThan(0.005);
      expect(a.peak, `algorithm ${algorithm}`).toBeLessThan(2);
    }
    const song = oneTrack(twoOp(1.4, { op2: { ratio: 3.5, level: 1.4, env: { attack: 0, decay: 2, sustain: 0, release: 1 } } }), [[0, 96, 72, 100]]);
    const x = await render(song);
    const y = await render(song);
    let diff = 0;
    for (let i = 0; i < x.length; i++) diff = Math.max(diff, Math.abs(x[i] - y[i]));
    expect(diff).toBeLessThan(1e-6);
  });

  it('rings on after a short note for as long as its operators release', async () => {
    const patch = twoOp(0, { op1: { ratio: 1, level: 1, env: { attack: 0.001, decay: 3, sustain: 0, release: 1 } } });
    const data = await render(oneTrack(patch, [[0, 12, 69, 100]]), 1.5);
    // The note is 62.5 ms; the release (time constant 0.25 s) is still audible half a second on
    expect(level(data, 0.5, 0.6, A4)).toBeGreaterThan(0.02);
    expect(level(data, 1.4, 1.5, A4)).toBeLessThan(0.01);
  });
});

/** Frame 1 is the fundamental, frame 2 the third harmonic */
function table(position: number, extra: Partial<WavetablePatch> = {}): WavetablePatch {
  return {
    type: 'wavetable',
    table: { frames: [[1], [0, 0, 1]], position },
    osc1: { level: 1 },
    amp: { attack: 0.005, decay: 0.1, sustain: 1, release: 0.05, level: HALF, velocity: 0 },
    ...extra,
  };
}

describe('wavetable', () => {
  it('plays each frame at its position, and a blend between', async () => {
    const note: Song['tracks'][0]['notes'] = [[0, 192, 69, 100]];
    const first = await render(oneTrack(table(0), note));
    const last = await render(oneTrack(table(1), note));
    const middle = await render(oneTrack(table(0.5), note));
    expect(level(first, 0.2, 0.8, A4)).toBeCloseTo(0.5, 1);
    expect(level(first, 0.2, 0.8, 3 * A4)).toBeLessThan(0.005);
    expect(level(last, 0.2, 0.8, 3 * A4)).toBeCloseTo(0.5, 1);
    expect(level(last, 0.2, 0.8, A4)).toBeLessThan(0.005);
    // Half of each, in phase
    expect(level(middle, 0.2, 0.8, A4)).toBeCloseTo(0.25, 1);
    expect(level(middle, 0.2, 0.8, 3 * A4)).toBeCloseTo(0.25, 1);
  });

  it('sweeps sounding notes when the position is automated', async () => {
    const song = oneTrack(table(0), [[0, 384, 69, 100]], { automation: { 's.table.position': [[0, 0], [192, 0], [384, 1]] } });
    const data = await render(song);
    expect(level(data, 0.2, 0.9, A4)).toBeGreaterThan(0.4);
    expect(level(data, 1.8, 2, 3 * A4)).toBeGreaterThan(0.35);
    expect(level(data, 1.8, 2, A4)).toBeLessThan(0.1);
  });

  it('moves the position with its envelope', async () => {
    const patch = table(0, { table: { frames: [[1], [0, 0, 1]], position: 0, env: { amount: 1, attack: 0.5, decay: 0.1, sustain: 1, release: 0.1 } } });
    const data = await render(oneTrack(patch, [[0, 384, 69, 100]]));
    expect(level(data, 0.01, 0.1, A4)).toBeGreaterThan(0.3);
    expect(level(data, 1, 1.8, 3 * A4)).toBeGreaterThan(0.4);
  });

  it('runs unison, LFOs on the position and a filter without NaN', async () => {
    const frames = [Array.from({ length: 32 }, (_, h) => 1 / (h + 1)), [1, 0, 0.5, 0, 0.3], [0, 0, 0, 0, 0, 0, 0, 1], []];
    const patch: WavetablePatch = {
      type: 'wavetable',
      voices: 1,
      glide: 0.04,
      drift: 4,
      table: { frames, position: 0.3, env: { amount: -0.3, attack: 0.2, decay: 0.3, sustain: 0.5, release: 0.3 } },
      osc1: { level: 0.7, octave: -1, detune: 5, unison: { voices: 3, detune: 20, spread: 0.6 } },
      filter: { type: 'lowpass', slope: 24, cutoff: 2000, resonance: 2 },
      amp: { attack: 0.01, decay: 0.2, sustain: 0.8, release: 0.2, level: 0.5 },
      lfo1: { wave: 'triangle', rate: '1/8', to: [['position', 0.4]] },
      lfo2: { wave: 'sine', rate: 4, mode: 'note', delay: 0.1, to: [['position', 0.2], ['pitch', 8]] },
    };
    const s = check(await renderSong(oneTrack(patch, [[0, 150, 48, 100], [100, 200, 55, 60], [300, 96, 43, 127]]), { sampleRate: SR }));
    expect(s.nan).toBe(0);
    expect(s.rms).toBeGreaterThan(0.005);
    expect(s.peak).toBeLessThan(2);
  });
});

describe('live edits of FM and wavetable patches', () => {
  it('changes values in place, and rebuilds when a track changes patch type', async () => {
    const ctx = new AudioContext();
    await ctx.resume();
    while (ctx.currentTime < 0.05) await new Promise(r => setTimeout(r, 20));
    const song: Song = oneTrack(twoOp(1), [[0, 96, 60, 100]], { patches: { p: twoOp(1), w: table(0.5) } });
    const player = new SongPlayer(ctx);
    player.load(song);
    player.play();
    const internals = () => (player as unknown as { built: BuiltSong }).built;
    const built = internals();

    // An FM value, and a new operator: in place
    const edited = twoOp(3, { op3: { ratio: 7, level: 0.2, env: ENV } });
    player.update({ ...song, patches: { ...song.patches, p: edited } });
    expect(internals()).toBe(built);
    expect(built.params.get('s.op2.level')!.value).toBe(3);
    expect(built.params.get('s.op3.ratio')!.value).toBe(7);
    player.noteOn('s', 64, 100);
    await new Promise(r => setTimeout(r, 100));
    player.noteOff('s', 64);

    // The track now plays the wavetable patch: a rebuild
    player.update({ ...song, patches: { ...song.patches, p: edited }, tracks: [{ ...song.tracks[0], patch: 'w' }] });
    expect(internals()).not.toBe(built);
    expect(internals().params.get('s.table.position')!.value).toBe(0.5);
    player.noteOn('s', 64, 100);
    await new Promise(r => setTimeout(r, 100));
    player.noteOff('s', 64);
    expect(player.playing).toBe(true);
    player.dispose();
    await ctx.close();
  });
});
