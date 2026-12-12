import { parseSong } from '../format/migrate';
import type { Song, Tick } from '../format/types';
import { buildSong } from '../graph/build';
import { TempoMap } from '../time/tempo-map';
import { Scheduler, songEnd } from './scheduler';

export interface RenderOptions {
  sampleRate?: number;
  /** Start tick; 0 by default */
  from?: Tick;
  /** End tick; the song's end by default */
  to?: Tick;
  /** Seconds after the end, for releases and reverb tails. 3 by default */
  tail?: number;
}

/** Seconds of song scheduled ahead of the render, between suspends */
const CHUNK = 1;

/**
 * Render a song to an AudioBuffer in an OfflineAudioContext, through the
 * same graph and scheduler as live playback. Notes are scheduled a chunk at
 * a time, suspending the render in between, so even a long song only ever
 * has a few seconds of voices in the graph.
 */
export async function renderSong(input: Song | string | unknown, options: RenderOptions = {}): Promise<AudioBuffer> {
  const song = parseSong(input);
  const sampleRate = options.sampleRate ?? 48000;
  const tempo = new TempoMap(song.ppq, song.tempo);
  const from = options.from ?? 0;

  const to = options.to ?? songEnd(song);

  const duration = tempo.tickToSeconds(to) - tempo.tickToSeconds(from) + (options.tail ?? 3);
  const ctx = new OfflineAudioContext(2, Math.ceil(duration * sampleRate), sampleRate);
  const built = buildSong(ctx, song, ctx.destination, 0);
  const scheduler = new Scheduler(built, { loop: null, end: to });
  scheduler.start(from, 0);
  scheduler.scheduleUntil(CHUNK * 2);
  for (let t = CHUNK; t < duration; t += CHUNK) {
    const until = t + CHUNK * 2;
    void ctx.suspend(t).then(() => {
      scheduler.scheduleUntil(until);
      void ctx.resume();
    });
  }
  return ctx.startRendering();
}
