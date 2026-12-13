import { noteValueToBeats } from '../format/note-value';
import type { Duration, MeterPoint, Rate, Tick, TempoPoint } from '../format/types';

interface Segment {
  tick: Tick;
  seconds: number;
  /** bpm at the start of the segment */
  bpm: number;
  /** bpm at the end; equal to `bpm` for a step */
  endBpm: number;
  /** Ticks to the next point (Infinity for the last) */
  length: number;
}

/**
 * Converts between ticks and seconds through a tempo map with steps and
 * linear ramps. A ramp is linear in ticks, so in seconds it follows a log
 * curve; both directions are exact.
 */
export class TempoMap {
  private segments: Segment[] = [];

  public constructor(public readonly ppq: number, tempo: TempoPoint[]) {
    const points = tempo.length ? tempo : [[0, 120] as TempoPoint];
    let seconds = 0;
    for (let i = 0; i < points.length; i++) {
      const [tick, bpm] = points[i];
      const next = points[i + 1];
      const length = next ? next[0] - tick : Infinity;
      const endBpm = next && next[2] === 'lin' ? next[1] : bpm;
      const segment = { tick, seconds, bpm, endBpm, length };
      this.segments.push(segment);
      if (next) seconds += this.segmentSeconds(segment, length);
    }
  }

  private segmentSeconds(s: Segment, ticks: number): number {
    if (ticks <= 0) return 0;
    if (s.bpm === s.endBpm) return (60 * ticks) / (this.ppq * s.bpm);
    const slope = (s.endBpm - s.bpm) / s.length;
    const bpm = s.bpm + slope * ticks;
    return (60 / (this.ppq * slope)) * Math.log(bpm / s.bpm);
  }

  private segmentAtTick(tick: Tick): Segment {
    const s = this.segments;
    let lo = 0;
    let hi = s.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (s[mid].tick <= tick) lo = mid;
      else hi = mid - 1;
    }
    return s[lo];
  }

  public tickToSeconds(tick: Tick): number {
    const s = this.segmentAtTick(tick);
    return s.seconds + this.segmentSeconds(s, tick - s.tick);
  }

  public secondsToTick(seconds: number): Tick {
    const s = this.segments;
    let lo = 0;
    let hi = s.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (s[mid].seconds <= seconds) lo = mid;
      else hi = mid - 1;
    }
    const seg = s[lo];
    const dt = seconds - seg.seconds;
    if (seg.bpm === seg.endBpm || dt <= 0) return seg.tick + (dt * this.ppq * seg.bpm) / 60;
    const slope = (seg.endBpm - seg.bpm) / seg.length;
    const bpm = seg.bpm * Math.exp((dt * this.ppq * slope) / 60);
    return seg.tick + (bpm - seg.bpm) / slope;
  }

  /** The tempo at a tick, in quarter notes per minute */
  public bpmAt(tick: Tick): number {
    const s = this.segmentAtTick(tick);
    if (s.bpm === s.endBpm) return s.bpm;
    return s.bpm + ((s.endBpm - s.bpm) * Math.min(tick - s.tick, s.length)) / s.length;
  }

  /** Seconds for a duration at a tick: a number is already seconds; a note value follows the tempo there */
  public durationAt(value: Duration, tick: Tick): number {
    return typeof value === 'number' ? value : (noteValueToBeats(value) * 60) / this.bpmAt(tick);
  }

  /** Hz for a rate at a tick: a number is already Hz; a note value is the length of one cycle */
  public rateAt(value: Rate, tick: Tick): number {
    return typeof value === 'number' ? value : 1 / this.durationAt(value, tick);
  }

  /** Every tick where the tempo changes or starts ramping, for the scheduler */
  public get changes(): Tick[] {
    return this.segments.map(s => s.tick);
  }
}

/** Bars and beats for a tick, through a meter map (bars and beats count from 0) */
export function barBeatAt(tick: Tick, ppq: number, meter: MeterPoint[]): { bar: number; beat: number; tick: Tick } {
  const points = meter.length ? meter : [[0, 4, 4] as MeterPoint];
  let bar = 0;
  for (let i = 0; i < points.length; i++) {
    const [start, beats, unit] = points[i];
    const beatTicks = (ppq * 4) / unit;
    const barTicks = beats * beatTicks;
    const end = points[i + 1]?.[0] ?? Infinity;
    if (tick < end || i === points.length - 1) {
      const into = tick - start;
      const bars = Math.floor(into / barTicks);
      const inBar = into - bars * barTicks;
      const beat = Math.floor(inBar / beatTicks);
      return { bar: bar + bars, beat, tick: inBar - beat * beatTicks };
    }
    bar += Math.ceil((end - start) / barTicks);
  }
  return { bar: 0, beat: 0, tick: 0 };
}

/** The tick where a bar (counting from 0) starts */
export function barToTick(bar: number, ppq: number, meter: MeterPoint[]): Tick {
  const points = meter.length ? meter : [[0, 4, 4] as MeterPoint];
  let first = 0;
  for (let i = 0; i < points.length; i++) {
    const [start, beats, unit] = points[i];
    const barTicks = (beats * ppq * 4) / unit;
    const next = points[i + 1];
    const bars = next ? Math.ceil((next[0] - start) / barTicks) : Infinity;
    if (bar < first + bars) return start + (bar - first) * barTicks;
    first += bars;
  }
  return 0;
}

/**
 * The first bar line (or beat) at or after a tick: where a change to the
 * music can land in time.
 */
export function nextBoundary(tick: Tick, unit: 'bar' | 'beat', ppq: number, meter: MeterPoint[]): Tick {
  const at = barBeatAt(tick, ppq, meter);
  const barStart = barToTick(at.bar, ppq, meter);
  if (unit === 'bar') return barStart === tick ? tick : barToTick(at.bar + 1, ppq, meter);
  if (at.tick === 0) return tick;
  const points = meter.length ? meter : [[0, 4, 4] as MeterPoint];
  const unitNote = [...points].reverse().find(p => p[0] <= tick)?.[2] ?? 4;
  return Math.min(tick - at.tick + (ppq * 4) / unitNote, barToTick(at.bar + 1, ppq, meter));
}
