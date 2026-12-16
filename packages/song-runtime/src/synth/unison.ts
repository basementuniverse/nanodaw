import type { Unison, UnisonMode } from '../format/types';

// Unison: stacked copies of one oscillator, as in Thor's multi-oscillator
// or the JP-8000's supersaw. Each copy has a slot, −1 (left) to +1
// (right); the slot sets its pan and its detune. The mode adds intervals
// or a random offset, and the blend turns the outer copies down against
// the centre.

export const UNISON_MODES: UnisonMode[] = ['even', 'random', 'octaves', 'fifths'];

/** Semitones for each copy in the interval modes, from the centre outwards, repeating */
const INTERVALS: Partial<Record<UnisonMode, number[]>> = {
  octaves: [0, 12, -12, 24, -24],
  fifths: [0, 7, 12, -12, 19],
};

export interface UnisonCopy {
  /** Detune from the oscillator's own pitch, cents */
  cents: number;
  /** −1 to 1 */
  pan: number;
  /** Linear; the copies' levels together keep the loudness of one oscillator */
  gain: number;
}

/**
 * A fresh unison spread: each copy's detune, pan and level. `rand` is only
 * used in random mode, so other modes draw nothing from it.
 */
export function unisonCopies(unison: Unison | undefined, rand: () => number = Math.random): UnisonCopy[] {
  const count = unison && unison.voices > 1 ? Math.round(unison.voices) : 1;
  if (count === 1) return [{ cents: 0, pan: 0, gain: 1 }];
  const { detune, spread } = unison!;
  const mode = unison!.mode ?? 'even';
  const blend = Math.min(1, Math.max(0, unison!.blend ?? 1));
  const slots = Array.from({ length: count }, (_, u) => (2 * u) / (count - 1) - 1);

  // Random: move each copy within its own slot (up to 40% of the gap either side), so copies never bunch up
  const gap = 2 / (count - 1);
  const offsets = mode === 'random' ? slots.map(() => (rand() * 2 - 1) * 0.4 * gap) : slots.map(() => 0);

  // The centre copy (two, for an even count) stays at full level; the others follow the blend
  const nearest = Math.min(...slots.map(Math.abs));
  const levels = slots.map(s => (Math.abs(s) - nearest < 1e-9 ? 1 : blend));
  const norm = 1 / Math.sqrt(levels.reduce((sum, l) => sum + l * l, 0));

  // Interval modes hand out intervals from the centre outwards, alternating sides
  const intervals = INTERVALS[mode];
  const order = slots.map((_, u) => u).sort((a, b) => Math.abs(slots[a]) - Math.abs(slots[b]) || slots[b] - slots[a]);
  const semis = new Array<number>(count).fill(0);
  if (intervals) order.forEach((u, rank) => (semis[u] = intervals[rank % intervals.length]));

  return slots.map((s, u) => ({
    cents: semis[u] * 100 + (detune / 2) * Math.min(1, Math.max(-1, s + offsets[u])),
    pan: spread * s,
    gain: levels[u] * norm,
  }));
}
