import { SongPlayer, songEnd, SongError, TempoMap, type Tick } from '@basementuniverse/song-runtime';
import type { Change, Store } from '../state/store';
import { beatTicks, countInBeats, meterAt } from '../view/beats';
import { LiveArp } from './live-arp';
import { Metronome } from './metronome';

export interface Levels {
  /** Peak level per channel since the last read, linear */
  peak: [number, number];
}

/**
 * The DAW's audio: one AudioContext and one SongPlayer, kept in step with
 * the store. The context starts on the first click or key press (Chrome's
 * autoplay rule), so `start()` is called from input handlers.
 */
export class Engine {
  public ctx: AudioContext | null = null;
  public player: SongPlayer | null = null;
  private analysers: AnalyserNode[] = [];
  private samples = new Float32Array(2048);
  private listeners = new Set<() => void>();
  /** Where the last play started, for Stop-twice-returns */
  private playedFrom: Tick = 0;
  /** The last error from loading the song, if it failed */
  public error: string | null = null;
  public metronome: Metronome | null = null;
  /** The metronome clicks while playing (a count-in always clicks) */
  public click = false;
  /** Called just before playing stops (by Stop, or by playing from somewhere else) */
  public onStopping: (() => void) | null = null;
  /** Keys sounding from previews and live input, with how many sources hold each */
  public readonly held = new Map<number, number>();
  private heldListeners = new Set<() => void>();
  /** Layers turned down in the Layers preview (not part of the song); missing means full */
  public readonly layerLevels = new Map<string, number>();

  /** Live input through tracks' arpeggiators */
  public readonly arp: LiveArp;

  public constructor(private readonly store: Store) {
    this.arp = new LiveArp(store, this);
    store.subscribe(changes => this.sync(changes));
  }

  public onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed() {
    for (const l of this.listeners) l();
  }

  /** Create the context and player (call from a user gesture) */
  public start(): SongPlayer {
    if (this.player) {
      if (this.ctx!.state === 'suspended') void this.ctx!.resume();
      return this.player;
    }
    const ctx = new AudioContext({ latencyHint: 'interactive' });
    this.ctx = ctx;
    // Song → master bus → speakers, with a meter on the bus
    const bus = ctx.createGain();
    bus.connect(ctx.destination);
    const split = ctx.createChannelSplitter(2);
    bus.connect(split);
    this.analysers = [0, 1].map(channel => {
      const a = ctx.createAnalyser();
      a.fftSize = 2048;
      split.connect(a, channel);
      return a;
    });
    this.player = new SongPlayer(ctx, { destination: bus });
    const metronome = new Metronome(ctx);
    this.metronome = metronome;
    this.player.onSchedule = (from, to, timeOf) => {
      // A new stretch replaces any clicks already scheduled from its start (a rebuild restarts the schedule)
      metronome.cancel(timeOf(from));
      if (this.click) metronome.beats(this.store.song.ppq, this.store.song.meter, from, to, timeOf);
    };
    this.player.onEnd = () => {
      this.store.setView({ cursor: this.playedFrom });
      this.changed();
    };
    this.reload();
    this.applySolo();
    this.applyLoop();
    return this.player;
  }

  private reload() {
    try {
      this.player!.load(this.store.song);
      this.applyLayers();
      this.error = null;
    } catch (e) {
      this.error = e instanceof SongError ? e.message : String(e);
    }
  }

  private sync(changes: ReadonlySet<Change>) {
    if (!this.player) return;
    if (changes.has('file')) {
      // A different song: start again from the top, every layer up
      this.player.stop();
      this.arp.releaseAll();
      this.layerLevels.clear();
      this.reload();
      this.changed();
    } else if (changes.has('song')) {
      try {
        this.player.update(this.store.song);
        // An update that rebuilt the song starts every layer at full again
        this.applyLayers();
        this.error = null;
      } catch (e) {
        this.error = e instanceof SongError ? e.message : String(e);
      }
    }
    if (changes.has('view') || changes.has('file')) {
      this.applySolo();
      this.applyLoop();
    }
  }

  /** Fade a layer, as a game would (`player.setLayer`), for the preview */
  public setLayerLevel(layer: string, level: number) {
    if (level >= 1) this.layerLevels.delete(layer);
    else this.layerLevels.set(layer, level);
    try {
      this.player?.setLayer(layer, level, { fade: 0.08 });
    } catch {
      // No song loaded: it applies when one is
    }
    this.changed();
  }

  private applyLayers() {
    if (!this.player?.song) return;
    for (const [layer, level] of this.layerLevels) this.player.setLayer(layer, level, { fade: 0.01 });
  }

  private applySolo() {
    this.player?.setSolo(this.store.view.solo);
  }

  private applyLoop() {
    const { loop, looping } = this.store.view;
    this.player?.setLoop(looping && loop && loop[1] > loop[0] ? loop : null);
  }

  public get playing(): boolean {
    return this.player?.playing ?? false;
  }

  /** The playhead: the audible position while playing, otherwise the cursor */
  public get position(): Tick {
    return this.playing ? this.player!.position : this.store.view.cursor;
  }

