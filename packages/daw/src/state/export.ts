import { renderSong } from '@basementuniverse/song-runtime';
import { exportForGame, gameFileName } from '@basementuniverse/song-tools/export';
import { encodeWav } from '@basementuniverse/song-tools/wav';
import type { Store } from './store';

// Exports: the song for a game (compact, without the editor's state), and a
// WAV render for previews. Chrome's save picker remembers each kind's folder
// separately, so game exports keep going to the game's music folder.

interface SavePicker {
  showSaveFilePicker?(options: {
    id?: string;
    suggestedName?: string;
    types?: { description: string; accept: Record<string, string[]> }[];
  }): Promise<FileSystemFileHandle>;
}

const fs = window as unknown as SavePicker;

/** Where to save: a file handle, a name to download as, or null if cancelled */
async function pick(id: string, name: string, description: string, mime: string, extension: string): Promise<FileSystemFileHandle | string | null> {
  if (!fs.showSaveFilePicker) return name;
  try {
    return await fs.showSaveFilePicker({ id, suggestedName: name, types: [{ description, accept: { [mime]: [extension] } }] });
  } catch {
    return null;
  }
}

async function write(target: FileSystemFileHandle | string, data: Blob): Promise<string> {
  if (typeof target === 'string') {
    const url = URL.createObjectURL(data);
    const a = document.createElement('a');
    a.href = url;
    a.download = target;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    return target;
  }
  const writable = await target.createWritable();
  await writable.write(data);
  await writable.close();
  return target.name;
}

async function gzipSize(text: string): Promise<number | null> {
  if (typeof CompressionStream === 'undefined') return null;
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return (await new Response(stream).arrayBuffer()).byteLength;
}

const kb = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;

/** Save the song for a game. Returns a summary for a toast, or null if cancelled */
export async function exportSongForGame(store: Store): Promise<string | null> {
  // Checked first, so a broken song fails before asking where to save
  const { text, removed } = exportForGame(store.song);
  const target = await pick('game-export', gameFileName(store.song), 'Song for a game', 'application/json', '.json');
  if (!target) return null;
  const name = await write(target, new Blob([text], { type: 'application/json' }));
  const zipped = await gzipSize(text);
  const size = zipped === null ? kb(text.length) : `${kb(text.length)}, ${kb(zipped)} gzipped`;
  return `Exported ${name} (${size})${removed.length ? `, without ${removed.join(', ')}` : ''}`;
}

/**
 * Render the whole song to a WAV file, as the game would play it (mutes
 * count; the DAW's solo doesn't). `onStart` is told once rendering begins.
 */
export async function exportWav(store: Store, onStart: () => void): Promise<string | null> {
  const song = store.song;
  const target = await pick('wav-export', gameFileName(song).replace(/\.song\.json$/, '.wav'), 'WAV audio', 'audio/wav', '.wav');
  if (!target) return null;
  const started = performance.now();
  onStart();
  const buffer = await renderSong(song, { sampleRate: 48000, tail: 4 });
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) => buffer.getChannelData(c));
  const name = await write(target, new Blob([encodeWav(channels, buffer.sampleRate, 24)], { type: 'audio/wav' }));
  const took = (performance.now() - started) / 1000;
  return `Rendered ${name}: ${buffer.duration.toFixed(1)} s of audio in ${took.toFixed(1)} s`;
}
