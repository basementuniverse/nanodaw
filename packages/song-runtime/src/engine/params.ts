import type { Duration, Rate } from '../format/types';
import type { TempoMap } from '../time/tempo-map';

export interface ParamEntry {
  /** Every AudioParam this path drives; automation writes to all of them */
  params: AudioParam[];
  /** The value from the song, used when there's no automation */
  value: number;
  /** Seconds or Hz that may also be written as note values */
  kind?: 'duration' | 'rate';
  /** A tempo-synced value, kept in step with the tempo map by the scheduler */
  synced?: { value: Duration | Rate; kind: 'duration' | 'rate' };
  /** The id of the macro that sets this value: then its own value and automation are ignored */
  driven?: string;
}

/**
 * Every automatable parameter in a built song, by path: "v1.filter.cutoff",
 * "delay.feedback", "v1>reverb". Automation and tempo sync go through here.
 */
export class ParamRegistry {
  public readonly entries = new Map<string, ParamEntry>();

  public constructor(private tempo: TempoMap) {}

  public add(path: string, params: AudioParam | AudioParam[], value: number) {
    const list = Array.isArray(params) ? params : [params];
    for (const p of list) p.value = value;
    this.entries.set(path, { params: list, value });
  }

  /** A time in seconds or a note value, such as a delay time */
  public addDuration(path: string, params: AudioParam | AudioParam[], value: Duration) {
    this.add(path, params, this.tempo.durationAt(value, 0));
    const entry = this.entries.get(path)!;
    entry.kind = 'duration';
    if (typeof value === 'string') entry.synced = { value, kind: 'duration' };
  }

  /** A rate in Hz or a note value per cycle, such as an LFO rate */
  public addRate(path: string, params: AudioParam | AudioParam[], value: Rate) {
    this.add(path, params, this.tempo.rateAt(value, 0));
    const entry = this.entries.get(path)!;
    entry.kind = 'rate';
    if (typeof value === 'string') entry.synced = { value, kind: 'rate' };
  }

  /**
   * The number a song value means for an entry at a tick: itself, or a note
   * value resolved through the tempo map. Marks the entry synced or not.
   */
  public resolve(entry: ParamEntry, value: number | Duration | Rate, tick: number): number {
    if (typeof value === 'number' || !entry.kind) {
      delete entry.synced;
      return Number(value);
    }
    entry.synced = { value, kind: entry.kind };
    return entry.kind === 'rate' ? this.tempo.rateAt(value, tick) : this.tempo.durationAt(value, tick);
  }

  public get(path: string): ParamEntry | undefined {
    return this.entries.get(path);
  }
}
