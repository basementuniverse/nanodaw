import type { Song } from './types';

/**
 * Song JSON that's easy to read and diff: indented, with each note, point
 * and edge on one line. `JSON.parse` reads it back unchanged.
 */
export function stringifySong(song: Song): string {
  return (
    JSON.stringify(song, null, 2)
      // Arrays of plain values (numbers, short strings) go on one line
      .replace(/\[\s*((?:-?[\d.e+-]+|"[^"\n]*"|true|false|null)(?:,\s*(?:-?[\d.e+-]+|"[^"\n]*"|true|false|null))*)\s*\]/g, (_, inner: string) =>
        `[${inner.replace(/\s*\n\s*/g, ' ').replace(/,\s+/g, ', ')}]`,
      ) + '\n'
  );
}
