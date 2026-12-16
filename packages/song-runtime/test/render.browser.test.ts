import { describe, expect, it } from 'vitest';
import { renderSong } from '../src/engine/render';
import { SongPlayer } from '../src/engine/SongPlayer';
import type { Edge, EqFx, Song, SubtractivePatch } from '../src/format/types';
import { TempoMap } from '../src/time/tempo-map';
import { smallSong } from './helpers';

// These run in Chrome: the same Web Audio engine the DAW and games use.

const SR = 48000;

function stats(buffer: AudioBuffer) {
  let peak = 0;
  let sum = 0;
  let nan = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const data = buffer.getChannelData(c);
    for (let i = 0; i < data.length; i++) {
      const v = data[i];
      if (!Number.isFinite(v)) nan++;
      peak = Math.max(peak, Math.abs(v));
      sum += v * v;
    }
  }
  return { peak, rms: Math.sqrt(sum / (buffer.length * buffer.numberOfChannels)), nan };
}

/** A song with one track playing a plain sine, straight to master, without a limiter */
function sineSong(notes: Song['tracks'][0]['notes'], patch: Partial<SubtractivePatch> = {}, extra: Partial<Song> = {}): Song {
  return {
    version: 1,
    title: 'Sine',
    ppq: 96,
    tempo: [[0, 120]],
    meter: [[0, 4, 4]],
    patches: {
      sine: {
        type: 'subtractive',
        osc1: { wave: 'sine', level: 1 },
        filter: { type: 'lowpass', cutoff: 20000 },
        amp: { attack: 0.005, decay: 0.1, sustain: 1, release: 0.02, level: 0.5, velocity: 0 },
        ...patch,
      },
    },
    tracks: [{ id: 's', name: 'Sine', patch: 'sine', notes }],
    nodes: {},
    edges: [['s', 'master']],
    master: { limiter: false },
    ...extra,
  };
}

/** Sample indexes where the signal rises above a threshold after a silence */
function onsets(data: Float32Array, threshold = 0.01, gap = 2000): number[] {
  const found: number[] = [];
  let quiet = gap;
  for (let i = 0; i < data.length; i++) {
    if (Math.abs(data[i]) > threshold) {
      if (quiet >= gap) found.push(i);
      quiet = 0;
    } else quiet++;
  }
  return found;
}

