import { DEFAULT_ARP, usedPatches, type AnyPatch, type Arp, type AutoPoint, type Edge, type FmPatch, type MacroTarget, type Master, type Note, type Patch, type Song, type StackPatch, type SubtractivePatch, type Track, type WavetablePatch, type Zone } from '@basementuniverse/song-runtime';
import { moveTargets, withoutTargets } from './macro-edits';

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

const ARP_DEFAULTS: Partial<Record<keyof Arp, unknown>> = { steps: 'x', gate: 0.5, octaves: 1, bypass: false };

/** Change a track's arpeggiator (adding one with the defaults if it has none), or take it away with null */
export function setArp(song: Song, id: string, change: Partial<Arp> | null): Song {
  const track = song.tracks.find(t => t.id === id);
  if (!track) return song;
  if (!change) return updateTrack(song, id, { arp: undefined });
  const arp: Partial<Arp> = { ...(track.arp ?? DEFAULT_ARP), ...change };
  for (const key of Object.keys(arp) as (keyof Arp)[]) if (arp[key] === undefined || arp[key] === ARP_DEFAULTS[key]) delete arp[key];
  const old = track.arp;
  if (old && (Object.keys(arp) as (keyof Arp)[]).every(k => arp[k] === old[k]) && Object.keys(old).length === Object.keys(arp).length) return song;
  return updateTrack(song, id, { arp: arp as Arp });
}

/** What a click on a step turns it into: play, accent, rest, hold on, and round again */
const ARP_CYCLE = ['x', 'X', '-', '_'];

/** The longest arpeggiator rhythm the format takes */
export const MAX_ARP_STEPS = 64;

/** A rhythm with step `index` moved on through the cycle (back, with `back`) */
export function cycleStep(steps: string, index: number, back = false): string {
  const at = ARP_CYCLE.indexOf(steps[index]);
  const next = ARP_CYCLE[(at + (back ? ARP_CYCLE.length - 1 : 1)) % ARP_CYCLE.length];
  return steps.slice(0, index) + next + steps.slice(index + 1);
}

/** A rhythm a step longer (twice as long, with `double`), or a step shorter with `by` −1 */
export function resizeSteps(steps: string, by: 1 | -1, double = false): string {
  if (by < 0) return steps.length > 1 ? steps.slice(0, -1) : steps;
  if (double) return steps.length * 2 <= MAX_ARP_STEPS ? steps + steps : steps;
  return steps.length < MAX_ARP_STEPS ? steps + 'x' : steps;
}

/** The track's arpeggiator, if it has one */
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

/** The tracks that play a patch: as their own patch, or in a zone of their stack */
export function patchUsers(song: Song, name: string): Track[] {
  return song.tracks.filter(t => {
    if (t.patch === name) return true;
    const patch = song.patches[t.patch];
    return patch?.type === 'stack' && patch.zones.some(z => z.patch === name);
  });
}

/** The stacks with a zone that plays a patch */
export function stacksUsing(song: Song, name: string): string[] {
  return Object.entries(song.patches)
    .filter(([, p]) => p.type === 'stack' && p.zones.some(z => z.patch === name))
    .map(([n]) => n);
}

/** Patches nothing plays: no track, and no stack a track plays */
export function unusedPatches(song: Song): string[] {
  const used = usedPatches(song);
  return Object.keys(song.patches).filter(name => !used.has(name));
}

/** Delete every patch nothing plays */
export function removeUnusedPatches(song: Song): Song {
  const unused = unusedPatches(song);
  if (!unused.length) return song;
  const patches = { ...song.patches };
  for (const name of unused) delete patches[name];
  return { ...song, patches };
}

/** "pad", "pad 2", "pad 3"...: a patch name not used yet */
export function freePatchName(song: Song, base: string): string {
  const stem = base.replace(/ \d+$/, '');
  if (!song.patches[stem]) return stem;
  for (let i = 2; ; i++) if (!song.patches[`${stem} ${i}`]) return `${stem} ${i}`;
}

