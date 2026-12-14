import { describe, expect, it } from 'vitest';
import { renderSong } from '../src/engine/render';
import { SongPlayer } from '../src/engine/SongPlayer';
import type { Macro, Song, StackPatch, SubtractivePatch, Zone } from '../src/format/types';
import type { BuiltSong } from '../src/graph/build';

// Stacks (several synths over key and velocity zones) and macros (one
// control setting several values), in Chrome. Pitches are measured with the
// Goertzel algorithm, as in voices.browser.test.ts.

const SR = 48000;
const A3 = 220;
const A4 = 440;

const SINE: SubtractivePatch = {
  type: 'subtractive',
  osc1: { wave: 'sine', level: 1 },
  filter: { type: 'lowpass', cutoff: 20000 },
  amp: { attack: 0.005, decay: 0.1, sustain: 1, release: 0.02, level: 0.5, velocity: 0 },
};

/** One track playing a stack of sines, one per zone */
function stackSong(zones: Partial<Zone>[], notes: Song['tracks'][0]['notes'], extra: Partial<Song> = {}): Song {
  const stack: StackPatch = { type: 'stack', zones: zones.map((z, i) => ({ id: `z${i + 1}`, patch: 'sine', ...z })) };
  return {
    version: 1,
    title: 'Stack',
    ppq: 96,
    tempo: [[0, 120]],
    meter: [[0, 4, 4]],
    patches: { sine: SINE, stack },
    tracks: [{ id: 's', name: 'Stack', patch: 'stack', notes }],
    nodes: {},
    edges: [['s', 'master']],
    master: { limiter: false },
    ...extra,
  };
}

