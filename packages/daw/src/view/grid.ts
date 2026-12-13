import { barBeatAt, type MeterPoint, type Tick } from '@basementuniverse/song-runtime';

export interface GridLine {
  tick: Tick;
  /** 0 = bar, 1 = beat, 2 = subdivision */
  level: 0 | 1 | 2;
  /** Bar number, counting from 1 (bar lines only) */
  bar?: number;
}

/**
 * Bar, beat and subdivision lines between two ticks, through the meter map.
 * Finer levels are left out when they'd be closer than `minGap` pixels;
 * when even bars are too close, only every 2nd, 4th, 8th... bar is kept.
 */
export function gridLines(ppq: number, meter: MeterPoint[], from: Tick, to: Tick, pxPerTick: number, minGap = 8): GridLine[] {
  const points = meter.length ? meter : [[0, 4, 4] as MeterPoint];
  const lines: GridLine[] = [];
  let barNumber = 0;
  for (let i = 0; i < points.length; i++) {
    const [start, beats, unit] = points[i];
    const beatTicks = (ppq * 4) / unit;
    const barTicks = beats * beatTicks;
    const end = points[i + 1]?.[0] ?? Infinity;
    const bars = Number.isFinite(end) ? Math.ceil((end - start) / barTicks) : Infinity;
    if (end <= from) {
      barNumber += bars;
      continue;
    }
    if (start >= to) break;

    // Every nth bar, so bar lines stay at least minGap apart
    let barStep = 1;
    while (barTicks * barStep * pxPerTick < minGap * 4) barStep *= 2;
    const showBeats = beatTicks * pxPerTick >= minGap;
    // Subdivide beats into halves, quarters... while there's room, to 1/64
    let sub = 1;
    while (showBeats && (beatTicks / (sub * 2)) * pxPerTick >= minGap && sub < 16) sub *= 2;

    const first = Math.max(0, Math.floor((from - start) / barTicks));
    for (let b = first; b < bars; b++) {
      const barStart = start + b * barTicks;
      if (barStart >= Math.min(to, end)) break;
      if ((barNumber + b) % barStep === 0) lines.push({ tick: barStart, level: 0, bar: barNumber + b + 1 });
      if (!showBeats) continue;
      for (let beat = 0; beat < beats; beat++) {
        for (let s = 0; s < sub; s++) {
          if (beat === 0 && s === 0) continue;
          const tick = barStart + beat * beatTicks + (s * beatTicks) / sub;
          if (tick >= end) break;
          if (tick >= from && tick <= to) lines.push({ tick, level: s === 0 ? 1 : 2 });
        }
      }
    }
    barNumber += bars;
  }
  return lines;
}

/** "12.3.2": bar, beat and sixteenth, counting from 1 */
export function formatPosition(tick: Tick, ppq: number, meter: MeterPoint[]): string {
  const { bar, beat, tick: rest } = barBeatAt(Math.max(0, tick), ppq, meter);
  const sixteenth = Math.floor(rest / (ppq / 4));
  return `${bar + 1}.${beat + 1}.${sixteenth + 1}`;
}

/** "1:02.345" */
export function formatTime(seconds: number): string {
  const s = Math.max(0, seconds);
  const minutes = Math.floor(s / 60);
  const rest = s - minutes * 60;
  return `${minutes}:${rest.toFixed(3).padStart(6, '0')}`;
}

const NAMES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];

/** "C4" for key 60 */
export function keyName(key: number): string {
  return `${NAMES[key % 12]}${Math.floor(key / 12) - 1}`;
}

export function isBlackKey(key: number): boolean {
  return [1, 3, 6, 8, 10].includes(key % 12);
}

/** Snap a tick to the nearest grid step (beats or bars, by zoom) */
export function snapTick(tick: Tick, ppq: number, meter: MeterPoint[], pxPerTick: number): Tick {
  // Zoomed out, lines can be many bars apart: look at least 200 px either side
  const reach = Math.max(ppq * 16, 200 / pxPerTick);
  const lines = gridLines(ppq, meter, Math.max(0, tick - reach), tick + reach, pxPerTick, 12).filter(l => l.level < 2);
  // With no line in reach, the nearest bar line
  const before = barStart(ppq, meter, tick);
  const after = barStart(ppq, meter, tick, 'after');
  let best = tick - before <= after - tick ? before : after;
  let distance = lines.length ? Infinity : 0;
  for (const l of lines) {
    const d = Math.abs(l.tick - tick);
    if (d < distance) {
      distance = d;
      best = l.tick;
    }
  }
  return best;
}

/** The bar line at or before a tick, or at or after it */
export function barStart(ppq: number, meter: MeterPoint[], tick: Tick, side: 'before' | 'after' = 'before'): Tick {
  const points = meter.length ? meter : [[0, 4, 4] as MeterPoint];
  for (let i = 0; i < points.length; i++) {
    const [start, beats, unit] = points[i];
    const end = points[i + 1]?.[0] ?? Infinity;
    if (tick >= end) continue;
    const barTicks = (beats * ppq * 4) / unit;
    const bars = Math.max(0, (tick - start) / barTicks);
    const at = start + (side === 'after' ? Math.ceil(bars - 1e-9) : Math.floor(bars + 1e-9)) * barTicks;
    return Math.min(at, end);
  }
  return tick;
}
