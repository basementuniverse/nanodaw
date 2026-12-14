import { holdAt } from '../util/math';
import type { Song, Tick } from '../format/types';
import type { BuiltSong } from '../graph/build';
import { LaneScheduler, valueAt } from '../time/automation';
import { hash } from '../util/random';
import type { ParamEntry } from './params';

interface Pass {
  /** The tick this pass starts from (play, seek or loop start) */
  startTick: Tick;
  /** Context time of `startTick` */
  startTime: number;
  /** The loop end or the song end */
  endTick: Tick;
}

/** The end of a song: `song.end`, or the end of its last note */
export function songEnd(song: Song): Tick {
  if (song.end !== undefined) return song.end;
  let end = 0;
  for (const t of song.tracks) for (const [tick, length] of t.notes) end = Math.max(end, tick + length);
  return end;
}

/**
 * Turns song time (ticks) into scheduled Web Audio events, one window at a
 * time: notes, automation and tempo-synced parameters. Song time runs in
 * passes; a loop wrap or a seek starts a new pass at a new context time.
 * Live playback calls `scheduleUntil` from a timer; offline rendering calls
 * it between suspends.
 */
export class Scheduler {
  private pass: Pass | null = null;
  /** Recent passes, so the position is right while a loop wrap is already scheduled ahead */
  private history: Pass[] = [];
  private scheduledTo: Tick = 0;
  private indexes: number[] = [];
  private lanes = new Map<string, LaneScheduler>();
  private synced: { entry: ParamEntry; last: number }[] = [];
  private loop: [Tick, Tick] | null = null;
  /** A queued jump: when the song reaches `at`, it carries on from `to` */
  private jump: { at: Tick; to: Tick } | null = null;
  private end: Tick;
  public finished = false;
  /** Tracks not to schedule (muted) */
  public readonly skip = new Set<string>();
  /** Called for each window scheduled, with the context time of any tick in it: for a metronome, say */
  public onWindow: ((from: Tick, to: Tick, timeOf: (tick: Tick) => number) => void) | null = null;

  public constructor(private readonly built: BuiltSong, options: { loop?: [Tick, Tick] | null; end?: Tick } = {}) {
    this.end = options.end ?? songEnd(built.song);
    this.loop = options.loop === undefined ? (built.song.loop ?? null) : options.loop;
    for (const [path, points] of Object.entries(built.song.automation ?? {})) {
      const entry = built.params.get(path);
      if (entry && !entry.driven && points.length) this.lanes.set(path, new LaneScheduler(points, entry.params));
    }
    this.refreshSynced();
    for (const t of built.tracks) if (t.track.mute) this.skip.add(t.track.id);
    built.params.laneAt = this.laneAt;
  }

  /** A lane's value at a context time while playing, for note values (which have no AudioParam to schedule) */
  private laneAt = (path: string, time: number): number | undefined => {
    const lane = this.pass && !this.finished ? this.lanes.get(path) : undefined;
    return lane ? valueAt(lane.points, this.tickAt(time)) : undefined;
  };

  /** Context time of a tick in the current pass */
  public timeOf = (tick: Tick): number => {
    const { tempo } = this.built;
    const pass = this.pass!;
    return pass.startTime + tempo.tickToSeconds(tick) - tempo.tickToSeconds(pass.startTick);
  };

  /** The song position at a context time, in the current pass */
  public tickAt(time: number): Tick {
    if (!this.pass) return 0;
    const { tempo } = this.built;
    const pass = [...this.history].reverse().find(p => p.startTime <= time) ?? this.history[0];
    const tick = tempo.secondsToTick(tempo.tickToSeconds(pass.startTick) + time - pass.startTime);
    return Math.max(pass.startTick, Math.min(tick, pass.endTick));
  }

  public get endTime(): number {
    return this.pass ? this.timeOf(this.pass.endTick) : 0;
  }

  /** Start playing from a tick at a context time */
  public start(tick: Tick, time: number) {
    this.finished = false;
    this.begin(tick, time);
  }

  public setLoop(loop: [Tick, Tick] | null) {
    this.loop = loop;
    if (this.pass) this.pass.endTick = this.passEnd(this.scheduledTo);
  }

  /**
   * The earliest tick a change can still land on: everything before it is
   * already scheduled. Null when not playing.
   */
  public get scheduledTick(): Tick | null {
    return this.pass && !this.finished ? this.scheduledTo : null;
  }

  /**
   * When playing reaches `at` (no earlier than `scheduledTick`), carry on
   * from `to`, seamlessly, as a loop does. It replaces any jump already
   * queued; if the loop or the song ends first, the jump happens there
   * instead. Returns the context time of the jump.
   */
  public queueJump(at: Tick, to: Tick): number | null {
    if (!this.pass || this.finished) return null;
    this.jump = { at: Math.max(at, this.scheduledTo), to };
    this.pass.endTick = this.passEnd(this.scheduledTo);
    return this.timeOf(this.pass.endTick);
  }

  public cancelJump() {
    this.jump = null;
    if (this.pass) this.pass.endTick = this.passEnd(this.scheduledTo);
  }

  /** Change where the song ends (the notes changed) */
  public setEnd(end: Tick) {
    this.end = end;
    if (this.pass) this.pass.endTick = this.passEnd(this.scheduledTo);
  }

  /** Pick up values that became (or stopped being) tempo-synced */
  public refreshSynced() {
    const last = new Map(this.synced.map(s => [s.entry, s.last]));
    this.synced = [];
    for (const [path, entry] of this.built.params.entries) {
      if (entry.synced && !entry.driven && !this.lanes.has(path)) this.synced.push({ entry, last: last.get(entry) ?? entry.value });
    }
  }

