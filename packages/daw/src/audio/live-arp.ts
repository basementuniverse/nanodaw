import {
  arpAccent,
  arpFirstStep,
  ArpPicker,
  arpNoteLength,
  arpRhythm,
  arpStepTicks,
  TempoMap,
  type Arp,
  type ArpHeld,
  type Tick,
} from '@basementuniverse/song-runtime';
import type { Store } from '../state/store';
import type { Engine } from './engine';

// The arpeggiator, played live: keys held on a track with an arpeggiator
// play its pattern now, with the runtime's own step logic, so a recorded
// phrase (the keys as they were held) plays back as it sounded.
//
// While the song plays, steps fall on the song's grid, against the music
// as it was heard when the first key went down; when it's stopped, they
// count from the first key. Each phrase keeps the tempo it started at.

/** How often the clock runs, and how far ahead it schedules a step (seconds) */
const INTERVAL = 8;
const AHEAD = 0.03;

interface Sounding {
  note: unknown;
  /** The held key it came from */
  source: number;
  start: number;
  end: number;
}

interface Phrase {
  track: string;
  held: Map<number, ArpHeld>;
  order: number;
  picker: ArpPicker;
  /** Ticks a step, at the arp's rate when the phrase started */
  step: Tick;
  /** The clock: a tick, the context time it sounds at, and seconds per tick */
  anchor: { tick: Tick; time: number; spt: number; playing: boolean };
  /** The next grid step to play */
  next: number;
  sounding: Sounding[];
  /** Chord mode: the chord sounding now, which a new key joins */
  chord: { end: number; shift: number; accent: boolean } | null;
}

export class LiveArp {
  private phrases = new Map<string, Phrase>();
  private timer: ReturnType<typeof setInterval> | null = null;

  public constructor(
    private readonly store: Store,
    private readonly engine: Engine,
  ) {}

  /** The track's arpeggiator, if it has one that's on */
  public arpOf(track: string): Arp | null {
    const arp = this.store.song.tracks.find(t => t.id === track)?.arp;
    return arp && !arp.bypass ? arp : null;
  }

  /** Whether a key on a track is held through the arpeggiator */
  public holds(track: string, key: number): boolean {
    return this.phrases.get(track)?.held.has(key) ?? false;
  }

  /** A key went down at `time` (a performance.now() time) */
  public press(track: string, key: number, velocity: number, time: number) {
    const arp = this.arpOf(track);
    const ctx = this.engine.ctx;
    if (!arp || !ctx || !this.engine.player) return;
    let phrase = this.phrases.get(track);
    if (phrase) {
      phrase.held.set(key, { key, velocity, order: phrase.order++ });
      // A chord sounding now takes the new key straight away
      const now = ctx.currentTime;
      if (arp.mode === 'chord' && phrase.chord && now < phrase.chord.end) {
        const { end, shift, accent } = phrase.chord;
        this.play(phrase, key, key + shift, accent ? arpAccent(velocity) : velocity, now, end);
      }
      return;
    }
    const step = arpStepTicks(arp, this.store.song.ppq);
    phrase = { track, held: new Map([[key, { key, velocity, order: 0 }]]), order: 1, picker: new ArpPicker(arp), step, anchor: this.anchor(time), next: 0, sounding: [], chord: null };
    this.phrases.set(track, phrase);
    // The first step plays now, wherever the grid is
    const first = arpFirstStep(phrase.anchor.tick, step);
    this.step(phrase, arp, first, ctx.currentTime, phrase.anchor.tick, true);
    phrase.next = first + 1;
    this.timer ??= setInterval(() => this.run(), INTERVAL);
  }

  /** A key came up */
  public release(track: string, key: number) {
    const phrase = this.phrases.get(track);
    if (!phrase || !phrase.held.delete(key)) return;
    const now = this.engine.ctx?.currentTime ?? 0;
    for (const s of phrase.sounding) if (s.source === key && s.end > now) this.stop(s, now);
    phrase.sounding = phrase.sounding.filter(s => s.source !== key && s.end > now);
    if (!phrase.held.size) this.end(phrase);
  }