describe('renderSong', () => {
  it('renders the small song: not silent, no NaN, under full scale', async () => {
    const buffer = await renderSong(smallSong(), { sampleRate: SR });
    const s = stats(buffer);
    expect(s.nan).toBe(0);
    expect(s.peak).toBeLessThan(1);
    expect(s.rms).toBeGreaterThan(0.005);
    // Four beats at 120 bpm plus a beat, plus a 3 s tail
    expect(buffer.duration).toBeCloseTo(2.5 + 3, 1);
  });

  // Chrome's convolver and compressor leave differences around 1e-5 (−100 dB) between runs;
  // anything unseeded (phases, drift, impulse responses) would differ by far more
  it('renders the same samples every time, to within −90 dB', async () => {
    const a = await renderSong(smallSong(), { sampleRate: SR });
    const b = await renderSong(smallSong(), { sampleRate: SR });
    for (let c = 0; c < 2; c++) {
      const x = a.getChannelData(c);
      const y = b.getChannelData(c);
      let diff = 0;
      for (let i = 0; i < x.length; i++) diff = Math.max(diff, Math.abs(x[i] - y[i]));
      expect(diff).toBeLessThan(3e-5);
    }
  });

  it('starts notes where the tempo map says, through steps and ramps', async () => {
    const song = sineSong(
      [0, 1, 2, 3, 4, 5, 6, 7].map(beat => [beat * 96, 24, 69, 100]),
      {},
      { tempo: [[0, 120], [192, 120], [480, 60, 'lin'], [576, 90]] },
    );
    const buffer = await renderSong(song, { sampleRate: SR, tail: 0.5 });
    const map = new TempoMap(96, song.tempo);
    const found = onsets(buffer.getChannelData(0));
    expect(found.length).toBe(8);
    found.forEach((sample, beat) => {
      // Within 2 ms of where it should start (the attack ramps up from 0)
      expect(Math.abs(sample / SR - map.tickToSeconds(beat * 96))).toBeLessThan(0.002);
    });
  });

  it("doesn't click: sample steps stay within what a sine at that pitch can do", async () => {
    // Short, overlapping and stolen notes on a mono patch, the hard cases for clicks
    const notes: Song['tracks'][0]['notes'] = [];
    for (let i = 0; i < 24; i++) notes.push([i * 20, 15 + (i % 3) * 20, 57 + (i % 5), 100]);
    const buffer = await renderSong(sineSong(notes, { voices: 2 }), { sampleRate: SR, tail: 0.3 });
    const data = buffer.getChannelData(0);
    let step = 0;
    for (let i = 1; i < data.length; i++) step = Math.max(step, Math.abs(data[i] - data[i - 1]));
    // Two voices of amplitude 0.5 at up to 392 Hz: at most 2 · 0.5 · 2π · 392 / 48000 ≈ 0.051 per sample
    expect(step).toBeLessThan(0.06);
  });

  it('follows automation lanes', async () => {
    const song = sineSong([[0, 768, 69, 100]], {}, { automation: { 's.gain': [[0, 0], [768, 1]] } });
    const buffer = await renderSong(song, { sampleRate: SR, tail: 0 });
    const data = buffer.getChannelData(0);
    const rms = (from: number, to: number) => {
      let sum = 0;
      for (let i = from; i < to; i++) sum += data[i] * data[i];
      return Math.sqrt(sum / (to - from));
    };
    const quarter = Math.floor(data.length / 4);
    const levels = [0, 1, 2, 3].map(q => rms(q * quarter, (q + 1) * quarter));
    // A linear ramp: each quarter louder than the last, roughly in proportion
    for (let q = 1; q < 4; q++) expect(levels[q]).toBeGreaterThan(levels[q - 1]);
    expect(levels[3] / levels[1]).toBeGreaterThan(2);
  });

  it('runs every oscillator, LFO target and effect without NaN', async () => {
    const song = smallSong();
    song.patches.everything = {
      type: 'subtractive',
      voices: 1,
      glide: 0.05,
      osc1: { wave: 'pulse', level: 0.4, width: 0.25, unison: { voices: 3, detune: 20, spread: 0.8 } },
      osc2: { wave: 'noise', level: 0.1 },
      osc3: { wave: 'triangle', level: 0.4, octave: -1 },
      filter: { type: 'bandpass', slope: 24, cutoff: 1200, resonance: 3, env: { amount: -1, attack: 0, decay: 0.2, sustain: 0.5, release: 0.1 } },
      amp: { attack: 0.01, decay: 0.1, sustain: 0.8, release: 0.2, level: 0.6 },
      lfo1: { wave: 'random', rate: '1/8', mode: 'note', fade: 0.1, to: [['pitch', 20], ['amp', 0.5], ['osc1.width', 0.2], ['resonance', 1]] },
      lfo2: { wave: 'square', rate: 3, to: [['pan', 0.5], ['amp', 0.3], ['osc3.level', 0.2], ['cutoff', 1]] },
    };
    song.tracks.push({ id: 'x', name: 'Everything', patch: 'everything', notes: [[0, 150, 48, 100], [100, 200, 55, 60], [300, 96, 43, 127]] });
    song.edges.push(['x', 'master'], ['x', 'delay', 0.5]);
    song.tempo = [[0, 120], [192, 90, 'lin']];
    const s = stats(await renderSong(song, { sampleRate: SR }));
    expect(s.nan).toBe(0);
    expect(s.rms).toBeGreaterThan(0.005);
  });

  it('runs the filter, EQ, drive, compressor and phaser without NaN, and they do something', async () => {
    const notes: Song['tracks'][0]['notes'] = [[0, 384, 48, 100], [0, 384, 55, 100], [192, 192, 64, 100]];
    const dry = stats(await renderSong(sineSong(notes, { osc1: { wave: 'saw', level: 1 } }), { sampleRate: SR, tail: 0.2 }));
    const chain: Song['nodes'] = {
      f: { type: 'filter', mode: 'lowpass', slope: 24, cutoff: 600, resonance: 2, lfo: { rate: '1/4', depth: 1 } },
      e: { type: 'eq', low: 3, mid: -4, high: -12 },
      d: { type: 'drive', drive: 8, tone: 6000, level: 0.5 },
      c: { type: 'compressor', threshold: -24, ratio: 4 },
      p: { type: 'phaser', rate: 0.5, depth: 0.7, feedback: 0.5, stages: 6 },
    };
    const wet = sineSong(notes, { osc1: { wave: 'saw', level: 1 } }, {
      nodes: chain,
      edges: [['s', 'f'], ['f', 'e'], ['e', 'd'], ['d', 'c'], ['c', 'p'], ['p', 'master']],
      automation: { 'f.cutoff': [[0, 300], [384, 3000, 'exp']], 'p.mix': [[0, 0.2], [384, 0.6]] },
    });
    const s = stats(await renderSong(wet, { sampleRate: SR, tail: 0.2 }));
    expect(s.nan).toBe(0);
    expect(s.rms).toBeGreaterThan(0.005);
    expect(s.peak).toBeLessThan(2);
    expect(Math.abs(s.rms - dry.rms)).toBeGreaterThan(0.005);
  });

  it('a low-pass filter effect takes the highs out', async () => {
    const notes: Song['tracks'][0]['notes'] = [[0, 384, 72, 100]];
    const plain = sineSong(notes, { osc1: { wave: 'saw', level: 1 } });
    const filtered = sineSong(notes, { osc1: { wave: 'saw', level: 1 } }, {
      nodes: { f: { type: 'filter', mode: 'lowpass', cutoff: 200 } },
      edges: [['s', 'f'], ['f', 'master']],
    });
    const a = stats(await renderSong(plain, { sampleRate: SR }));
    const b = stats(await renderSong(filtered, { sampleRate: SR }));
    // C5 is 523 Hz, so a 200 Hz low-pass leaves little
    expect(b.rms).toBeLessThan(a.rms * 0.4);
  });

  it('keeps the limiter under full scale on a very loud song', async () => {
    const notes: Song['tracks'][0]['notes'] = [60, 64, 67, 72, 76].map(key => [0, 384, key, 127]);
    const song = sineSong(notes, { osc1: { wave: 'saw', level: 1 } }, { master: { gain: 4, limiter: true } });
    const s = stats(await renderSong(song, { sampleRate: SR, tail: 0.5 }));
    expect(s.peak).toBeLessThan(1);
    expect(s.peak).toBeGreaterThan(0.5);
  });
});

