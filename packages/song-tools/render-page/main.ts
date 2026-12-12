// Runs inside Chrome, driven by cli/render.ts: renders a song with the
// runtime's own offline renderer, measures it, and hands back a WAV as a
// download (which Playwright saves to disk).

import { renderSong, type RenderOptions } from '../../song-runtime/src/index';
import { encodeWav, measure } from '../src/wav';

declare global {
  interface Window {
    renderToWav(song: unknown, options: RenderOptions & { filename: string; bits?: 16 | 24 }): Promise<ReturnType<typeof measure> & { renderSeconds: number }>;
  }
}

window.renderToWav = async (song, options) => {
  const started = performance.now();
  const buffer = await renderSong(song, options);
  const renderSeconds = (performance.now() - started) / 1000;
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  const stats = measure(channels, buffer.sampleRate);
  const wav = encodeWav(channels, buffer.sampleRate, options.bits ?? 24);
  const url = URL.createObjectURL(new Blob([wav], { type: 'audio/wav' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = options.filename;
  document.body.append(a);
  a.click();
  return { ...stats, renderSeconds };
};