  /** Let go of everything (the song changed underneath, or the arp was turned off) */
  public releaseAll() {
    for (const phrase of [...this.phrases.values()]) this.end(phrase);
  }

  private end(phrase: Phrase) {
    const now = this.engine.ctx?.currentTime ?? 0;
    for (const s of phrase.sounding) if (s.end > now) this.stop(s, now);
    this.phrases.delete(phrase.track);
    if (!this.phrases.size && this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private stop(s: Sounding, now: number) {
    // A step scheduled a moment ahead ends as it starts
    this.engine.player?.stopNote(s.note, Math.max(now, s.start));
    s.end = Math.min(s.end, Math.max(now, s.start));
  }

  /** Where the clock starts: the song position heard at `time` if playing, otherwise now at 0 */
  private anchor(time: number): Phrase['anchor'] {
    const ctx = this.engine.ctx!;
    const player = this.engine.player!;
    const song = this.store.song;
    const tempo = new TempoMap(song.ppq, song.tempo);
    if (this.engine.playing && !this.engine.countingIn) {
      const heard = this.engine.heardAt(time);
      const tick = player.positionAt(heard);
      return { tick, time: heard, spt: 60 / tempo.bpmAt(tick) / song.ppq, playing: true };
    }
    return { tick: 0, time: ctx.currentTime, spt: 60 / tempo.bpmAt(this.store.view.cursor) / song.ppq, playing: false };
  }

  private timeOf(phrase: Phrase, tick: Tick): number {
    const { anchor } = phrase;
    return anchor.time + (tick - anchor.tick) * anchor.spt;
  }

  private run() {
    const ctx = this.engine.ctx;
    if (!ctx) return;
    const now = ctx.currentTime;
    for (const phrase of [...this.phrases.values()]) {
      const arp = this.arpOf(phrase.track);
      if (!arp) {
        this.end(phrase);
        continue;
      }
      // Playing started or stopped: carry on from the next step of the new clock
      const playing = this.engine.playing && !this.engine.countingIn;
      if (playing !== phrase.anchor.playing) {
        phrase.anchor = this.anchor(performance.now());
        phrase.next = Math.ceil(phrase.anchor.tick / phrase.step);
      }
      phrase.sounding = phrase.sounding.filter(s => s.end > now);
      for (let guard = 0; guard < 64; guard++) {
        const tick = phrase.next * phrase.step;
        const at = this.timeOf(phrase, tick);
        if (at > now + AHEAD) break;
        this.step(phrase, arp, phrase.next, Math.max(at, now), tick, false);
        phrase.next++;
      }
    }
  }

  /** Play grid step `index` at context time `at` (song tick `tick`) */
  private step(phrase: Phrase, arp: Arp, index: number, at: number, tick: Tick, first: boolean) {
    let kind = arpRhythm(arp, index);
    if (first && kind === '_') kind = 'x';
    if (kind === '_') return;
    phrase.chord = null;
    if (kind === '-') return;
    // The steps tied to this one, as the rhythm says
    let ties = 0;
    while (ties < 64 && arpRhythm(arp, index + 1 + ties) === '_') ties++;
    const endTick = (index + 1 + ties) * phrase.step;
    const span = endTick - tick;
    const end = at + arpNoteLength(arp, span, phrase.step) * phrase.anchor.spt;
    const shift = 12 * phrase.picker.chordOctave;
    const accent = kind === 'X';
    const held = [...phrase.held.values()];
    for (const { key, held: h } of phrase.picker.pick(held, tick)) {
      this.play(phrase, h.key, key, accent ? arpAccent(h.velocity) : h.velocity, at, end);
    }
    if (arp.mode === 'chord') phrase.chord = { end, shift, accent };
  }

  private play(phrase: Phrase, source: number, key: number, velocity: number, start: number, end: number) {
    const note = this.engine.player?.playNote(phrase.track, key, velocity, start, end);
    if (note) phrase.sounding.push({ note, source, start, end });
  }
}