/** Add a patch, optionally giving it to a track */
export function addPatch(song: Song, name: string, patch: AnyPatch, trackId?: string): Song {
  const next = { ...song, patches: { ...song.patches, [name]: patch } };
  return trackId ? updateTrack(next, trackId, { patch: name }) : next;
}

/** Rename a patch, and every track's and zone's reference to it */
export function renamePatch(song: Song, from: string, to: string): Song {
  if (from === to || !song.patches[from] || song.patches[to]) return song;
  // Keep the order of patches, so the file diffs cleanly
  const patches = Object.fromEntries(
    Object.entries(song.patches).map(([k, v]): [string, AnyPatch] => [
      k === from ? to : k,
      v.type === 'stack' && v.zones.some(z => z.patch === from) ? { ...v, zones: v.zones.map(z => (z.patch === from ? { ...z, patch: to } : z)) } : v,
    ]),
  );
  return { ...song, patches, tracks: song.tracks.map(t => (t.patch === from ? { ...t, patch: to } : t)) };
}

/** Delete a patch that no track or stack uses */
export function deletePatch(song: Song, name: string): Song {
  if (!song.patches[name] || song.tracks.some(t => t.patch === name) || stacksUsing(song, name).length) return song;
  const patches = { ...song.patches };
  delete patches[name];
  return { ...song, patches };
}

// ---- adding tracks -------------------------------------------------------------

/** Ids a track can't take: other tracks', nodes', and the reserved ones */
function takenIds(song: Song): Set<string> {
  return new Set([...song.tracks.map(t => t.id), ...Object.keys(song.nodes), 'master', 'macro']);
}

/** "t1", "t2", ...; or for a copy of "lead", "lead-2", "lead-3"...: a track id not used yet */
export function freeTrackId(song: Song, copyOf?: string): string {
  const taken = takenIds(song);
  if (!copyOf) {
    for (let i = 1; ; i++) if (!taken.has(`t${i}`)) return `t${i}`;
  }
  const stem = copyOf.replace(/-\d+$/, '');
  for (let i = 2; ; i++) if (!taken.has(`${stem}-${i}`)) return `${stem}-${i}`;
}

/** "Track 1", "Track 2"...; or for a copy of "Lead", "Lead copy", "Lead copy 2"...: a track name not used yet */
export function freeTrackName(song: Song, copyOf?: string): string {
  const taken = new Set(song.tracks.map(t => t.name));
  if (!copyOf) {
    for (let i = 1; ; i++) if (!taken.has(`Track ${i}`)) return `Track ${i}`;
  }
  const stem = `${copyOf.replace(/ copy( \d+)?$/, '')} copy`;
  if (!taken.has(stem)) return stem;
  for (let i = 2; ; i++) if (!taken.has(`${stem} ${i}`)) return `${stem} ${i}`;
}

/** Put a track straight after another (or at the end) */
function insertTrack(song: Song, track: Track, after?: string): Track[] {
  const index = after === undefined ? -1 : song.tracks.findIndex(t => t.id === after);
  const tracks = song.tracks.slice();
  tracks.splice(index < 0 ? tracks.length : index + 1, 0, track);
  return tracks;
}

/** Place a new track's routing node under another's, if that one was moved by hand */
function placeUnder(song: Song, id: string, model: string | undefined): Song {
  const at = model === undefined ? undefined : dawUi(song).graph?.[model];
  return at ? setGraphPositions(song, { [id]: [at[0], at[1] + 76] }) : song;
}

/**
 * Add an empty track playing the basic patch (adding it, if the song has
 * none), after another track or at the end. It's routed like that track
 * (or the first track), or straight to master. Returns the song and the
 * new track's id.
 */
