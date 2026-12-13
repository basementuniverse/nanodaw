import { holdAt } from '../util/math';
import type { AutoPoint, Tick } from '../format/types';

/** The value of a lane at a tick. Before the first point it holds the first value; after the last, the last */
export function valueAt(points: AutoPoint[], tick: Tick): number {
  if (!points.length) return NaN;
  if (tick <= points[0][0]) return points[0][1];
  // The last point at or before the tick
  let lo = 0;
  let hi = points.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (points[mid][0] <= tick) lo = mid;
    else hi = mid - 1;
  }
  const [t0, v0] = points[lo];
  const next = points[lo + 1];
  if (!next) return v0;
  const [t1, v1, curve] = next;
  if (curve === 'step' || t1 === t0) return v0;
  const x = (tick - t0) / (t1 - t0);
  if (curve === 'exp' && v0 > 0 && v1 > 0) return v0 * Math.pow(v1 / v0, x);
  return v0 + (v1 - v0) * x;
}

/**
 * Writes one automation lane onto one or more AudioParams, a window at a
 * time. `begin` starts a pass (at play, seek or a loop wrap); `advance`
 * schedules every point whose segment starts before the given tick, so a
 * ramp is always in place before it begins to move.
 */
export class LaneScheduler {
  private index = 0;
  private toTime: (tick: Tick) => number = t => t;
  private last = 0;

  public constructor(
    public readonly points: AutoPoint[],
    private readonly params: AudioParam[],
  ) {}

  public begin(tick: Tick, time: number, toTime: (tick: Tick) => number) {
    this.toTime = toTime;
    const value = valueAt(this.points, tick);
    this.last = value;
    for (const p of this.params) {
      holdAt(p, time);
      p.setValueAtTime(value, time);
    }
    this.index = this.points.findIndex(p => p[0] > tick);
    if (this.index < 0) this.index = this.points.length;
  }

  /** Stop following the lane at a time, holding the value there */
  public hold(time: number) {
    for (const p of this.params) holdAt(p, time);
  }

  public advance(untilTick: Tick) {
    const points = this.points;
    while (this.index < points.length && (this.index === 0 || points[this.index - 1][0] < untilTick)) {
      const [tick, value, curve] = points[this.index];
      const time = this.toTime(tick);
      for (const p of this.params) {
        if (curve === 'step') p.setValueAtTime(value, time);
        else if (curve === 'exp' && value > 0 && this.last > 0) p.exponentialRampToValueAtTime(value, time);
        else p.linearRampToValueAtTime(value, time);
      }
      this.last = value;
      this.index++;
    }
  }
}
