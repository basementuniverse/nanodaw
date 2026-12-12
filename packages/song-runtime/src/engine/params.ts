import type { Duration, Rate } from '../format/types';
import type { TempoMap } from '../time/tempo-map';

export interface ParamEntry {
  /** Every AudioParam this path drives; automation writes to all of them */
  params: AudioParam[];
  /** The value from the song, used when there's no automation */
  value: number;
  /** A tempo-synced value, kept in step with the tempo map by the scheduler */
  synced?: { value: Duration | Rate; kind: 'duration' | 'rate' };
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
    if (typeof value === 'string') this.entries.get(path)!.synced = { value, kind: 'duration' };
  }

  /** A rate in Hz or a note value per cycle, such as an LFO rate */
  public addRate(path: string, params: AudioParam | AudioParam[], value: Rate) {
    this.add(path, params, this.tempo.rateAt(value, 0));
    if (typeof value === 'string') this.entries.get(path)!.synced = { value, kind: 'rate' };
  }

  public get(path: string): ParamEntry | undefined {
    return this.entries.get(path);
  }
}