/** One track playing a sine */
function sineSong(notes: Song['tracks'][0]['notes'], extra: Partial<Song> = {}): Song {
  return { ...stackSong([], notes), patches: { sine: SINE }, tracks: [{ id: 's', name: 'Sine', patch: 'sine', notes }], ...extra };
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

function rms(data: Float32Array, from: number, to: number): number {
  let sum = 0;
  const a = Math.floor(from * SR);
  const b = Math.floor(to * SR);
  for (let i = a; i < b; i++) sum += data[i] * data[i];
  return Math.sqrt(sum / (b - a));
}

async function render(song: Song): Promise<Float32Array> {
  return (await renderSong(song, { sampleRate: SR, tail: 0.2 })).getChannelData(0);
}

describe('stacks', () => {
  it('layers: a note plays in every zone, each transposed', async () => {
    const data = await render(stackSong([{}, { transpose: 12 }], [[0, 192, 57, 100]]));
    // Each sine at 0.5, through one centre pan (−3 dB): the zone's makes it stereo, and the track's lets stereo through
    expect(level(data, 0.2, 0.8, A3)).toBeCloseTo(0.5 * Math.SQRT1_2, 2);
    expect(level(data, 0.2, 0.8, A4)).toBeCloseTo(0.5 * Math.SQRT1_2, 2);
  });

  it('splits by key and velocity', async () => {
    const zones: Partial<Zone>[] = [{ keys: [0, 59] }, { keys: [60, 127], transpose: 12 }, { velocity: [100, 127], transpose: 24 }];
    const data = await render(stackSong(zones, [[0, 96, 57, 64], [192, 96, 57, 120], [384, 96, 69, 64]]));
    // A3, soft: only the low zone
    expect(level(data, 0.1, 0.45, A3)).toBeGreaterThan(0.2);
    expect(level(data, 0.1, 0.45, 4 * A3)).toBeLessThan(0.005);
    // A3, hard: the low zone and the velocity zone two octaves up
    expect(level(data, 1.1, 1.45, A3)).toBeGreaterThan(0.2);
    expect(level(data, 1.1, 1.45, 4 * A3)).toBeGreaterThan(0.2);
    // A4, soft: only the high zone, an octave up
    expect(level(data, 2.1, 2.45, 2 * A4)).toBeGreaterThan(0.2);
    expect(level(data, 2.1, 2.45, A4)).toBeLessThan(0.005);
  });

  it('applies zone levels, pans and mutes', async () => {
    const data = await render(stackSong([{ gain: 0.5 }, { transpose: 12, mute: true }], [[0, 192, 57, 100]]));
    expect(level(data, 0.2, 0.8, A3)).toBeCloseTo(0.25 * Math.SQRT1_2, 2);
    expect(level(data, 0.2, 0.8, 2 * A3)).toBeLessThan(0.001);
    const left = (await renderSong(stackSong([{ pan: -1 }], [[0, 192, 57, 100]]), { sampleRate: SR, tail: 0.2 })).getChannelData(1);
    expect(rms(left, 0.2, 0.8)).toBeLessThan(0.001);
  });

  it('sounds like the same patch on its own track', async () => {
    const one = await render(stackSong([{}], [[0, 192, 57, 100]]));
    const plain = await render(sineSong([[0, 192, 57, 100]]));
    // A centred zone pan makes the sound stereo, and the track's centred pan then lets it through unchanged
    expect(level(one, 0.2, 0.8, A3) / level(plain, 0.2, 0.8, A3)).toBeCloseTo(1, 3);
  });

  it('automates a zone’s params by their paths', async () => {
    const song = stackSong([{}], [[0, 384, 57, 100]], { automation: { 's.z1.amp.level': [[0, 0.5], [192, 0.5, 'step'], [193, 0.125, 'step']] } });
    const data = await render(song);
    expect(level(data, 1.2, 1.9, A3) / level(data, 0.2, 0.9, A3)).toBeCloseTo(0.25, 2);
  });
});

describe('macros', () => {
  const note: Song['tracks'][0]['notes'] = [[0, 192, 57, 100]];

  it('sets a target to the value in its range, lin and exp', async () => {
    const reference = level(await render(sineSong(note, { tracks: [{ id: 's', name: 'Sine', patch: 'sine', notes: note, gain: 0.2 }] })), 0.2, 0.8, A3);
    const lin: Macro = { id: 'm', value: 0.25, to: [['s.gain', 0.1, 0.5]] };
    const exp: Macro = { id: 'm', value: 0.5, to: [['s.gain', 0.1, 0.4, 'exp']] };
    for (const macro of [lin, exp]) {
      // The track's own gain (1) is ignored: the macro sets it
      const data = await render(sineSong(note, { macros: [macro] }));
      expect(level(data, 0.2, 0.8, A3) / reference).toBeCloseTo(1, 3);
    }
  });

  it('runs a range backwards, and sets several values at once', async () => {
    const macro: Macro = { id: 'm', value: 1, to: [['s.gain', 1, 0], ['master.gain', 0.5, 0.25]] };
    const data = await render(sineSong(note, { macros: [macro] }));
    expect(rms(data, 0.2, 0.8)).toBeLessThan(1e-4);
    const half: Macro = { id: 'm', value: 0.5, to: [['s.gain', 1, 0], ['master.gain', 1, 0.5]] };
    const reference = level(await render(sineSong(note)), 0.2, 0.8, A3);
    expect(level(await render(sineSong(note, { macros: [half] })), 0.2, 0.8, A3) / reference).toBeCloseTo(0.5 * 0.75, 3);
  });

  it('follows its automation lane, and the target’s own lane is ignored', async () => {
    const song = sineSong([[0, 384, 57, 100]], {
      macros: [{ id: 'm', value: 0, to: [['s.osc1.level', 0, 1]] }],
      automation: {
        'macro.m': [[0, 1], [192, 1, 'step'], [193, 0.5, 'step']],
        's.osc1.level': [[0, 0]],
      },
    });
    const data = await render(song);
    expect(level(data, 0.2, 0.9, A3)).toBeGreaterThan(0.2);
    expect(level(data, 1.2, 1.9, A3) / level(data, 0.2, 0.9, A3)).toBeCloseTo(0.5, 2);
  });

  it('drives a stack zone’s params', async () => {
    const song = stackSong([{}, { transpose: 12 }], note, { macros: [{ id: 'm', value: 1, to: [['s.z2.gain', 1, 0]] }] });
    const data = await render(song);
    expect(level(data, 0.2, 0.8, A3)).toBeGreaterThan(0.2);
    expect(level(data, 0.2, 0.8, A4)).toBeLessThan(0.001);
  });
});

describe('note values', () => {
  // Two one-second notes; the second's level over its first 0.2 s, against the first's
  const notes: Song['tracks'][0]['notes'] = [[0, 192, 57, 100], [192, 192, 57, 100]];
  const onset = (data: Float32Array) => level(data, 1.02, 1.2, A3) / level(data, 0.02, 0.2, A3);

  it('take an automation lane’s value as each note starts', async () => {
    // A slow attack from the second note on: the first keeps its fast one
    const song = sineSong(notes, { automation: { 's.amp.attack': [[0, 0.005], [192, 2, 'step']] } });
    expect(onset(await render(song))).toBeLessThan(0.15);
    expect(onset(await render(sineSong(notes)))).toBeGreaterThan(0.9);
  });

  it('are set by a macro, and its lane', async () => {
    const macro: Macro = { id: 'm', value: 0, to: [['s.amp.attack', 0.005, 2, 'exp']] };
    expect(onset(await render(sineSong(notes, { macros: [macro] })))).toBeGreaterThan(0.9);
    const laned = sineSong(notes, { macros: [macro], automation: { 'macro.m': [[0, 0], [192, 1, 'step']] } });
    expect(onset(await render(laned))).toBeLessThan(0.15);
  });

  it('in a stack zone, by the zone’s path', async () => {
    const song = stackSong([{}], notes, { automation: { 's.z1.amp.attack': [[0, 0.005], [192, 2, 'step']] } });
    expect(onset(await render(song))).toBeLessThan(0.15);
  });
});

describe('stacks and macros, live', () => {
  it('applies edits in place, rebuilds when zones or targets change, and lets the game set macros', async () => {
    const ctx = new AudioContext();
    const song = stackSong([{}, { transpose: 12 }], [[0, 960, 57, 100]], { macros: [{ id: 'bright', value: 0.5, to: [['s.z1.gain', 0, 1]] }] });
    const player = new SongPlayer(ctx);
    player.load(song);
    player.play();
    const internals = () => (player as unknown as { built: BuiltSong }).built;
    const built = internals();
    const stack = song.patches.stack as StackPatch;

    // Zone ranges, levels and mutes, and macro values and ranges: in place
    const zones: Zone[] = [{ ...stack.zones[0], keys: [0, 60] }, { ...stack.zones[1], gain: 0.5, mute: true }];
    const edited: Song = { ...song, patches: { ...song.patches, stack: { type: 'stack', zones } }, macros: [{ id: 'bright', value: 0.8, to: [['s.z1.gain', 0.2, 0.6]] }] };
    player.update(edited);
    expect(internals()).toBe(built);
    expect(built.params.get('s.z2.gain')!.value).toBe(0.5);
    expect(built.params.get('macro.bright')!.value).toBe(0.8);
    // A driven value keeps the song's value in the registry, but the macro sets the param
    expect(built.params.get('s.z1.gain')!.driven).toBe('bright');

    // A zone's patch values reach the zone's synth
    player.update({ ...edited, patches: { ...edited.patches, sine: { ...SINE, amp: { ...SINE.amp, level: 0.3 } } } });
    expect(internals()).toBe(built);
    expect(built.params.get('s.z1.amp.level')!.value).toBe(0.3);

    // The game moves a macro
    expect(player.setMacro('bright', 0.1, { fade: 0 })).toBe(true);
    expect(player.setMacro('nothing', 1)).toBe(false);
    expect(player.macros.map(m => m.id)).toEqual(['bright']);

    // Another zone, or another macro target: a rebuild
    const third: Zone = { id: 'z3', patch: 'sine', transpose: 24 };
    player.update({ ...edited, patches: { ...edited.patches, stack: { type: 'stack', zones: [...zones, third] } } });
    const rebuilt = internals();
    expect(rebuilt).not.toBe(built);
    expect(rebuilt.params.get('s.z3.amp.level')).toBeDefined();
    player.update({ ...rebuilt.song, macros: [{ id: 'bright', value: 0.8, to: [['s.z1.gain', 0.2, 0.6], ['s.z3.gain', 1, 0]] }] });
    expect(internals()).not.toBe(rebuilt);
    expect(internals().params.get('s.z3.gain')!.driven).toBe('bright');

    // Live notes play the stack
    player.noteOn('s', 64, 100);
    player.noteOff('s', 64);
    player.dispose();
    await ctx.close();
  });
});
