import type { MeterPoint, Tick } from '@basementuniverse/song-runtime';
import { beatsIn } from '../view/beats';

// The metronome: a short, soft click on each beat, higher on the first of
// the bar. It's scheduled with the song (the player's onSchedule hook), so
// it stays exact through tempo changes and loops. It goes straight to the
// speakers, after the song's limiter and outside the level meter.

const BAR_HZ = 1760;
const BEAT_HZ = 1175;

export class Metronome {
  /** Clicks already scheduled, so a stop or a restart can take back the ones not yet heard */
  private pending: { time: number; out: GainNode }[] = [];

  public constructor(private readonly ctx: BaseAudioContext) {}

  /** One click at a context time */
  public click(time: number, downbeat: boolean) {
    const { ctx } = this;
    const osc = ctx.createOscillator();
    osc.frequency.value = downbeat ? BAR_HZ : BEAT_HZ;
    const out = ctx.createGain();
    out.gain.setValueAtTime(0, time);
    out.gain.linearRampToValueAtTime(downbeat ? 0.3 : 0.18, time + 0.002);
    out.gain.exponentialRampToValueAtTime(0.0001, time + 0.05);
    osc.connect(out).connect(ctx.destination);
    osc.start(time);
    osc.stop(time + 0.06);
    this.pending = this.pending.filter(p => p.time > ctx.currentTime - 0.1);
    this.pending.push({ time, out });
  }

  /** Click the beats from `from` (inclusive) to `to` (exclusive) */
  public beats(ppq: number, meter: MeterPoint[], from: Tick, to: Tick, timeOf: (tick: Tick) => number) {
    for (const beat of beatsIn(ppq, meter, from, to)) this.click(timeOf(beat.tick), beat.downbeat);
  }

  /** Silence every click due at or after a context time */
  public cancel(from: number) {
    for (const p of this.pending) if (p.time >= from - 1e-4) p.out.disconnect();
    this.pending = this.pending.filter(p => p.time < from - 1e-4);
  }
}
