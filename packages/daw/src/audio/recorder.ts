import type { Tick } from '@basementuniverse/song-runtime';
import { setLane } from '../state/fx-edits';
import type { Store } from '../state/store';
import { addPoint, addTrackNote, latchLane, recordGrid, takeNote, type Touch } from '../state/take';
import { paramInfo } from '../view/params';
import type { Engine } from './engine';
import type { LiveInput } from './live-input';
import type { MidiLearn } from './midi-learn';

// Recording: notes played on the keyboard (computer or MIDI) go into the
// track they were played on, and knobs mapped with MIDI learn write their
// moves into automation lanes. A take is one undo step.
//
// Timing: a note lands where it was played against the music you could
// hear then. Each MIDI message carries the time it arrived, and the output
// latency is allowed for (Engine.heardAt). The timing offset corrects
// what's left, such as the time a USB keyboard takes to send.

const PREFS_KEY = 'minidaw.record';

export interface RecordPrefs {
  /** Bars of count-in when recording starts from a stop (0 for none) */
  countIn: number;
  /** Quantise note starts to the grid as they're recorded */
  quantise: boolean;
  /** The metronome clicks while playing */
  click: boolean;
  /** Milliseconds to move recorded notes earlier (later if negative) */
  offset: number;
}

const DEFAULT_PREFS: RecordPrefs = { countIn: 1, quantise: false, click: true, offset: 0 };

interface Held {
  track: string;
  key: number;
  velocity: number;
  start: Tick;
}

export class Recorder {
  public recording = false;
  public prefs: RecordPrefs;
  /** Notes recorded in this take */
  public notes = 0;
  private held = new Map<string, Held>();
  private touches = new Map<string, Touch & { last: Tick }>();
  private take = 0;
  private listeners = new Set<() => void>();

  public constructor(
    private readonly store: Store,
    private readonly engine: Engine,
    live: LiveInput,
    learn: MidiLearn,
  ) {
    let saved: Partial<RecordPrefs> = {};
    try {
      saved = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Partial<RecordPrefs>;
    } catch {
      // A broken entry: the defaults
    }
    this.prefs = { ...DEFAULT_PREFS, ...saved };
    engine.click = this.prefs.click;
    live.onNote = (track, key, velocity, time) => this.note(track, key, velocity, time);
    learn.record = (path, value) => this.control(path, value);
    // Playing from somewhere else ends the notes held so far; stopping ends the take
    engine.onStopping = () => this.flush();
    engine.onChange(() => {
      if (this.recording && !engine.playing) this.stop();
    });
  }

  public onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed() {
    for (const l of this.listeners) l();
  }

  public setPref<K extends keyof RecordPrefs>(key: K, value: RecordPrefs[K]) {
    this.prefs = { ...this.prefs, [key]: value };
    localStorage.setItem(PREFS_KEY, JSON.stringify(this.prefs));
    this.engine.click = this.prefs.click;
    if (key === 'click' && !value && this.engine.ctx) this.engine.metronome?.cancel(this.engine.ctx.currentTime);
    this.changed();
  }

  /**
   * Start recording: from the cursor after a count-in, or straight away if
   * the song is playing (punch in). While recording, stop recording and
   * carry on playing (punch out).
   */
  public toggle() {
    if (this.recording) {
      this.stop();
      return;
    }
    if (!this.store.view.selected) throw new Error('Select a track to record into first.');
    this.recording = true;
    this.take++;
    this.notes = 0;
    if (!this.engine.playing) this.engine.play(undefined, { countIn: this.prefs.countIn });
    else this.engine.start();
    if (this.engine.error) this.recording = false;
    this.changed();
  }

  /** Stop recording (playing goes on, if it was) */
  public stop() {
    this.flush();
    this.recording = false;
    this.store.seal();
    this.changed();
  }

  /** Where a note played at a moment (a performance.now() time) belongs, as a context time */
  private heard(time: number): number {
    return this.engine.heardAt(time) - this.prefs.offset / 1000;
  }

  private note(track: string, key: number, velocity: number, time: number) {
    const player = this.engine.player;
    if (!this.recording || !player?.playing) return;
    const id = `${track}:${key}`;
    const heard = this.heard(time);
    if (velocity > 0) {
      // In the count-in, a note just before the start (half a beat) counts as on it; earlier ones are practice
      const start = player.startTime;
      if (heard < start - this.engine.beatSeconds(player.positionAt(start)) / 2) return;
      this.held.set(id, { track, key, velocity, start: player.positionAt(heard) });
    } else {
      const held = this.held.get(id);
      if (!held) return;
      this.held.delete(id);
      this.write(held, player.positionAt(heard));
    }
  }

  private write(held: Held, end: Tick) {
    const { song, view } = this.store;
    const note = takeNote(held.key, held.velocity, held.start, end, {
      ppq: song.ppq,
      meter: song.meter,
      grid: this.prefs.quantise ? recordGrid(view.grid) : 'off',
      loopEnd: view.looping && view.loop ? view.loop[1] : null,
    });
    this.store.edit('Record', s => addTrackNote(s, held.track, note), { merge: `record:${this.take}`, gesture: true });
    this.notes++;
    this.changed();
  }

  /** A MIDI-learned knob moved: while recording, it writes into the param's lane */
  private control(path: string, value: number): boolean {
    const player = this.engine.player;
    if (!this.recording || !player?.playing || this.engine.countingIn) return false;
    const tick = Math.round(player.position);
    let touch = this.touches.get(path);
    if (touch && tick < touch.last) {
      // The loop jumped back: the last pass's knob held to the loop's end
      const { loop, looping } = this.store.view;
      this.release(path, touch, looping && loop ? Math.max(loop[1], touch.last) : touch.last);
      touch = undefined;
    }
    // The song after any release above: a new pass starts from what the last one left
    const { song } = this.store;
    if (!touch) {
      const base = paramInfo(song, path)?.read(song) ?? NaN;
      touch = { start: tick, last: tick, original: song.automation?.[path] ?? null, base: Number.isFinite(base) ? base : null, points: [] };
      this.touches.set(path, touch);
    }
    touch.points = addPoint(touch.points, tick, value, song.ppq / 16);
    touch.last = tick;
    this.lane(path, latchLane(touch, null, song.ppq / 8));
    return true;
  }

  /** Let go of a knob: it held its last value up to `at` */
  private release(path: string, touch: Touch & { last: Tick }, at: Tick) {
    this.lane(path, latchLane(touch, at, this.store.song.ppq / 8));
    this.touches.delete(path);
  }

  private lane(path: string, points: ReturnType<typeof latchLane>) {
    this.store.edit('Record', s => setLane(s, path, points), { merge: `record:${this.take}`, gesture: true });
  }

  /** Finish the notes still held (where the playhead is) and release the knobs */
  private flush() {
    const player = this.engine.player;
    const now = player?.playing ? player.position : null;
    if (now !== null) for (const held of this.held.values()) this.write(held, now);
    this.held.clear();
    for (const [path, touch] of [...this.touches]) this.release(path, touch, now !== null && now >= touch.last ? Math.round(now) : touch.last);
  }
}
