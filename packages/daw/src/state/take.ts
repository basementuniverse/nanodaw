import { valueAt, type AutoPoint, type MeterPoint, type Note, type Song, type Tick } from '@basementuniverse/song-runtime';
import { snap, type Grid } from '../view/snap';
import { setTrackNotes } from './note-edits';

// The song edits a recording makes: notes played on the keyboard, and knob
// moves written into automation lanes. They're pure, so they're tested
// apart from the timing (audio/recorder.ts).

export interface NoteOptions {
  ppq: number;
  meter: MeterPoint[];
  /** Quantise the start to this grid ('off' to leave it) */
  grid: Grid;
  /** Where a loop jumps back from, for a note held across the jump */
  loopEnd: Tick | null;
}

/** The grid recorded notes are quantised to: the piano roll's, or sixteenths when it follows the zoom */
export function recordGrid(grid: Grid): Grid {
  return grid === 'auto' || grid === 'off' ? '1/16' : grid;
}

/** A recorded note, from the positions its key went down and up */
export function takeNote(key: number, velocity: number, start: Tick, end: Tick, options: NoteOptions): Note {
  const { ppq, meter, grid, loopEnd } = options;
  // Held across a loop's jump back: it ends where the loop does
  let length = end > start ? end - start : loopEnd !== null && loopEnd > start ? loopEnd - start : ppq / 8;
  length = Math.max(Math.round(ppq / 32), Math.round(length));
  const at = grid === 'off' ? Math.round(start) : snap(start, grid, ppq, meter, 1);
  return [Math.max(0, at), length, key, Math.max(1, Math.min(127, Math.round(velocity)))];
}

/** Add a recorded note to a track (unchanged if the track has gone) */
export function addTrackNote(song: Song, trackId: string, note: Note): Song {
  const track = song.tracks.find(t => t.id === trackId);
  return track ? setTrackNotes(song, trackId, [...track.notes, note]) : song;
}

/**
 * Add a knob position to a run of recorded points. Points closer together
 * than `gap` ticks are thinned: the newest one moves along instead.
 */
export function addPoint(points: AutoPoint[], tick: Tick, value: number, gap: Tick): AutoPoint[] {
  const n = points.length;
  if (n >= 2 && tick - points[n - 2][0] < gap) return [...points.slice(0, n - 1), [tick, value]];
  if (n >= 1 && tick <= points[n - 1][0]) return [...points.slice(0, n - 1), [points[n - 1][0], value]];
  return [...points, [tick, value]];
}

export interface Touch {
  /** Where the knob was first moved */
  start: Tick;
  /** The lane before the knob was moved (null: there wasn't one) */
  original: AutoPoint[] | null;
  /** The song's value before the knob was moved, for a new lane (null if it's synced to the tempo) */
  base: number | null;
  /** The knob's positions since */
  points: AutoPoint[];
}

/**
 * The lane while a knob is recorded ("latch"): the original up to where the
 * knob was first moved, then the knob's positions. From the first move
 * until it's released at `release` (where recording stops, or the loop's
 * end when it jumps back), the knob replaces what was there, holding its
 * last value. After that, the lane returns to the original over `gap` ticks.
 */
export function latchLane(touch: Touch, release: Tick | null, gap: Tick): AutoPoint[] {
  const { start, original, base, points } = touch;
  const before = original ? original.filter(p => p[0] < start) : [];
  // Hold the old value up to the first move, so nothing earlier changes
  const from = original?.length ? valueAt(original, start) : base;
  const head: AutoPoint[] = from === null || !Number.isFinite(from) ? [] : [[start, from]];
  const body = points.map((p, i): AutoPoint => (i === 0 && head.length && p[0] <= start ? [start + 1, p[1]] : p));
  const tail: AutoPoint[] = [];
  const last = body[body.length - 1];
  if (release !== null && last && release > last[0]) tail.push([release, last[1]]);
  if (release !== null && original?.length) {
    const back = Math.max(release, last?.[0] ?? release) + gap;
    tail.push([back, valueAt(original, back)], ...original.filter(p => p[0] > back));
  }
  return [...before, ...head, ...body, ...tail];
}
