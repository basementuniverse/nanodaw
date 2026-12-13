import type { Note, Song, Tick } from '@basementuniverse/song-runtime';

// Pure edits on one track's notes. A selection is a set of the note tuples
// themselves: edits return new tuples for the notes they change (and the
// selection, as those new tuples), and share every note they don't touch.

export type Selection = ReadonlySet<Note>;

export interface NotesResult {
  notes: Note[];
  selected: Set<Note>;
}

const clampVelocity = (v: number) => Math.max(1, Math.min(127, Math.round(v)));

/** Notes in start order, then by key: how the DAW stores them */
export function sortNotes(notes: Note[]): Note[] {
  return notes.slice().sort((a, b) => a[0] - b[0] || a[2] - b[2]);
}

/** Replace a track's notes */
export function setTrackNotes(song: Song, trackId: string, notes: Note[]): Song {
  const index = song.tracks.findIndex(t => t.id === trackId);
  if (index < 0 || song.tracks[index].notes === notes) return song;
  const tracks = song.tracks.slice();
  tracks[index] = { ...tracks[index], notes: sortNotes(notes) };
  return { ...song, tracks };
}

/** The notes to act on: the selection, or every note when nothing is selected */
export function targets(notes: Note[], selected: Selection): Selection {
  const chosen = notes.filter(n => selected.has(n));
  return chosen.length ? new Set(chosen) : new Set(notes);
}

/**
 * Apply `change` to each selected note. A change returns a new tuple, the
 * same one (unchanged), or null (delete it).
 */
export function mapSelected(notes: Note[], selected: Selection, change: (note: Note) => Note | null): NotesResult {
  const out: Note[] = [];
  const next = new Set<Note>();
  for (const note of notes) {
    if (!selected.has(note)) {
      out.push(note);
      continue;
    }
    const changed = change(note);
    if (!changed) continue;
    out.push(changed);
    next.add(changed);
  }
  return { notes: out, selected: next };
}

/** How far a selection can move without a note going before 0 or off the keyboard */
function clampMove(notes: Note[], selected: Selection, dt: Tick, dk: number): [Tick, number] {
  let first = Infinity;
  let low = 127;
  let high = 0;
  for (const n of notes) {
    if (!selected.has(n)) continue;
    first = Math.min(first, n[0]);
    low = Math.min(low, n[2]);
    high = Math.max(high, n[2]);
  }
  if (first === Infinity) return [0, 0];
  return [Math.max(-first, dt), Math.max(-low, Math.min(127 - high, dk))];
}

/** Move the selected notes in time and pitch */
export function moveNotes(notes: Note[], selected: Selection, dt: Tick, dk: number): NotesResult {
  const [t, k] = clampMove(notes, selected, dt, dk);
  if (!t && !k) return { notes, selected: new Set(notes.filter(n => selected.has(n))) };
  return mapSelected(notes, selected, ([tick, length, key, vel]) => [tick + t, length, key + k, vel]);
}

/** Copies of the selected notes, moved; the copies become the selection */
export function copyNotes(notes: Note[], selected: Selection, dt: Tick, dk: number): NotesResult {
  const [t, k] = clampMove(notes, selected, dt, dk);
  const copies: Note[] = notes.filter(n => selected.has(n)).map(([tick, length, key, vel]) => [tick + t, length, key + k, vel]);
  return { notes: [...notes, ...copies], selected: new Set(copies) };
}

/**
 * Move the selected notes' ends (or starts) by `delta`, keeping each at
 * least `minLength` long. Moving the start keeps the end where it is.
 */
export function resizeNotes(notes: Note[], selected: Selection, edge: 'start' | 'end', delta: Tick, minLength: Tick): NotesResult {
  return mapSelected(notes, selected, note => {
    const [tick, length, key, vel] = note;
    if (edge === 'end') {
      const next = Math.max(Math.min(minLength, length), length + delta);
      return next === length ? note : [tick, next, key, vel];
    }
    const end = tick + length;
    const start = Math.max(0, Math.min(end - Math.min(minLength, length), tick + delta));
    return start === tick ? note : [start, end - start, key, vel];
  });
}