describe('SongPlayer (live)', () => {
  it('plays, reports its position, seeks, fades layers and stops', async () => {
    const ctx = new AudioContext();
    await ctx.resume();
    // Headless Chrome's audio clock takes a moment to start
    while (ctx.currentTime < 0.05) await new Promise(r => setTimeout(r, 20));
    const player = new SongPlayer(ctx);
    player.load(smallSong({ loop: [0, 192] }));
    let ended = false;
    player.onEnd = () => (ended = true);
    player.play();
    await new Promise(r => setTimeout(r, 400));
    expect(player.playing).toBe(true);
    // A two-beat loop at 120 bpm: after 0.4 s, somewhere inside it
    expect(player.position).toBeGreaterThan(0);
    expect(player.position).toBeLessThanOrEqual(192);
    player.setLayer('melody', 0, { fade: 0.1 });
    player.seek(96);
    player.setLoop(null);
    await new Promise(r => setTimeout(r, 2600));
    // Without the loop it runs to the end (4 beats from beat 1 = 2 s) and stops itself
    expect(ended).toBe(true);
    expect(player.playing).toBe(false);
    player.noteOn('lead', 60, 100);
    player.noteOff('lead', 60);
    player.dispose();
    await ctx.close();
  });

  it('jumps to a marker on the next bar line, beat or marker, without a gap', async () => {
    const ctx = new AudioContext();
    await ctx.resume();
    while (ctx.currentTime < 0.05) await new Promise(r => setTimeout(r, 20));
    // 240 bpm in 4/4 at 96 ppq: a beat is 0.25 s, a bar (384 ticks) 1 s
    const notes: Song['tracks'][0]['notes'] = Array.from({ length: 16 }, (_, i) => [i * 96, 96, 60 + (i % 8), 100]);
    const song = smallSong({
      tempo: [[0, 240]],
      automation: {},
      markers: [{ tick: 0, name: 'A' }, { tick: 768, name: 'B' }, { tick: 1152, name: 'C' }],
      tracks: [{ ...smallSong().tracks[0], notes }],
    });
    const player = new SongPlayer(ctx);
    player.load(song);
    expect(player.markers.map(m => m.name)).toEqual(['A', 'B', 'C']);
    expect(player.markerTick('C')).toBe(1152);
    expect(player.jump('B')).toBeNull(); // Not playing yet

    const windows: [number, number, number][] = [];
    player.onSchedule = (from, to, timeOf) => windows.push([from, to, timeOf(from)]);
    player.play();
    const start = player.startTime;
    await new Promise(r => setTimeout(r, 200));
    expect(player.jump('nowhere')).toBeNull();
    // To B, at the end of bar 1 (tick 384, 1 s in)
    const when = player.jump('B')!;
    expect(when).toBeCloseTo(start + 1, 3);
    await new Promise(r => setTimeout(r, (when - ctx.currentTime) * 1000 + 300));
    expect(player.position).toBeGreaterThan(768);
    expect(player.position).toBeLessThan(1152);
    // Scheduling ran up to 384, then carried on from 768 at that very time: no gap, no overlap
    const before = windows.filter(w => w[0] < 384);
    const after = windows.find(w => w[0] === 768)!;
    expect(Math.max(...before.map(w => w[1]))).toBe(384);
    expect(after[2]).toBeCloseTo(when, 6);

    // A beat away, back to A; a later call replaces it, and cancelling keeps playing straight on
    const position = player.position;
    const beat = player.jump('A', { at: 'beat' })!;
    expect(beat - ctx.currentTime).toBeLessThan(0.25 + 0.25);
    const atMarker = player.jump('A', { at: 'marker' })!;
    // The next marker after B is C, at 1152
    expect(atMarker).toBeGreaterThan(beat);
    player.cancelJump();
    await new Promise(r => setTimeout(r, 400));
    expect(player.position).toBeGreaterThan(position);
    player.dispose();
    await ctx.close();
  });

  it('applies edits live, and rebuilds only when it must', async () => {
    const ctx = new AudioContext();
    await ctx.resume();
    while (ctx.currentTime < 0.05) await new Promise(r => setTimeout(r, 20));
    const base = smallSong();
    const lead = base.tracks[0];
    const song: Song = { ...base, tracks: [lead, { ...lead, id: 'echo', name: 'Echo', pan: 0.4 }] };
    const player = new SongPlayer(ctx);
    player.load(song);
    player.play();
    // Reaching into the player to see what it did
    const internals = () => (player as unknown as { built: import('../src/graph/build').BuiltSong }).built;
    const built = internals();

    // Gain, notes, mute and send levels change in place
    const edited: Song = {
      ...song,
      tracks: [{ ...lead, gain: 0.25, notes: lead.notes.slice(1) }, { ...song.tracks[1], mute: true }],
      edges: song.edges.map(([from, to, level]): Edge => [from, to, from === 'lead' && to !== 'master' ? 0.1 : level]),
    };
    player.update(edited);
    expect(internals()).toBe(built);
    expect(built.params.get('lead.gain')!.value).toBe(0.25);
    expect(built.tracks[0].notes.length).toBe(lead.notes.length - 1);
    expect(player.song).toBe(edited);
    const send = edited.edges.find(([from, to]) => from === 'lead' && to !== 'master')!;
    expect(built.params.get(`${send[0]}>${send[1]}`)!.value).toBe(0.1);
    // Automated parameters keep following their lane
    player.update({ ...edited, patches: edited.patches });
    expect(internals()).toBe(built);

    // Solo mutes everything else; mutes stay as the song says. (A silent
    // track's gain node isn't processed, so its value can't be read back:
    // check which tracks the scheduler skips.)
    const skipped = () => [...(player as unknown as { scheduler: { skip: Set<string> } }).scheduler.skip].sort();
    player.setSolo(['echo']);
    expect(skipped()).toEqual(['echo', 'lead']);
    player.setSolo([]);
    expect(skipped()).toEqual(['echo']);

    // Effect values and automation change in place
    const [nodeId, node] = Object.entries(edited.nodes)[0];
    const knobbed: Song = { ...edited, nodes: { ...edited.nodes, [nodeId]: { ...node, mix: 0.5 } as typeof node } };
    player.update(knobbed);
    expect(internals()).toBe(built);
    expect(built.params.get(`${nodeId}.mix`)!.value).toBe(0.5);
    const lanes = () => [...(player as unknown as { scheduler: { lanes: Map<string, unknown> } }).scheduler.lanes.keys()].sort();
    const automated: Song = { ...knobbed, automation: { ...knobbed.automation, 'reverb.mix': [[0, 0.2], [192, 0.8]] } };
    player.update(automated);
    expect(internals()).toBe(built);
    expect(lanes()).toEqual(['lead.filter.cutoff', 'reverb.mix']);
    // A lane that's gone gives the param back to the song's value
    player.update({ ...knobbed, automation: {} });
    expect(internals()).toBe(built);
    expect(lanes()).toEqual([]);
    expect(built.params.get('lead.filter.cutoff')!.value).toBe(800);

    // A structural effect change rebuilds, keeps playing, and keeps the solo
    player.setSolo(['lead']);
    const before = player.position;
    player.update({ ...knobbed, nodes: { ...knobbed.nodes, reverb: { ...(knobbed.nodes.reverb as never as object), decay: 3 } as never } });
    expect(internals()).not.toBe(built);
    expect(player.playing).toBe(true);
    expect(player.position).toBeGreaterThanOrEqual(before);
    expect(skipped()).toEqual(['echo']);
    expect(internals().tracks[0].mute.gain.value).toBe(1);
    expect(internals().tracks[1].mute.gain.value).toBe(0);
    player.dispose();
    await ctx.close();
  });

  it('applies patch edits live: values, new oscillators and LFOs, synced rates', async () => {
    const ctx = new AudioContext();
    await ctx.resume();
    while (ctx.currentTime < 0.05) await new Promise(r => setTimeout(r, 20));
    const song = smallSong();
    const player = new SongPlayer(ctx);
    player.load(song);
    player.play();
    const internals = () => (player as unknown as { built: import('../src/graph/build').BuiltSong }).built;
    const built = internals();
    const lead = song.patches.lead as SubtractivePatch;

    // A value: no rebuild, and the registry has it (cutoff is automated in this song, so use resonance)
    const p1: SubtractivePatch = { ...lead, filter: { ...lead.filter, resonance: 4 } };
    player.update({ ...song, patches: { ...song.patches, lead: p1 } });
    expect(internals()).toBe(built);
    expect(built.params.get('lead.filter.resonance')!.value).toBe(4);
    expect((built.tracks[0].instrument as import('../src/synth/instrument').Instrument).current).toBe(p1);

    // Automated values keep following their lane
    player.update({ ...song, patches: { ...song.patches, lead: { ...p1, filter: { ...p1.filter, cutoff: 5000 } } } });
    expect(built.params.get('lead.filter.cutoff')!.value).not.toBe(5000);

    // A third oscillator, a different free LFO, and a synced rate
    const p2: SubtractivePatch = {
      ...p1,
      osc3: { wave: 'pulse', level: 0.3, width: 0.2 },
      lfo2: { wave: 'random', rate: '1/4', to: [['pan', 0.5], ['amp', 0.3]] },
    };
    player.update({ ...song, patches: { ...song.patches, lead: p2 } });
    expect(internals()).toBe(built);
    expect(built.params.get('lead.osc3.width')!.value).toBe(0.2);
    // 120 bpm: a quarter-note cycle is 2 Hz
    expect(built.params.get('lead.lfo2.rate')!.value).toBeCloseTo(2);
    expect(built.params.get('lead.lfo2.rate')!.synced?.value).toBe('1/4');
    player.update({ ...song, patches: { ...song.patches, lead: { ...p2, lfo2: { ...p2.lfo2!, rate: 0.5 } } } });
    expect(built.params.get('lead.lfo2.rate')!.synced).toBeUndefined();
    expect(built.params.get('lead.lfo2.rate')!.value).toBe(0.5);

    // Notes keep playing through all of it
    player.noteOn('lead', 64, 100);
    await new Promise(r => setTimeout(r, 300));
    player.noteOff('lead', 64);
    expect(player.playing).toBe(true);
    player.dispose();
    await ctx.close();
  });
});