export function addTrack(song: Song, after?: string): { song: Song; id: string } {
  const id = freeTrackId(song);
  let patch = Object.entries(song.patches).find(([name, p]) => name === 'basic' && p.type !== 'stack')?.[0];
  let next = song;
  if (!patch) {
    patch = freePatchName(song, 'basic');
    next = addPatch(song, patch, BASIC_PATCH);
  }
  const model = song.tracks.find(t => t.id === after) ?? song.tracks[0];
  const sends = model ? song.edges.filter(([from]) => from === model.id) : [];
  const edges: Edge[] = sends.length ? sends.map(([, to, gain]): Edge => (gain === undefined ? [id, to] : [id, to, gain])) : [[id, 'master']];
  next = {
    ...next,
    tracks: insertTrack(song, { id, name: freeTrackName(song), patch, notes: [] }, after),
    edges: [...song.edges, ...edges],
  };
  return { song: placeUnder(next, id, after), id };
}

/**
 * Copy a track, straight after it: its notes, settings, routing,
 * automation and macro targets. The copy plays the same patch. Returns the
 * song and the copy's id (null if there's no such track).
 */
export function duplicateTrack(song: Song, id: string): { song: Song; id: string | null } {
  const old = song.tracks.find(t => t.id === id);
  if (!old) return { song, id: null };
  const copyId = freeTrackId(song, id);
  const track: Track = { ...old, id: copyId, name: freeTrackName(song, old.name), notes: old.notes.map(n => n.slice() as Note) };
  // A path that belongs to the track ("lead.gain", "lead>reverb"), renamed for the copy
  const rename = (path: string) => (path.startsWith(`${id}.`) || path.startsWith(`${id}>`) ? copyId + path.slice(id.length) : null);
  // Each copied edge, point list and target goes just after its original, so the file reads in order
  let next: Song = {
    ...song,
    tracks: insertTrack(song, track, id),
    edges: song.edges.flatMap((e): Edge[] => (e[0] === id ? [e, [copyId, ...e.slice(1)] as Edge] : [e])),
  };
  if (song.automation) {
    next.automation = Object.fromEntries(
      Object.entries(song.automation).flatMap(([path, points]) => {
        const to = rename(path);
        return to ? [[path, points], [to, points.map(p => p.slice() as AutoPoint)]] : [[path, points]];
      }),
    );
  }
  if (song.macros?.some(m => m.to.some(t => rename(t[0])))) {
    next.macros = song.macros.map(m => ({
      ...m,
      to: m.to.flatMap((t): MacroTarget[] => {
        const to = rename(t[0]);
        return to ? [t, [to, ...t.slice(1)] as MacroTarget] : [t];
      }),
    }));
  }
  return { song: placeUnder(next, copyId, id), id: copyId };
}

/** Delete a track, with its routing and automation */
export function deleteTrack(song: Song, id: string): Song {
  if (!song.tracks.some(t => t.id === id)) return song;
  const next: Song = {
    ...song,
    tracks: song.tracks.filter(t => t.id !== id),
    edges: song.edges.filter(([from, to]) => from !== id && to !== id),
  };
  const gone = (path: string) => path.startsWith(`${id}.`) || path.startsWith(`${id}>`);
  if (song.automation) next.automation = Object.fromEntries(Object.entries(song.automation).filter(([path]) => !gone(path)));
  return withoutTargets(next, gone);
}

// ---- stacks -------------------------------------------------------------------