  /**
   * Play from a tick (the cursor by default). With `countIn`, the
   * metronome first counts that many bars in, and the song starts after.
   */
  public play(from = this.store.view.cursor, options: { countIn?: number } = {}) {
    const player = this.start();
    if (this.error) return;
    if (player.playing) this.onStopping?.();
    const { loop, looping } = this.store.view;
    // Starting past the end (or past a loop) starts from the top of it
    const end = looping && loop ? loop[1] : songEnd(this.store.song);
    if (from >= end) from = looping && loop ? loop[0] : 0;
    this.playedFrom = from;
    this.metronome!.cancel(0);
    const beats = options.countIn ? countInBeats(this.store.song.ppq, this.store.song.meter, from, options.countIn) : [];
    if (beats.length) {
      const seconds = this.beatSeconds(from);
      const at = this.ctx!.currentTime + 0.1 + beats.length * seconds;
      for (const beat of beats) this.metronome!.click(at - beat.before * seconds, beat.downbeat);
      player.play({ from, at });
    } else player.play({ from });
    this.changed();
  }

  /** How long one beat (the meter's unit) lasts at a tick */
  public beatSeconds(tick: Tick): number {
    const { ppq, meter, tempo } = this.store.song;
    // Tempo is in quarter notes (ppq ticks) per minute
    return (60 / new TempoMap(ppq, tempo).bpmAt(tick)) * (beatTicks(ppq, meterAt(meter, tick)[2]) / ppq);
  }

  /** Still counting in: playing has been asked for, and the song hasn't started yet */
  public get countingIn(): boolean {
    return this.playing && this.heardAt(performance.now()) < this.player!.startTime;
  }

  /**
   * The context time of the music heard at a moment (a performance.now()
   * time, such as an event's timeStamp): output latency behind the time
   * being scheduled.
   */
  public heardAt(time: number): number {
    const ctx = this.ctx!;
    return ctx.currentTime + (time - performance.now()) / 1000 - (ctx.outputLatency || 0);
  }

  /** Stop where the playhead is; stopping again returns to where play started, then to the top */
  public stop() {
    this.metronome?.cancel(0);
    if (this.playing) {
      this.onStopping?.();
      const at = this.player!.position;
      this.player!.stop();
      this.store.setView({ cursor: Math.round(at) });
    } else {
      const { cursor } = this.store.view;
      this.store.setView({ cursor: cursor !== this.playedFrom ? this.playedFrom : 0 });
      this.playedFrom = 0;
    }
    this.changed();
  }

  public toggle() {
    if (this.playing) this.stop();
    else this.play();
  }

  /** Move the playhead; keeps playing if it was */
  public seek(tick: Tick) {
    tick = Math.max(0, Math.round(tick));
    this.store.setView({ cursor: tick });
    if (this.playing) this.play(tick);
  }

  /** Play a note on a track now: previews, the computer keyboard, MIDI input */
  public noteOn(trackId: string, key: number, velocity = 100) {
    const player = this.start();
    if (!this.error) player.noteOn(trackId, key, velocity);
    this.hold(key, 1);
  }

  public noteOff(trackId: string, key: number) {
    if (!this.error) this.player?.noteOff(trackId, key);
    this.hold(key, -1);
  }

  /**
   * A key played live (computer keyboard, MIDI) at `time`, a
   * performance.now() time: through the track's arpeggiator if it has one
   */
  public liveOn(trackId: string, key: number, velocity: number, time: number) {
    if (!this.arp.arpOf(trackId)) return this.noteOn(trackId, key, velocity);
    this.start();
    if (!this.error) this.arp.press(trackId, key, velocity, time);
    this.hold(key, 1);
  }

  public liveOff(trackId: string, key: number) {
    if (!this.arp.holds(trackId, key)) return this.noteOff(trackId, key);
    this.arp.release(trackId, key);
    this.hold(key, -1);
  }

  private hold(key: number, change: 1 | -1) {
    const count = (this.held.get(key) ?? 0) + change;
    if (count > 0) this.held.set(key, count);
    else this.held.delete(key);
    this.heldChanged();
  }

  /** Called when the set of held keys changes */
  public onHeld(listener: () => void): () => void {
    this.heldListeners.add(listener);
    return () => this.heldListeners.delete(listener);
  }

  private heldChanged() {
    for (const l of this.heldListeners) l();
  }

  /** Peak levels on the master bus since the last call */
  public levels(): Levels {
    const peak: [number, number] = [0, 0];
    this.analysers.forEach((a, i) => {
      a.getFloatTimeDomainData(this.samples);
      let p = 0;
      for (let j = 0; j < this.samples.length; j++) p = Math.max(p, Math.abs(this.samples[j]));
      peak[i] = p;
    });
    return { peak };
  }

  /** Output latency in milliseconds, once audio has started */
  public get latency(): number | null {
    if (!this.ctx) return null;
    return Math.round(((this.ctx.outputLatency || 0) + (this.ctx.baseLatency || 0)) * 1000);
  }
}
