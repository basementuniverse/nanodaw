import type { Tick } from '@basementuniverse/song-runtime';

/**
 * The horizontal view of a timeline: which ticks are on screen and how
 * wide each one is. The arrangement and the piano roll each have one.
 */
export class TimeView {
  /** Tick at the left edge */
  public start: Tick = 0;
  public pxPerTick = 0.05;
  /** Width of the timeline area, in CSS pixels */
  public width = 800;
  public minPxPerTick = 0.0005;
  public maxPxPerTick = 2;

  public x(tick: Tick): number {
    return (tick - this.start) * this.pxPerTick;
  }

  public tick(x: number): Tick {
    return this.start + x / this.pxPerTick;
  }

  public get end(): Tick {
    return this.tick(this.width);
  }

  /** Zoom by a factor, keeping the tick under `x` where it is */
  public zoom(factor: number, x: number) {
    const anchor = this.tick(x);
    this.pxPerTick = Math.min(this.maxPxPerTick, Math.max(this.minPxPerTick, this.pxPerTick * factor));
    this.start = Math.max(0, anchor - x / this.pxPerTick);
  }

  public scroll(dx: number) {
    this.start = Math.max(0, this.start + dx / this.pxPerTick);
  }

  /** Show a range of ticks across the whole width */
  public fit(from: Tick, to: Tick, margin = 0.02) {
    const span = Math.max(1, to - from);
    this.pxPerTick = Math.min(this.maxPxPerTick, Math.max(this.minPxPerTick, this.width / (span * (1 + margin * 2))));
    this.start = Math.max(0, from - span * margin);
  }

  /**
   * Follow the playhead: when it leaves the right part of the view (or
   * jumps back out of it), page so it sits near the left. True if it moved.
   */
  public follow(tick: Tick): boolean {
    const x = this.x(tick);
    if (x >= 0 && x <= this.width * 0.92) return false;
    this.start = Math.max(0, tick - (this.width * 0.08) / this.pxPerTick);
    return true;
  }
}

// Track colours: muted, analog-console tones that read on a dark panel
const COLOURS = ['#e0a458', '#6fb7a8', '#d9776b', '#9a8fd1', '#8fb569', '#6aa6d6', '#d48fb4', '#c9b45c', '#5fbfc9', '#b88a6a', '#a3a7d9', '#7fc29b'];

export function trackColour(index: number): string {
  return COLOURS[index % COLOURS.length];
}