describe('unison modes and EQ cuts', () => {
  /** The amplitude of one frequency in a channel, from 0.1 s to 0.9 s */
  function level(buffer: AudioBuffer, hz: number, channel = 0): number {
    const data = buffer.getChannelData(channel);
    const a = Math.floor(0.1 * SR);
    const n = Math.floor(0.9 * SR) - a;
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
  const A4: Song['tracks'][0]['notes'] = [[0, 192, 69, 100]];

  it('stacks octaves in octaves mode, and fifths in fifths mode', async () => {
    const octaves = await renderSong(sineSong(A4, { osc1: { wave: 'sine', level: 1, unison: { voices: 3, detune: 0, spread: 0, mode: 'octaves' } } }), { sampleRate: SR, tail: 0 });
    for (const hz of [220, 440, 880]) expect(level(octaves, hz)).toBeGreaterThan(0.1);
    expect(level(octaves, 660)).toBeLessThan(0.01);
    const fifths = await renderSong(sineSong(A4, { osc1: { wave: 'sine', level: 1, unison: { voices: 3, detune: 0, spread: 0, mode: 'fifths' } } }), { sampleRate: SR, tail: 0 });
    for (const hz of [440, 659.26, 880]) expect(level(fifths, hz)).toBeGreaterThan(0.1);
    expect(level(fifths, 220)).toBeLessThan(0.01);
  });

  it('plays only the centre copy at a blend of 0, as loud as one oscillator', async () => {
    const plain = stats(await renderSong(sineSong(A4), { sampleRate: SR, tail: 0 }));
    const blended = await renderSong(sineSong(A4, { osc1: { wave: 'sine', level: 1, unison: { voices: 5, detune: 50, spread: 1, blend: 0 } } }), { sampleRate: SR, tail: 0 });
    expect(stats(blended).rms).toBeCloseTo(plain.rms, 3);
    // No detuned copies: nothing at the outer copies' pitches (±25 cents)
    expect(level(blended, 440 * Math.pow(2, 25 / 1200))).toBeLessThan(0.02);
  });

  it('runs random mode, and blend on a pulse and a wavetable, without NaN', async () => {
    const song = sineSong([[0, 192, 57, 100], [0, 192, 64, 100]], {
      osc1: { wave: 'saw', level: 0.5, unison: { voices: 7, detune: 40, spread: 1, mode: 'random', blend: 0.6 } },
      osc2: { wave: 'pulse', level: 0.3, width: 0.3, unison: { voices: 4, detune: 20, spread: 0.5, mode: 'fifths', blend: 0.3 } },
    });
    song.patches.table = {
      type: 'wavetable',
      table: { frames: [[1], [1, 0.5, 0.3]], position: 0.5 },
      osc1: { level: 0.5, unison: { voices: 5, detune: 20, spread: 0.8, mode: 'octaves', blend: 0.5 } },
      amp: { attack: 0.01, decay: 0.1, sustain: 1, release: 0.05, level: 0.5 },
    };
    song.tracks.push({ id: 't', name: 'Table', patch: 'table', notes: [[0, 192, 60, 100]] });
    song.edges.push(['t', 'master']);
    const s = stats(await renderSong(song, { sampleRate: SR }));
    expect(s.nan).toBe(0);
    expect(s.rms).toBeGreaterThan(0.01);
  });

  it('a random spread is the same on every render', async () => {
    const song = sineSong(A4, { osc1: { wave: 'saw', level: 1, unison: { voices: 5, detune: 40, spread: 1, mode: 'random' } } });
    const a = (await renderSong(song, { sampleRate: SR, tail: 0 })).getChannelData(0);
    const b = (await renderSong(song, { sampleRate: SR, tail: 0 })).getChannelData(0);
    // Chrome's renders differ in the last bits of a float; a different spread would differ by far more
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff = Math.max(diff, Math.abs(a[i] - b[i]));
    expect(diff).toBeLessThan(1e-5);
  });

  it('cuts the lows and the highs, and 24 dB cuts more than 12', async () => {
    // Sines at 55 Hz, 880 Hz and 12.5 kHz (A1, A5 and G9)
    const notes: Song['tracks'][0]['notes'] = [[0, 192, 33, 100], [0, 192, 81, 100], [0, 192, 127, 100]];
    const through = async (eq: Partial<EqFx>) =>
      renderSong(sineSong(notes, {}, { nodes: { e: { type: 'eq', ...eq } }, edges: [['s', 'e'], ['e', 'master']] }), { sampleRate: SR, tail: 0 });
    const hzOf = (key: number) => 440 * Math.pow(2, (key - 69) / 12);
    const [low, mid, high] = [33, 81, 127].map(hzOf);
    const flat = await through({});
    const cut12 = await through({ lowCut: 220, highCut: 3500 });
    const cut24 = await through({ lowCut: 220, highCut: 3500, slope: 24 });
    // The middle passes untouched; each cut takes about 24 dB (12 dB/oct, two octaves) or 48 dB off its end
    expect(level(cut12, mid) / level(flat, mid)).toBeGreaterThan(0.9);
    for (const hz of [low, high]) {
      const db12 = 20 * Math.log10(level(cut12, hz) / level(flat, hz));
      const db24 = 20 * Math.log10(level(cut24, hz) / level(flat, hz));
      expect(db12).toBeLessThan(-18);
      expect(db24).toBeLessThan(db12 - 15);
    }
  });

  it('cuts are flat: no bump at the cutoff', async () => {
    const notes: Song['tracks'][0]['notes'] = [[0, 192, 69, 100]];
    const plain = await renderSong(sineSong(notes), { sampleRate: SR, tail: 0 });
    const cut = await renderSong(sineSong(notes, {}, { nodes: { e: { type: 'eq', lowCut: 440 } }, edges: [['s', 'e'], ['e', 'master']] }), { sampleRate: SR, tail: 0 });
    // A Butterworth high-pass is 3 dB down at its cutoff, never above
    expect(20 * Math.log10(level(cut, 440) / level(plain, 440))).toBeCloseTo(-3, 0);
  });
});
