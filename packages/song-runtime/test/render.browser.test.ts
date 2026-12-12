import { describe, expect, it } from 'vitest';
import { renderSong } from '../src/engine/render';
import { SongPlayer } from '../src/engine/SongPlayer';
import type { Edge, Song, SubtractivePatch } from '../src/format/types';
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

    // An effect change rebuilds, keeps playing, and keeps the solo
    player.setSolo(['lead']);
    const before = player.position;
    const [nodeId, node] = Object.entries(edited.nodes)[0];
    player.update({ ...edited, nodes: { ...edited.nodes, [nodeId]: { ...node, mix: 0.5 } } });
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
    expect(built.tracks[0].instrument.current).toBe(p1);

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
