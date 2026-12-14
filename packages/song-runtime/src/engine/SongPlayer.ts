import { parseSong } from '../format/migrate';
import type { Duration, Marker, Rate, Song, Tick } from '../format/types';
import { fxShape } from '../fx';
import { buildSong, trackNotes, type BuiltSong } from '../graph/build';
import { nextBoundary } from '../time/tempo-map';
import { macroShape } from './macros';
import { livePaths, liveValues } from './paths';
import { Scheduler, songEnd } from './scheduler';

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
 * player.setLayer('melody', 0, { fade: 4 });   // a stem fades out
 * player.jump('Chorus');                        // on the next bar line
 * ```
 */
export class SongPlayer {
  private built: BuiltSong | null = null;
  /** The built song's own output, faded out when a new build replaces it */
  private output: GainNode | null = null;
  private scheduler: Scheduler | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastTick = 0;
  private loop: [Tick, Tick] | null | undefined = undefined;
  private held = new Map<string, unknown>();
  /** Muted tracks: the song's mutes, changed by `setMute` and `update` */
  private muted = new Set<string>();
  private soloed = new Set<string>();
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
    const song = parseSong(input);
    this.stop();
    this.held.clear();
    this.retire();
    this.output = this.ctx.createGain();
    this.output.connect(this.destination);
    this.built = buildSong(this.ctx, song, this.output, this.ctx.currentTime);
    this.muted = new Set(song.tracks.filter(t => t.mute).map(t => t.id));
    this.scheduler = null;
    this.applyMutes(true);
    return this;
  }

  /**
   * Apply an edited version of the loaded song. Changes to patches (and
   * which patch a track uses), stack zones' ranges and levels, track gain,
   * pan, mute, notes, transpose and arpeggiator, send levels, effect values, automation,
   * macro values and ranges, and master gain apply at once, without a gap;
   * patch values reach notes that are already sounding. Anything else
   * (adding or removing effects, zones or macro targets, routing, an
   * effect's structure, tempo) rebuilds the song and carries on from the
   * same position.
   */
  public update(input: Song | string | unknown): this {
    const built = this.built;
    if (!built) return this.load(input);
    const next = parseSong(input);
    const prev = built.song;
    if (next === prev) return this;
    if (shape(prev) !== shape(next)) {
      const from = this.playing ? this.position : null;
      this.load(next);
      if (from !== null) this.play({ from });
      return this;
    }

    const now = this.ctx.currentTime;
    const tick = this.playing ? this.position : 0;
    let resync = false;
    // Lanes that are gone leave their params where the automation left them: set them back
    const released = new Set<string>();
    if (next.automation !== prev.automation) {
      for (const [path, points] of Object.entries(prev.automation ?? {})) {
        if (points.length && !next.automation?.[path]?.length) released.add(path);
      }
      this.scheduler?.setAutomation(next.automation, now);
    }
    const set = (path: string, raw: number | Duration | Rate) => {
      const entry = built.params.get(path);
      if (!entry || entry.driven || next.automation?.[path]?.length) return;
      const wasSynced = entry.synced?.value;
      const value = built.params.resolve(entry, raw, tick);
      if (entry.synced?.value !== wasSynced) resync = true;
      if (entry.value === value && !released.has(path)) return;
      entry.value = value;
      delete entry.live;
      for (const p of entry.params) {
        p.cancelScheduledValues(now);
        p.setTargetAtTime(value, now, 0.015);
      }
    };
    let notesChanged = false;
    next.tracks.forEach((track, i) => {
      const old = prev.tracks[i];
      const runtime = built.tracks[i];
      runtime.track = track;
      if (runtime.instrument.follow(next.patches[track.patch], next.patches, now)) resync = true;
      if (!!track.mute !== !!old.mute) {
        if (track.mute) this.muted.add(track.id);
        else this.muted.delete(track.id);
      }
      if (track.notes !== old.notes || track.transpose !== old.transpose || track.arp !== old.arp) {
        runtime.notes = trackNotes(track, next.ppq);
        notesChanged = true;
      }
    });
    for (const [path, value] of liveValues(next)) set(path, value);
    if (next.macros !== prev.macros) built.macros.update(next.macros ?? [], now);
    built.song = next;

    if (this.scheduler) {
      if (notesChanged) this.scheduler.resync();
      if (resync) this.scheduler.refreshSynced();
      if (notesChanged || next.end !== prev.end) this.scheduler.setEnd(songEnd(next));
      if (this.loop === undefined && next.loop !== prev.loop) this.scheduler.setLoop(next.loop ?? null);
    }
    this.applyMutes();
    return this;
  }

  public get song(): Song | null {
    return this.built?.song ?? null;
  }

  public get playing(): boolean {
    return this.timer !== null;
  }

  /** The play position you can hear (allowing for output latency), in ticks */
  public get position(): Tick {
    return this.positionAt(this.ctx.currentTime - (this.ctx.outputLatency || 0));
  }

  /**
   * The position of the music sounding at a context time. For a key pressed
   * at context time t, that's `positionAt(t - outputLatency)`: where it was
   * pressed against what the player could hear. Before a delayed start
   * (`play`'s `at`), it's where playing will start.
   */
  public positionAt(contextTime: number): Tick {
    if (!this.scheduler || !this.playing) return 0;
    return this.scheduler.tickAt(contextTime);
  }

  /** The context time when playing started, or will start (`play`'s `at`) */
  public get startTime(): number {
    return this.started;
  }

  /**
   * Called as each stretch of the song is scheduled, with the context time
   * of any tick in it (`from` inclusive, `to` exclusive), a little ahead of
   * when it sounds. Loops and seeks come as new stretches.
   */
  public onSchedule: ((from: Tick, to: Tick, timeOf: (tick: Tick) => number) => void) | null = null;
  private started = 0;

  /**
   * Start playing, from a tick (0 by default). `at` is the context time to
   * start at, for a count-in; by default it's now (allowing a few ms to
   * schedule).
   */
  public play(options: { from?: Tick; at?: number } = {}) {
    const built = this.requireSong();
    this.stop();
    if (this.ctx.state === 'suspended') void this.ctx.resume();
    this.scheduler = new Scheduler(built, this.loop === undefined ? {} : { loop: this.loop });
    this.scheduler.onWindow = (from, to, timeOf) => this.onSchedule?.(from, to, timeOf);
    this.applyMutes(true);
    this.started = Math.max(this.ctx.currentTime + 0.05, options.at ?? 0);
    this.scheduler.start(options.from ?? 0, this.started);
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

  /** The song's markers, in time order */
  public get markers(): Marker[] {
    return [...(this.song?.markers ?? [])].sort((a, b) => a.tick - b.tick);
  }

  /** Where a marker is, by name; null if there's no such marker */
  public markerTick(name: string): Tick | null {
    return this.song?.markers?.find(m => m.name === name)?.tick ?? null;
  }

  /**
   * Move to a marker (by name) or a tick without a gap, when the music
   * reaches a point that keeps it in time: the next bar line (the default),
   * the next beat, the next marker, or a tick of your own. `'now'` goes as
   * soon as it can (within the lookahead, about 0.2 s). Notes held across the
   * jump end there, and a loop or the song's end, if it comes first, jumps
   * instead. A later call replaces a jump that hasn't happened yet.
   *
   * Returns the context time when the jump will be heard (for lining up
   * something else with it), or null if the song isn't playing or there's
   * no such marker. To start at a marker, use `play({ from: markerTick(name) })`.
   */
  public jump(to: string | Tick, options: { at?: 'now' | 'beat' | 'bar' | 'marker' | Tick } = {}): number | null {
    const song = this.song;
    const scheduler = this.scheduler;
    const from = scheduler?.scheduledTick ?? null;
    if (!song || !scheduler || !this.playing || from === null) return null;
    const target = typeof to === 'number' ? to : this.markerTick(to);
    if (target === null) return null;
    const at = options.at ?? 'bar';
    let tick: Tick;
    if (typeof at === 'number') tick = at;
    else if (at === 'now') tick = from;
    else if (at === 'marker') tick = this.markers.find(m => m.tick >= from)?.tick ?? Infinity;
    else tick = nextBoundary(from, at, song.ppq, song.meter);
    return scheduler.queueJump(tick, Math.max(0, target));
  }

  /** Forget a jump that hasn't happened yet */
  public cancelJump() {
    this.scheduler?.cancelJump();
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

  /**
   * Set a macro (0 to 1), moving every value it drives: one number from the
   * game ("tension", "depth") that the song maps onto filters, levels and
   * effects. It glides there over `fade` seconds (0.05 by default). An
   * automation lane on the macro takes over again at the next seek or loop.
   * Returns false if the song has no such macro.
   */
  public setMacro(id: string, value: number, options: { fade?: number } = {}): boolean {
    const entry = this.requireSong().params.get(`macro.${id}`);
    if (!entry) return false;
    const now = this.ctx.currentTime;
    const v = Math.min(1, Math.max(0, value));
    entry.live = v;
    for (const p of entry.params) {
      p.cancelScheduledValues(now);
      p.setTargetAtTime(v, now, Math.max(0.001, (options.fade ?? 0.05) / 3));
    }
    return true;
  }

  /** The song's macros, in order: what a game can set with setMacro */
  public get macros(): { id: string; name: string }[] {
    return (this.song?.macros ?? []).map(m => ({ id: m.id, name: m.name ?? m.id }));
  }

  /** A macro's value in the song (not where a game has set it); null if there's no such macro */
  public macro(id: string): number | null {
    return this.song?.macros?.find(m => m.id === id)?.value ?? null;
  }

  /** Mute or unmute a track (for the game: a stem that drops out completely) */
  public setMute(trackId: string, muted: boolean) {
    if (muted) this.muted.add(trackId);
    else this.muted.delete(trackId);
    this.applyMutes();
  }

  /** Solo some tracks: every other track is muted. An empty list clears the solo */
  public setSolo(trackIds: Iterable<string>) {
    this.soloed = new Set(trackIds);
    this.applyMutes();
  }

  private applyMutes(immediate = false) {
    const built = this.built;
    if (!built) return;
    const solo = built.tracks.some(t => this.soloed.has(t.track.id));
    for (const t of built.tracks) {
      const id = t.track.id;
      const audible = !this.muted.has(id) && (!solo || this.soloed.has(id));
      if (immediate) t.mute.gain.value = audible ? 1 : 0;
      else t.mute.gain.setTargetAtTime(audible ? 1 : 0, this.ctx.currentTime, 0.01);
      if (audible) this.scheduler?.skip.delete(id);
      else this.scheduler?.skip.add(id);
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
    t?.instrument.noteOff(voice, this.ctx.currentTime);
  }

  /**
   * Play a note on a track at a context time, released at `end` (Infinity
   * holds it until `stopNote`): for live input that runs on its own clock,
   * such as an arpeggiator. Returns what `stopNote` takes, or null.
   */
  public playNote(trackId: string, key: number, velocity: number, time: number, end = Infinity): unknown {
    const t = this.requireSong().tracks.find(t => t.track.id === trackId);
    if (!t || key < 0 || key > 127) return null;
    return { trackId, voice: t.instrument.noteOn(Math.max(time, this.ctx.currentTime), key, velocity, end, 1e6 + this.noteCount++) };
  }

  /** Release a note from `playNote` at a context time (now by default), if it hasn't ended */
  public stopNote(note: unknown, time = this.ctx.currentTime) {
    if (!note || !this.built) return;
    const { trackId, voice } = note as { trackId: string; voice: unknown };
    this.built.tracks.find(t => t.track.id === trackId)?.instrument.noteOff(voice, Math.max(time, this.ctx.currentTime));
  }

  /** Stop and free everything */
  public dispose() {
    this.stop();
    this.built?.dispose();
    this.output?.disconnect();
    this.built = null;
    this.output = null;
  }

  /** Fade out the current build and free it, without a click */
  private retire() {
    const built = this.built;
    const output = this.output;
    if (!built || !output) return;
    output.gain.setTargetAtTime(0, this.ctx.currentTime, 0.01);
    setTimeout(() => {
      built.dispose();
      output.disconnect();
    }, 120);
    this.built = null;
    this.output = null;
  }

  private requireSong(): BuiltSong {
    if (!this.built) throw new Error('No song loaded');
    return this.built;
  }
}

/**
 * Everything about a song that `update` can't change in place, as a string:
 * two songs with the same shape differ only in things it can apply live.
 */
function shape(song: Song): string {
  return JSON.stringify({
    ppq: song.ppq,
    seed: song.seed,
    tempo: song.tempo,
    meter: song.meter,
    nodes: Object.entries(song.nodes).map(([id, def]) => [id, fxShape(def)]),
    master: { ...song.master, gain: undefined },
    tracks: song.tracks.map(t => {
      const patch = song.patches[t.patch];
      return [t.id, patch?.type, patch?.type === 'stack' ? patch.zones.map(z => [z.id, song.patches[z.patch]?.type]) : null];
    }),
    edges: song.edges.map(([from, to]) => [from, to]),
    macros: macroShape(song.macros, livePaths(song)),
  });
}
