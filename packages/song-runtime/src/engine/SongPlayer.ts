import { parseSong } from '../format/migrate';
import type { Song, Tick } from '../format/types';
import { buildSong, type BuiltSong } from '../graph/build';
import { Scheduler } from './scheduler';

export interface SongPlayerOptions {
  /** Where the song plays; the context's destination by default */
  destination?: AudioNode;
  /** Seconds scheduled ahead of the audio clock. 0.2 by default */
  lookahead?: number;
  /** Milliseconds between scheduling passes. 25 by default */
  interval?: number;
}

/**
 * Plays a song live. The DAW and games both use this, so what you hear
 * while editing is what the game plays.
 *
 * ```ts
 * const player = new SongPlayer(new AudioContext());
 * player.load(await (await fetch('song.json')).json());
 * player.play();
 * player.setLayer('melody', 0, { fade: 4 });
 * ```
 */
export class SongPlayer {
  private built: BuiltSong | null = null;
  private scheduler: Scheduler | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTick = 0;
  private loop: [Tick, Tick] | null | undefined = undefined;
  private held = new Map<string, unknown>();
  private noteCount = 0;
  private readonly destination: AudioNode;
  private readonly lookahead: number;
  private readonly interval: number;
  /** Called when a song that doesn't loop reaches its end */
  public onEnd: (() => void) | null = null;

  public constructor(public readonly ctx: AudioContext, options: SongPlayerOptions = {}) {
    this.destination = options.destination ?? ctx.destination;
    this.lookahead = options.lookahead ?? 0.2;
    this.interval = options.interval ?? 25;
  }

  /** Load a song (parsed JSON or a string); throws a SongError if it's invalid */
  public load(input: Song | string | unknown): this {
    this.stop();
    this.built?.dispose();
    const song = parseSong(input);
    this.built = buildSong(this.ctx, song, this.destination, this.ctx.currentTime);
    this.scheduler = null;
    return this;
  }

  public get song(): Song | null {
    return this.built?.song ?? null;
  }

  public get playing(): boolean {
    return this.timer !== null;
  }

  /** The play position, in ticks */
  public get position(): Tick {
    if (!this.scheduler || !this.playing) return 0;
    return this.scheduler.tickAt(this.ctx.currentTime);
  }

  /** Start playing, from a tick (0 by default) */
  public play(options: { from?: Tick } = {}) {
    const built = this.requireSong();
    this.stop();
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    this.scheduler = new Scheduler(built, this.loop === undefined ? {} : { loop: this.loop });
    this.scheduler.start(options.from ?? 0, this.ctx.currentTime + 0.05);
    this.lastTick = performance.now();
    this.tick();
    this.timer = setInterval(() => this.tick(), this.interval);
  }

  private tick() {
    const scheduler = this.scheduler!;
    // Background tabs fire timers late (once a second): schedule further ahead to cover the gap
    const now = performance.now();
    const gap = (now - this.lastTick) / 1000;
    this.lastTick = now;
    const ahead = Math.min(2, Math.max(this.lookahead, gap * 1.5 + 0.05));
    scheduler.scheduleUntil(this.ctx.currentTime + ahead);
    if (scheduler.finished && this.ctx.currentTime > scheduler.endTime) {
      this.stop();
      this.onEnd?.();
    }
  }

  /** Stop, releasing every note quickly */
  public stop() {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    this.scheduler?.stop(this.ctx.currentTime);
  }

  /** Jump to a tick; keeps playing if it was */
  public seek(tick: Tick) {
    if (this.playing) this.play({ from: tick });
  }

  /** Set or clear the loop; null plays through to the end. Without a call, the song's own loop is used */
  public setLoop(loop: [Tick, Tick] | null) {
    this.loop = loop;
    this.scheduler?.setLoop(loop);
  }

  /** Fade every track in a layer to a level (0 to 1), over `fade` seconds */
  public setLayer(layer: string, level: number, options: { fade?: number } = {}) {
    const fade = options.fade ?? 1;
    const now = this.ctx.currentTime;
    for (const t of this.requireSong().tracks) {
      if (t.track.layer !== layer) continue;
      t.layer.gain.cancelScheduledValues(now);
      t.layer.gain.setTargetAtTime(level, now, Math.max(0.001, fade / 3));
    }
  }

  public setMute(trackId: string, muted: boolean) {
    const t = this.requireSong().tracks.find(t => t.track.id === trackId);
    if (!t) return;
    t.mute.gain.setTargetAtTime(muted ? 0 : 1, this.ctx.currentTime, 0.01);
    if (this.scheduler) {
      if (muted) this.scheduler.skip.add(trackId);
      else this.scheduler.skip.delete(trackId);
    }
  }

  /** Play a note on a track's instrument now, held until noteOff (for a MIDI keyboard) */
  public noteOn(trackId: string, key: number, velocity: number) {
    const t = this.requireSong().tracks.find(t => t.track.id === trackId);
    if (!t) return;
    this.noteOff(trackId, key);
    const voice = t.instrument.noteOn(this.ctx.currentTime, key, velocity, Infinity, 1e6 + this.noteCount++);
    this.held.set(`${trackId}:${key}`, voice);
  }

  public noteOff(trackId: string, key: number) {
    const voice = this.held.get(`${trackId}:${key}`);
    if (!voice) return;
    this.held.delete(`${trackId}:${key}`);
    const t = this.requireSong().tracks.find(t => t.track.id === trackId);
    t?.instrument.noteOff(voice as Parameters<typeof t.instrument.noteOff>[0], this.ctx.currentTime);
  }

  /** Stop and free everything */
  public dispose() {
    this.stop();
    this.built?.dispose();
    this.built = null;
  }

  private requireSong(): BuiltSong {
    if (!this.built) throw new Error('No song loaded');
    return this.built;
  }
}