export function deleteNotes(notes: Note[], selected: Selection): NotesResult {
  return mapSelected(notes, selected, () => null);
}

/** Set velocities for some notes (by the tuples in `notes`); the selection follows */
export function setVelocities(notes: Note[], selected: Selection, velocities: ReadonlyMap<Note, number>): NotesResult {
  const out: Note[] = [];
  const next = new Set<Note>();
  for (const note of notes) {
    const v = velocities.get(note);
    const changed: Note = v === undefined || clampVelocity(v) === note[3] ? note : [note[0], note[1], note[2], clampVelocity(v)];
    out.push(changed);
    if (selected.has(note)) next.add(changed);
  }
  return { notes: out, selected: next };
}

/** Make the selected notes louder or softer by `shift` (velocities stay within 1 to 127) */
export function adjustVelocities(notes: Note[], selected: Selection, shift: number): NotesResult {
  return mapSelected(notes, selected, note => {
    const v = clampVelocity(note[3] + shift);
    return v === note[3] ? note : [note[0], note[1], note[2], v];
  });
}

/**
 * Snap the selected notes' starts (and, with `ends`, their ends) to the
 * grid. `strength` from 0 to 1 moves them part of the way.
 */
export function quantizeNotes(
  notes: Note[],
  selected: Selection,
  snap: (tick: Tick, how?: 'round' | 'floor' | 'ceil') => Tick,
  options: { ends?: boolean; strength?: number } = {},
): NotesResult {
  const strength = options.strength ?? 1;
  const toward = (from: Tick, to: Tick) => Math.round(from + (to - from) * strength);
  return mapSelected(notes, selected, note => {
    const [tick, length, key, vel] = note;
    const start = toward(tick, snap(tick));
    let end = tick + length + (start - tick);
    if (options.ends) {
      const snapped = snap(tick + length);
      // A note never quantises to nothing: it keeps at least one step
      end = toward(tick + length, snapped > start ? snapped : snap(start + 1, 'ceil'));
    }
    const next = Math.max(1, end - start);
    return start === tick && next === length ? note : [start, next, key, vel];
  });
}

/**
 * Stretch each selected note to the start of the next later one (a chord
 * counts as one start), so the line is played legato.
 */
export function legatoNotes(notes: Note[], selected: Selection): NotesResult {
  const starts = [...new Set(notes.filter(n => selected.has(n)).map(n => n[0]))].sort((a, b) => a - b);
  return mapSelected(notes, selected, note => {
    const next = starts.find(s => s > note[0]);
    if (next === undefined) return note;
    const length = next - note[0];
    return length === note[1] ? note : [note[0], length, note[2], note[3]];
  });
}

/** Add notes; they become the selection */
export function addNotes(notes: Note[], added: Note[]): NotesResult {
  return { notes: [...notes, ...added], selected: new Set(added) };
}

// ---- the clipboard -----------------------------------------------------------------------

export interface Clip {
  /** Notes with ticks counted from the clip's start */
  notes: Note[];
  /** From the first note's start to the last note's end */
  length: Tick;
}

export function copyClip(notes: Note[], selected: Selection): Clip | null {
  const chosen = notes.filter(n => selected.has(n));
  if (!chosen.length) return null;
  const start = Math.min(...chosen.map(n => n[0]));
  const end = Math.max(...chosen.map(n => n[0] + n[1]));
  return { notes: chosen.map(([tick, length, key, vel]) => [tick - start, length, key, vel]), length: end - start };
}

export function pasteClip(notes: Note[], clip: Clip, at: Tick): NotesResult {
  return addNotes(
    notes,
    clip.notes.map(([tick, length, key, vel]) => [tick + at, length, key, vel]),
  );
}
