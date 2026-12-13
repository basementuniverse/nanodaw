import type { FmPatch, Master, Patch, Song, SubtractivePatch, Track, WavetablePatch } from '@basementuniverse/song-runtime';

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

/** A plain FM patch: one carrier and a modulator at the same pitch, which softens as it sustains */
export const BASIC_FM: FmPatch = {
  type: 'fm',
  algorithm: 1,
  op1: { ratio: 1, level: 1, velocity: 0.5, env: { attack: 0.005, decay: 1, sustain: 0.6, release: 0.4 } },
  op2: { ratio: 1, level: 1.5, velocity: 0.5, env: { attack: 0, decay: 0.6, sustain: 0.3, release: 0.4 } },
  amp: { level: 0.2 },
};

/** Harmonic levels 1/n, as a saw has: the first `count` */
const sawHarmonics = (count: number) => Array.from({ length: count }, (_, h) => Math.round(100 / (h + 1)) / 100);

/** A plain wavetable patch: sine, saw and hollow (odd harmonics) frames, halfway through */
export const BASIC_WAVETABLE: WavetablePatch = {
  type: 'wavetable',
  table: {
    frames: [[1], sawHarmonics(16), sawHarmonics(16).map((v, h) => (h % 2 ? 0 : v))],
    position: 0.5,
  },
  osc1: { level: 1 },
  filter: { type: 'lowpass', cutoff: 4000, keyTrack: 0.5 },
  amp: { attack: 0.01, decay: 0.3, sustain: 0.7, release: 0.3, level: 0.3, velocity: 0.5 },
  drift: 2,
};

/** A new patch of each type */
export const BASIC_PATCHES: Record<Patch['type'], Patch> = { subtractive: BASIC_PATCH, fm: BASIC_FM, wavetable: BASIC_WAVETABLE };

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

// ---- patches -----------------------------------------------------------------

export type Path = (string | number)[];

/** Read a value at a path inside an object */
export function getIn(value: unknown, path: Path): unknown {
  let v = value as Record<string | number, unknown> | undefined;
  for (const key of path) v = v?.[key] as Record<string | number, unknown> | undefined;
  return v;
}

/**
 * Copy an object with one value changed, copying only along the path.
 * `undefined` deletes the key (array items are removed).
 */
export function setIn<T>(value: T, path: Path, next: unknown): T {
  if (!path.length) return next as T;
  const [key, ...rest] = path;
  const container = (value ?? (typeof key === 'number' ? [] : {})) as Record<string | number, unknown>;
  const child = setIn(container[key], rest, next);
  if (child === container[key] && (child !== undefined || !(key in container))) return value;
  if (Array.isArray(container)) {
    const copy = container.slice();
    if (child === undefined) copy.splice(key as number, 1);
    else copy[key as number] = child;
    return copy as T;
  }
  const copy = { ...container };
  if (child === undefined) delete copy[key];
  else copy[key] = child;
  return copy as T;
}

/** Change one value in a patch */
export function setPatchValue(song: Song, name: string, path: Path, value: unknown): Song {
  if (!song.patches[name]) return song;
  return setIn(song, ['patches', name, ...path], value);
}

/** The tracks that use a patch */
export function patchUsers(song: Song, name: string): Track[] {
  return song.tracks.filter(t => t.patch === name);
}

/** "pad", "pad 2", "pad 3"...: a patch name not used yet */
export function freePatchName(song: Song, base: string): string {
  const stem = base.replace(/ \d+$/, '');
  if (!song.patches[stem]) return stem;
  for (let i = 2; ; i++) if (!song.patches[`${stem} ${i}`]) return `${stem} ${i}`;
}

/** Add a patch, optionally giving it to a track */
export function addPatch(song: Song, name: string, patch: Patch, trackId?: string): Song {
  const next = { ...song, patches: { ...song.patches, [name]: patch } };
  return trackId ? updateTrack(next, trackId, { patch: name }) : next;
}

/** Rename a patch, and every track's reference to it */
export function renamePatch(song: Song, from: string, to: string): Song {
  if (from === to || !song.patches[from] || song.patches[to]) return song;
  // Keep the order of patches, so the file diffs cleanly
  const patches = Object.fromEntries(Object.entries(song.patches).map(([k, v]) => [k === from ? to : k, v]));
  return { ...song, patches, tracks: song.tracks.map(t => (t.patch === from ? { ...t, patch: to } : t)) };
}

/** Delete a patch that no track uses */
export function deletePatch(song: Song, name: string): Song {
  if (!song.patches[name] || patchUsers(song, name).length) return song;
  const patches = { ...song.patches };
  delete patches[name];
  return { ...song, patches };
}

/** Delete a track, with its routing and automation */
export function deleteTrack(song: Song, id: string): Song {
  if (!song.tracks.some(t => t.id === id)) return song;
  const next: Song = {
    ...song,
    tracks: song.tracks.filter(t => t.id !== id),
    edges: song.edges.filter(([from, to]) => from !== id && to !== id),
  };
  if (song.automation) {
    next.automation = Object.fromEntries(Object.entries(song.automation).filter(([path]) => !path.startsWith(`${id}.`) && !path.startsWith(`${id}>`)));
  }
  return next;
}
