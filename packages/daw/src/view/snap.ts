import type { MeterPoint, Tick } from '@basementuniverse/song-runtime';

/** The piano roll's grid: a note value, the bar, zoom-dependent ('auto'), or none */
export type Grid = 'auto' | 'off' | 'bar' | '1/2' | '1/4' | '1/8' | '1/16' | '1/32' | '1/8t' | '1/16t';

export const GRIDS: { value: Grid; label: string }[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'bar', label: 'Bar' },
  { value: '1/2', label: '1/2' },
  { value: '1/4', label: '1/4' },
  { value: '1/8', label: '1/8' },
  { value: '1/16', label: '1/16' },
  { value: '1/32', label: '1/32' },
  { value: '1/8t', label: '1/8 triplet' },
  { value: '1/16t', label: '1/16 triplet' },
  { value: 'off', label: 'Off' },
];

/** Smallest gap between grid steps in Auto, in pixels */
const AUTO_GAP = 14;

/** The meter section a tick is in: where it starts and how long its beats and bars are */
function section(ppq: number, meter: MeterPoint[], tick: Tick) {
  const points = meter.length ? meter : [[0, 4, 4] as MeterPoint];
  let i = 0;
  while (i + 1 < points.length && points[i + 1][0] <= tick) i++;
  const [start, beats, unit] = points[i];
  const beat = (ppq * 4) / unit;
  return { start, beat, bar: beat * beats, end: points[i + 1]?.[0] ?? Infinity };
}

/** One grid step at a tick, in ticks (0 when the grid is off) */
export function gridStep(grid: Grid, ppq: number, meter: MeterPoint[], tick: Tick, pxPerTick: number): Tick {
  const { beat, bar } = section(ppq, meter, tick);
  switch (grid) {
    case 'off':
      return 0;
    case 'bar':
      return bar;
    case '1/8t':
      return ppq / 3;
    case '1/16t':
      return ppq / 6;
    case 'auto': {
      // Like the drawn grid: halve the beat while there's room, or double it up to the bar
      let step = beat;
      while (step / 2 >= ppq / 16 && (step / 2) * pxPerTick >= AUTO_GAP) step /= 2;
      while (step * pxPerTick < AUTO_GAP && step < bar) step = Math.min(bar, step * 2);
      return step;
    }
    default: {
      const [, d] = grid.split('/');
      return (ppq * 4) / Number(d);
    }
  }
}

/**
 * Snap a tick to the grid, counting from the start of its meter section so
 * steps line up with bars after a meter change. `how` picks the nearest
 * step, the one before, or the one after.
 */
export function snap(tick: Tick, grid: Grid, ppq: number, meter: MeterPoint[], pxPerTick: number, how: 'round' | 'floor' | 'ceil' = 'round'): Tick {
  const step = gridStep(grid, ppq, meter, tick, pxPerTick);
  if (!step) return Math.round(tick);
  const { start, end } = section(ppq, meter, tick);
  const steps = (tick - start) / step;
  const n = how === 'floor' ? Math.floor(steps + 1e-9) : how === 'ceil' ? Math.ceil(steps - 1e-9) : Math.round(steps);
  return Math.max(0, Math.round(Math.min(start + n * step, end)));
}
