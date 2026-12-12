import type { Master, Song, SubtractivePatch, Track } from '@basementuniverse/song-runtime';

// Pure song edits: each takes a song and returns a new one, sharing what
// didn't change. Values equal to the format's defaults are left out, so
// saved files stay small and diff cleanly.

const TRACK_DEFAULTS: Partial<Record<keyof Track, unknown>> = { gain: 1, pan: 0, mute: false, transpose: 0 };

export function updateTrack(song: Song, id: string, patch: Partial<Omit<Track, 'id'>>): Song {
  const index = song.tracks.findIndex(t => t.id === id);
  if (index < 0) return song;
  const old = song.tracks[index];
  const track: Partial<Track> = { ...old, ...patch };
  let changed = false;
  for (const key of Object.keys(patch) as (keyof Track)[]) {
    if (track[key] === undefined || track[key] === TRACK_DEFAULTS[key]) delete track[key];
    if (track[key] !== old[key]) changed = true;
  }
  if (!changed) return song;
  const tracks = song.tracks.slice();
  tracks[index] = track as Track;
  return { ...song, tracks };
}

export function setMasterGain(song: Song, gain: number): Song {
  if ((song.master?.gain ?? 1) === gain) return song;
  const master: Master = { ...song.master, gain };
  if (gain === 1) delete master.gain;
  return { ...song, master };
}

/**
 * Set the tempo at the start of the song. A tempo map with changes is
 * scaled as a whole, so its ramps and steps keep their shape.
 */
export function setBpm(song: Song, bpm: number): Song {
  const first = song.tempo[0]?.[1] ?? 120;
  if (bpm === first || !(bpm > 0)) return song;
  const scale = bpm / first;
  const round = (v: number) => Math.round(v * 1000) / 1000;
  return {
    ...song,
    tempo: song.tempo.map(([tick, value, curve]) => (curve ? [tick, round(value * scale), curve] : [tick, round(value * scale)])),
  };
}

export function setTitle(song: Song, title: string): Song {
  return title === song.title ? song : { ...song, title };
}

// ---- editor data kept in the song (song.ui) --------------------------------

/** What the DAW keeps in `song.ui`. The runtime ignores it */
export interface DawUi {
  /** Routing graph node positions, by track or node id ("master" too) */
  graph?: Record<string, [number, number]>;
}

export function dawUi(song: Song): DawUi {
  const ui = song.ui;
  return ui && typeof ui === 'object' ? (ui as DawUi) : {};
}

export function setGraphPositions(song: Song, positions: Record<string, [number, number]>): Song {
  const ui = dawUi(song);
  return { ...song, ui: { ...ui, graph: { ...ui.graph, ...positions } } };
}

// ---- new songs -----------------------------------------------------------------

/** A plain, warm patch for new tracks; the patch editor (phase 3) changes it */
export const BASIC_PATCH: SubtractivePatch = {
  type: 'subtractive',
  osc1: { wave: 'saw', level: 0.5, detune: -5 },
  osc2: { wave: 'saw', level: 0.5, detune: 5 },
  filter: {
    type: 'lowpass',
    cutoff: 1200,
    resonance: 1,
    keyTrack: 0.5,
    env: { amount: 1.5, attack: 0.01, decay: 0.4, sustain: 0.3, release: 0.3 },
  },
  amp: { attack: 0.01, decay: 0.3, sustain: 0.7, release: 0.3, level: 0.4, velocity: 0.5 },
  drift: 3,
};

export function newSong(): Song {
  return {
    version: 1,
    title: 'Untitled',
    seed: Math.floor(Math.random() * 1e6),
    ppq: 480,
    tempo: [[0, 100]],
    meter: [[0, 4, 4]],
    end: 480 * 4 * 8,
    patches: { basic: BASIC_PATCH },
    tracks: [{ id: 't1', name: 'Track 1', patch: 'basic', notes: [] }],
    nodes: {
      delay: { type: 'delay', time: '1/8.', feedback: 0.3, pingPong: true, tone: 3000, lowCut: 150 },
      reverb: { type: 'reverb', decay: 3, size: 0.7, damping: 0.5, preDelay: 0.02, lowCut: 120 },
    },
    edges: [
      ['t1', 'master'],
      ['t1', 'delay', 0.15],
      ['t1', 'reverb', 0.3],
      ['delay', 'master', 0.5],
      ['reverb', 'master'],
    ],
  };
}
