import { SongPlayer, songEnd, SongError, type Tick } from '@basementuniverse/song-runtime';
import type { Change, Store } from '../state/store';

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
  /** Keys sounding from previews and live input, with how many sources hold each */
  public readonly held = new Map<number, number>();
  private heldListeners = new Set<() => void>();

  public constructor(private readonly store: Store) {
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
      this.error = null;
    } catch (e) {
      this.error = e instanceof SongError ? e.message : String(e);
    }
  }

  private sync(changes: ReadonlySet<Change>) {
    if (!this.player) return;
    if (changes.has('file')) {
      // A different song: start again from the top
      this.player.stop();
      this.reload();
      this.changed();
    } else if (changes.has('song')) {
      try {
        this.player.update(this.store.song);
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

  public play(from = this.store.view.cursor) {
    const player = this.start();
    if (this.error) return;
    const { loop, looping } = this.store.view;
    // Starting past the end (or past a loop) starts from the top of it
    const end = looping && loop ? loop[1] : songEnd(this.store.song);
    if (from >= end) from = looping && loop ? loop[0] : 0;
    this.playedFrom = from;
    player.play({ from });
    this.changed();
  }

  /** Stop where the playhead is; stopping again returns to where play started, then to the top */
  public stop() {
    if (this.playing) {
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
    this.held.set(key, (this.held.get(key) ?? 0) + 1);
    this.heldChanged();
  }

  public noteOff(trackId: string, key: number) {
    if (!this.error) this.player?.noteOff(trackId, key);
    const count = (this.held.get(key) ?? 0) - 1;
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
