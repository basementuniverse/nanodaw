import { songEnd, type AutoPoint, type MeterPoint, type Note, type Song, type TempoPoint, type Tick } from '@basementuniverse/song-runtime';

// Edits to time itself, over every track at once, like a DAW's "remove
// bars between locators": delete a range and close the gap, insert empty
// time, duplicate a range, or keep only a range. Notes, the tempo and meter
// maps, automation, markers, the loop and the end all move together, and
// whatever tempo, meter or automation value was in force carries on.

type Point = [tick: Tick, ...rest: unknown[]];

/** The point in force at a tick, as a new point there; ramps are interpolated */
function pointAt<P extends Point>(points: P[], tick: Tick): P | null {
  let before: P | null = null;
  let after: P | null = null;
  for (const p of points) {
    if (p[0] <= tick) before = p;
    else {
      after = p;
      break;
    }
  }
  if (!before) return null;
  const value = before[1];
  const curve = after?.[2];
  if (after && typeof value === 'number' && typeof after[1] === 'number' && (curve === 'lin' || curve === 'exp')) {
    const x = (tick - before[0]) / (after[0] - before[0]);
    const to = after[1];
    const v = curve === 'exp' && value > 0 && to > 0 ? value * Math.pow(to / value, x) : value + (to - value) * x;
    return [tick, Math.round(v * 1000) / 1000, ...before.slice(2, 2)] as unknown as P;
  }
  // Keep everything but the curve (which says how to reach the point, not what it is)
  const copy = [tick, ...before.slice(1)] as P;
  if (copy.length > 2 && (copy[2] === 'lin' || copy[2] === 'exp' || copy[2] === 'step')) copy.length = 2;
  return copy;
}

/** Drop points that change nothing, and keep one point per tick (the last) */
function tidy<P extends Point>(points: P[]): P[] {
  const out: P[] = [];
  for (const p of [...points].sort((a, b) => a[0] - b[0])) {
    if (out.length && out[out.length - 1][0] === p[0]) out[out.length - 1] = p;
    else out.push(p);
  }
  return out.filter((p, i) => {
    if (i === 0) return true;
    const prev = out[i - 1];
    // A step to the same value is redundant
    return p.length !== prev.length || p.slice(1).some((v, j) => v !== prev[j + 1]) || (p[2] !== undefined && p[2] !== 'step');
  });
}

/**
 * Map every point list in the song (tempo, meter, each automation lane)
 * through a function, which also gets the same list from another song
 * (the song before an earlier step), by key.
 */
function mapPoints(
  song: Song,
  map: <P extends Point>(points: P[], fill: boolean, key: string) => P[],
): Pick<Song, 'tempo' | 'meter' | 'automation'> {
  const automation = song.automation
    ? Object.fromEntries(Object.entries(song.automation).map(([path, points]) => [path, map(points as AutoPoint[], false, `auto:${path}`)]))
    : undefined;
  return {
    tempo: map(song.tempo as TempoPoint[], true, 'tempo'),
    meter: map(song.meter as MeterPoint[], true, 'meter'),
    ...(automation ? { automation } : {}),
  };
}

function listOf(song: Song, key: string): Point[] {
  if (key === 'tempo') return song.tempo as Point[];
  if (key === 'meter') return song.meter as Point[];
  return (song.automation?.[key.slice(5)] ?? []) as Point[];
}

function withEnds(song: Song, mapTick: (t: Tick) => Tick): Partial<Song> {
  const out: Partial<Song> = {};
  if (song.end !== undefined) out.end = mapTick(song.end);
  if (song.loop) {
    const loop: [Tick, Tick] = [mapTick(song.loop[0]), mapTick(song.loop[1])];
    out.loop = loop[1] > loop[0] ? loop : undefined;
  }
  if (song.markers) out.markers = song.markers.map(m => ({ ...m, tick: mapTick(m.tick) }));
  return out;
}

function clean(song: Song): Song {
  const out = { ...song };
  if (out.loop === undefined) delete out.loop;
  if (out.markers && !out.markers.length) delete out.markers;
  return out;
}

/**
 * Remove a range and close the gap. Notes that start in it go; notes that
 * start before it and sound into it are shortened by the gap.
 */
export function deleteTime(song: Song, from: Tick, to: Tick): Song {
  const length = to - from;
  if (length <= 0) return song;
  const mapTick = (t: Tick) => (t < from ? t : t < to ? from : t - length);
  const tracks = song.tracks.map(track => {
    const notes: Note[] = [];
    for (const n of track.notes) {
      const [tick, len, key, vel] = n;
      const end = tick + len;
      if (tick >= to) notes.push([tick - length, len, key, vel]);
      else if (tick < from) notes.push(end <= from ? n : [tick, Math.max(1, end <= to ? from - tick : len - length), key, vel]);
    }
    return { ...track, notes };
  });
  const points = mapPoints(song, (list, fill) => {
    // What was in force at the end of the range now starts where it began
    const carry = pointAt(list, to);
    const kept = list.filter(p => p[0] < from || p[0] >= to).map(p => (p[0] >= to ? ([p[0] - length, ...p.slice(1)] as typeof p) : p));
    if (carry && (fill || list.some(p => p[0] >= from))) kept.push([from, ...carry.slice(1)] as typeof carry);
    return tidy(kept);
  });
  const markers = song.markers?.filter(m => m.tick < from || m.tick >= to);
  return clean({ ...song, ...points, tracks, ...withEnds({ ...song, markers }, mapTick) });
}

