import type { NoteValue } from './types';

const PATTERN = /^(\d+(?:\.\d+)?)\/(\d+(?:\.\d+)?)([.t]?)$/;

export function isNoteValue(value: unknown): value is NoteValue {
  return typeof value === 'string' && PATTERN.test(value);
}

/** A note value as a number of beats (quarter notes): "1/8." → 0.75 */
export function noteValueToBeats(value: NoteValue): number {
  const match = PATTERN.exec(value);
  if (!match) throw new Error(`Not a note value: "${value}"`);
  const [, n, d, modifier] = match;
  const beats = (4 * Number(n)) / Number(d);
  if (modifier === '.') return beats * 1.5;
  if (modifier === 't') return (beats * 2) / 3;
  return beats;
}

/** The simplest note value for a number of beats: 0.75 → "1/8.", 1/3 → "1/8t" */
export function beatsToNoteValue(beats: number): NoteValue {
  const close = (a: number, b: number) => Math.abs(a - b) < 1e-9;
  const DIVISIONS = [1, 2, 4, 8, 16, 32, 64];
  // Whole notes, then 1/d, then dotted and triplet 1/d, then n/d
  if (close(beats / 4, Math.round(beats / 4)) && beats > 0) return `${Math.round(beats / 4)}/1`;
  for (const d of DIVISIONS) if (close(beats, 4 / d)) return `1/${d}`;
  for (const d of DIVISIONS) {
    if (close(beats, (4 / d) * 1.5)) return `1/${d}.`;
    if (close(beats, ((4 / d) * 2) / 3)) return `1/${d}t`;
  }
  for (const d of DIVISIONS) {
    const n = (beats * d) / 4;
    if (close(n, Math.round(n))) return `${Math.round(n)}/${d}`;
  }
  // Fall back to 192ths, which cover any grid a MIDI file will use
  return `${Math.round((beats * 192) / 4)}/192`;
}
