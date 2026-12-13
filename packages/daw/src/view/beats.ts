import type { MeterPoint, Tick } from '@basementuniverse/song-runtime';

export interface Beat {
  tick: Tick;
  /** The first beat of a bar */
  downbeat: boolean;
}

/** Ticks in one beat of a meter section (a beat is the meter's unit: a half note in 2/2) */
export function beatTicks(ppq: number, unit: number): Tick {
  return (ppq * 4) / unit;
}

/** The meter section in force at a tick */
export function meterAt(meter: MeterPoint[], tick: Tick): MeterPoint {
  let current = meter[0] ?? [0, 4, 4];
  for (const m of meter) if (m[0] <= tick) current = m;
  return current;
}

/**
 * The count-in before playing from a tick: `bars` bars of beats, counted
 * back from it at the meter there, as offsets in beats before the start
 * (the last is 1). A downbeat is where a bar line would fall.
 */
export function countInBeats(ppq: number, meter: MeterPoint[], from: Tick, bars: number): { before: number; downbeat: boolean }[] {
  const [start, perBar, unit] = meterAt(meter, from);
  const step = beatTicks(ppq, unit);
  const count = Math.max(0, Math.round(bars * perBar));
  const beats = [];
  for (let before = count; before >= 1; before--) {
    const index = Math.round((from - start) / step) - before;
    beats.push({ before, downbeat: ((index % perBar) + perBar) % perBar === 0 });
  }
  return beats;
}

/** Every beat from `from` (inclusive) to `to` (exclusive), counted from each meter section's start */
export function beatsIn(ppq: number, meter: MeterPoint[], from: Tick, to: Tick): Beat[] {
  const sections = meter.length ? meter : ([[0, 4, 4]] as MeterPoint[]);
  const beats: Beat[] = [];
  sections.forEach(([start, perBar, unit], i) => {
    const end = Math.min(to, sections[i + 1]?.[0] ?? Infinity);
    const step = beatTicks(ppq, unit);
    if (end <= from || step <= 0) return;
    let n = Math.max(0, Math.ceil((from - start) / step - 1e-9));
    for (let tick = start + n * step; tick < end; tick = start + ++n * step) {
      if (tick >= from) beats.push({ tick, downbeat: n % perBar === 0 });
    }
  });
  return beats;
}