/** Insert empty time; whatever was in force just before it carries on through it */
export function insertTime(song: Song, at: Tick, length: Tick): Song {
  if (length <= 0) return song;
  const mapTick = (t: Tick) => (t >= at ? t + length : t);
  const tracks = song.tracks.map(track => ({
    ...track,
    notes: track.notes.map((n): Note => (n[0] >= at ? [n[0] + length, n[1], n[2], n[3]] : n)),
  }));
  const points = mapPoints(song, list => {
    const shifted = list.map(p => (p[0] >= at && p[0] > 0 ? ([p[0] + length, ...p.slice(1)] as typeof p) : p));
    if (!list.some(p => p[0] >= at)) return list;
    // Hold what was in force just before `at` through the gap. A change exactly
    // at `at` now comes after the gap; a ramp across `at` pauses for it.
    const exact = list.some(p => p[0] === at);
    const held = exact ? pointAt(list, at - 1) : pointAt(list, at);
    if (held) {
      shifted.push([at, ...held.slice(1)] as typeof held);
      if (!exact) shifted.push([at + length, ...held.slice(1)] as typeof held);
    }
    return tidy(shifted);
  });
  // The end moves only if it's past the insertion point
  const end = song.end !== undefined && song.end >= at ? { end: song.end + length } : {};
  return clean({ ...song, ...points, tracks, ...withEnds(song, mapTick), ...end });
}

/** Copy a range and insert the copy straight after it */
export function duplicateTime(song: Song, from: Tick, to: Tick): Song {
  const length = to - from;
  if (length <= 0) return song;
  const opened = insertTime(song, to, length);
  const tracks = opened.tracks.map((track, i) => {
    const copies = song.tracks[i].notes
      .filter(n => n[0] >= from && n[0] < to)
      .map((n): Note => [n[0] + length, Math.min(n[1], to - n[0]), n[2], n[3]]);
    if (!copies.length) return track;
    return { ...track, notes: [...track.notes, ...copies].sort((a, b) => a[0] - b[0] || a[2] - b[2]) };
  });
  const points = mapPoints(opened, (list, _fill, key) => {
    const original = listOf(song, key);
    const inside = original.filter(p => p[0] > from && p[0] < to);
    const start = pointAt(original, from);
    const before = pointAt(original, to - 1);
    // Nothing changes inside the range, and the copy starts as the original ends: nothing to do
    if (!inside.length && (!start || !before || start.slice(1).every((v, i) => v === before[i + 1]))) return list;
    const out: Point[] = [...list];
    // The copy starts as the original did, and changes as it did
    if (start) out.push([to, ...start.slice(1)]);
    for (const p of inside) out.push([p[0] + length, ...p.slice(1)]);
    // After the copy, what was in force at the end of the original carries on
    const after = pointAt(original, to);
    if (after && !original.some(p => p[0] === to)) out.push([to + length, ...after.slice(1)]);
    return tidy(out as typeof list);
  });
  const markers = song.markers?.length
    ? [...(opened.markers ?? []), ...song.markers.filter(m => m.tick >= from && m.tick < to).map(m => ({ ...m, tick: m.tick + length }))].sort((a, b) => a.tick - b.tick)
    : opened.markers;
  return clean({ ...opened, ...points, tracks, ...(markers ? { markers } : {}) });
}

/** Keep only a range: it becomes the whole song, starting at 0 */
export function keepTime(song: Song, from: Tick, to: Tick): Song {
  if (to <= from) return song;
  const end = Math.max(songEnd(song), to);
  const trimmed = to < end ? deleteTime(song, to, end + 1) : song;
  const kept = from > 0 ? deleteTime(trimmed, 0, from) : trimmed;
  return { ...kept, end: to - from };
}

/** Remove the notes that start in a range, from some tracks or all of them; time stays */
export function clearNotes(song: Song, from: Tick, to: Tick, trackIds?: string[]): Song {
  let changed = false;
  const tracks = song.tracks.map(track => {
    if (trackIds && !trackIds.includes(track.id)) return track;
    const notes = track.notes.filter(n => n[0] < from || n[0] >= to);
    if (notes.length === track.notes.length) return track;
    changed = true;
    return { ...track, notes };
  });
  return changed ? { ...song, tracks } : song;
}

/** Set (or clear, with null) the loop the game plays */
export function setSongLoop(song: Song, loop: [Tick, Tick] | null): Song {
  if (!loop) {
    if (!song.loop) return song;
    const { loop: _, ...rest } = song;
    return rest;
  }
  if (song.loop && song.loop[0] === loop[0] && song.loop[1] === loop[1]) return song;
  return { ...song, loop };
}

/** Set where the song ends; null goes back to the end of the last note */
export function setSongEnd(song: Song, end: Tick | null): Song {
  if (end === null) {
    if (song.end === undefined) return song;
    const { end: _, ...rest } = song;
    return rest;
  }
  return song.end === end ? song : { ...song, end };
}

/** Replace the tempo map with one tempo; notes keep their bars and beats */
export function flattenTempo(song: Song, bpm: number): Song {
  if (song.tempo.length === 1 && song.tempo[0][1] === bpm) return song;
  return { ...song, tempo: [[0, bpm]] };
}