  /**
   * Pick up changed automation while playing: new and edited lanes take
   * over from `time`; a lane that's gone stops there, holding its value (the
   * caller sets the song's value back).
   */
  public setAutomation(automation: Song['automation'], time: number) {
    const next = automation ?? {};
    for (const [path, lane] of this.lanes) {
      if (next[path]?.length) continue;
      lane.hold(time);
      this.lanes.delete(path);
    }
    for (const [path, points] of Object.entries(next)) {
      const entry = this.built.params.get(path);
      if (!entry || entry.driven || !points.length || this.lanes.get(path)?.points === points) continue;
      const lane = new LaneScheduler(points, entry.params);
      this.lanes.set(path, lane);
      if (this.pass && !this.finished) {
        lane.begin(this.tickAt(time), time, this.timeOf);
        lane.advance(this.scheduledTo);
      }
    }
    this.refreshSynced();
  }

  /** Pick up changed notes: the next window starts from the first note not yet scheduled */
  public resync() {
    this.indexes = this.built.tracks.map(t => lowerBound(t.notes, this.scheduledTo));
  }

  private passEnd(tick: Tick): Tick {
    const end = this.loop && tick < this.loop[1] ? this.loop[1] : this.end;
    return this.jump && this.jump.at >= tick ? Math.min(end, this.jump.at) : end;
  }

  private begin(tick: Tick, time: number) {
    this.pass = { startTick: tick, startTime: time, endTick: this.passEnd(tick) };
    this.history = [...this.history.slice(-3), this.pass];
    this.scheduledTo = tick;
    this.indexes = this.built.tracks.map(t => lowerBound(t.notes, tick));
    for (const [path, lane] of this.lanes) {
      lane.begin(tick, time, this.timeOf);
      // A macro a game set (`setMacro`) follows its lane again
      delete this.built.params.get(path)?.live;
    }
    for (const s of this.synced) {
      const value = this.resolve(s.entry, tick);
      for (const p of s.entry.params) {
        holdAt(p, time);
        p.setValueAtTime(value, time);
      }
      s.last = value;
    }
  }

  private resolve(entry: ParamEntry, tick: Tick): number {
    const { tempo } = this.built;
    const s = entry.synced!;
    return s.kind === 'duration' ? tempo.durationAt(s.value as never, tick) : tempo.rateAt(s.value, tick);
  }

  /** Schedule everything that happens before a context time, wrapping loops */
  public scheduleUntil(time: number) {
    if (!this.pass || this.finished) return;
    for (let guard = 0; guard < 1000; guard++) {
      const pass = this.pass;
      const until = Math.min(pass.endTick, Math.max(this.scheduledTo, this.tickAt(time) + 1));
      this.window(this.scheduledTo, until);
      this.scheduledTo = until;
      if (until < pass.endTick) return;
      if (this.jump) {
        // The jump replaces whatever ends this pass: the loop wrap or the song's end
        const { to } = this.jump;
        const time = this.timeOf(pass.endTick);
        this.jump = null;
        // Notes held across the jump (scheduled before it was queued) end there
        for (const t of this.built.tracks) t.instrument.releaseAll(time);
        this.begin(to, time);
      } else if (this.loop && pass.endTick === this.loop[1]) this.begin(this.loop[0], this.timeOf(pass.endTick));
      else {
        this.finished = true;
        return;
      }
    }
  }

  private window(from: Tick, to: Tick) {
    const pass = this.pass!;
    const { tracks, song } = this.built;
    for (let t = 0; t < tracks.length; t++) {
      const { notes, instrument, track } = tracks[t];
      let i = this.indexes[t];
      if (this.skip.has(track.id)) {
        while (i < notes.length && notes[i][0] < to) i++;
        this.indexes[t] = i;
        continue;
      }
      for (; i < notes.length && notes[i][0] < to; i++) {
        const [tick, length, key, velocity] = notes[i];
        if (tick < from) continue;
        const start = this.timeOf(tick);
        const end = this.timeOf(Math.min(tick + length, pass.endTick));
        instrument.noteOn(start, key, velocity, Math.max(end, start + 0.005), hash(tick, key, i));
      }
      this.indexes[t] = i;
    }
    for (const lane of this.lanes.values()) lane.advance(to);
    this.onWindow?.(from, to, this.timeOf);

    // Tempo-synced values follow the tempo map
    if (song.tempo.length > 1) {
      const { tempo } = this.built;
      for (const s of this.synced) {
        const value = this.resolve(s.entry, to);
        if (Math.abs(value - s.last) < 1e-6) continue;
        const ramping = tempo.bpmAt(from) !== tempo.bpmAt(to) && tempo.changes.every(c => c <= from || c > to);
        const change = tempo.changes.filter(c => c > from && c <= to).pop();
        for (const p of s.entry.params) {
          if (ramping || change === undefined) p.linearRampToValueAtTime(value, this.timeOf(to));
          else {
            // A step change: glide over 50 ms rather than jump (a jump in delay time clicks)
            p.setValueAtTime(s.last, this.timeOf(change));
            p.linearRampToValueAtTime(value, this.timeOf(change) + 0.05);
          }
        }
        s.last = value;
      }
    }
  }

  /** Silence everything from a context time */
  public stop(time: number) {
    for (const t of this.built.tracks) t.instrument.allOff(time);
    for (const lane of this.lanes.values()) lane.hold(time);
    if (this.built.params.laneAt === this.laneAt) this.built.params.laneAt = null;
    this.pass = null;
    this.history = [];
    this.jump = null;
    this.finished = true;
  }
}

/** The first note at or after a tick */
function lowerBound(notes: [number, ...number[]][], tick: Tick): number {
  let lo = 0;
  let hi = notes.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (notes[mid][0] < tick) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
