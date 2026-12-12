import type { Note, Tick } from '@basementuniverse/song-runtime';

export interface NoteIndex {
  /** The notes in start order */
  notes: Note[];
  /** The longest note, so a search can start early enough to catch notes that began before the view */
  longest: Tick;
  lowKey: number;
  highKey: number;
}

const cache = new WeakMap<Note[], NoteIndex>();

/** Notes sorted for drawing; cached per notes array (songs are immutable, so arrays are too) */
export function noteIndex(notes: Note[]): NoteIndex {
  let index = cache.get(notes);
  if (index) return index;
  const sorted = notes.slice().sort((a, b) => a[0] - b[0] || a[2] - b[2]);
  let longest = 0;
  let lowKey = 127;
  let highKey = 0;
  for (const [, length, key] of sorted) {
    longest = Math.max(longest, length);
    lowKey = Math.min(lowKey, key);
    highKey = Math.max(highKey, key);
  }
  if (!sorted.length) [lowKey, highKey] = [60, 72];
  index = { notes: sorted, longest, lowKey, highKey };
  cache.set(notes, index);
  return index;
}

/** Indexes [from, to) of the notes that overlap a range of ticks */
export function visibleRange(index: NoteIndex, from: Tick, to: Tick): [number, number] {
  const { notes } = index;
  const first = lowerBound(notes, from - index.longest);
  const last = lowerBound(notes, to);
  return [first, last];
}

function lowerBound(notes: Note[], tick: Tick): number {
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid][0] < tick) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The note under a point, if any: the latest-starting one wins */
export function noteAt(index: NoteIndex, tick: Tick, key: number): Note | null {
  const [first, last] = visibleRange(index, tick, tick + 1);
  for (let i = last - 1; i >= first; i--) {
    const n = index.notes[i];
    if (n[2] === key && n[0] <= tick && n[0] + n[1] > tick) return n;
  }
  return null;
}