/** A zone id from a patch name ("warm pad" → "warm-pad"), not used yet in the stack */
export function freeZoneId(stack: StackPatch, patchName: string): string {
  const base = patchName.trim().replace(/[\s.>]+/g, '-').replace(/^-|-$/g, '') || 'zone';
  const taken = new Set(stack.zones.map(z => z.id));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}${i}`)) return `${base}${i}`;
}

function stackOf(song: Song, name: string): StackPatch | null {
  const patch = song.patches[name];
  return patch?.type === 'stack' ? patch : null;
}

const ZONE_DEFAULTS: Partial<Record<keyof Zone, unknown>> = { gain: 1, pan: 0, transpose: 0, mute: false };

/** Change a zone's patch, range, transpose, level, pan or mute. `undefined` (or the default) leaves a value out */
export function setZone(song: Song, stackName: string, zoneId: string, change: Partial<Omit<Zone, 'id'>>): Song {
  const stack = stackOf(song, stackName);
  const index = stack?.zones.findIndex(z => z.id === zoneId) ?? -1;
  if (!stack || index < 0) return song;
  const old = stack.zones[index];
  const zone: Partial<Zone> = { ...old, ...change };
  let changed = false;
  for (const key of Object.keys(change) as (keyof Zone)[]) {
    const v = zone[key];
    const full = (key === 'keys' || key === 'velocity') && Array.isArray(v) && v[0] <= 0 && v[1] >= 127;
    if (v === undefined || v === ZONE_DEFAULTS[key] || full) delete zone[key];
    if (JSON.stringify(zone[key]) !== JSON.stringify(old[key])) changed = true;
  }
  if (!changed) return song;
  const zones = stack.zones.slice();
  zones[index] = zone as Zone;
  return { ...song, patches: { ...song.patches, [stackName]: { ...stack, zones } } };
}

/** Add a zone playing a patch, over every key; returns the song and the new zone's id */
export function addZone(song: Song, stackName: string, patchName: string, zone: Partial<Omit<Zone, 'id' | 'patch'>> = {}): { song: Song; id: string | null } {
  const stack = stackOf(song, stackName);
  const patch = song.patches[patchName];
  if (!stack || !patch || patch.type === 'stack') return { song, id: null };
  const id = freeZoneId(stack, patchName);
  const next: StackPatch = { ...stack, zones: [...stack.zones, { id, patch: patchName, ...zone }] };
  return { song: { ...song, patches: { ...song.patches, [stackName]: next } }, id };
}

/** Remove a zone (a stack keeps at least one), with the automation and macro targets of its values */
export function removeZone(song: Song, stackName: string, zoneId: string): Song {
  const stack = stackOf(song, stackName);
  if (!stack || stack.zones.length <= 1 || !stack.zones.some(z => z.id === zoneId)) return song;
  const next: Song = { ...song, patches: { ...song.patches, [stackName]: { ...stack, zones: stack.zones.filter(z => z.id !== zoneId) } } };
  const prefixes = song.tracks.filter(t => t.patch === stackName).map(t => `${t.id}.${zoneId}.`);
  const gone = (path: string) => prefixes.some(p => path.startsWith(p));
  if (next.automation && Object.keys(next.automation).some(gone)) {
    next.automation = Object.fromEntries(Object.entries(next.automation).filter(([path]) => !gone(path)));
  }
  return withoutTargets(next, gone);
}

/**
 * Give a track a new stack with one zone playing its current patch, so it
 * sounds the same. Its patch values' automation and macro targets move
 * into the zone ("lead.filter.cutoff" → "lead.pad.filter.cutoff"). Returns
 * the song and the stack's name.
 */
export function makeStack(song: Song, trackId: string, name: string): { song: Song; zone: string | null } {
  const track = song.tracks.find(t => t.id === trackId);
  const patch = track && song.patches[track.patch];
  if (!track || !patch || patch.type === 'stack' || song.patches[name]) return { song, zone: null };
  const zone = freeZoneId({ type: 'stack', zones: [] }, track.patch);
  let next = addPatch(song, name, { type: 'stack', zones: [{ id: zone, patch: track.patch }] }, trackId);
  // The track's own level and pan stay; everything else was the patch's
  const own = (path: string) => path.startsWith(`${trackId}.`) && path !== `${trackId}.gain` && path !== `${trackId}.pan`;
  const rename = (path: string) => (own(path) ? `${trackId}.${zone}.${path.slice(trackId.length + 1)}` : null);
  if (next.automation && Object.keys(next.automation).some(own)) {
    next = { ...next, automation: Object.fromEntries(Object.entries(next.automation).map(([path, points]) => [rename(path) ?? path, points])) };
  }
  return { song: moveTargets(next, rename), zone };
}
