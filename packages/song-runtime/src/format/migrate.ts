import { SONG_VERSION, type Song } from './types';
import { validateSong, type Problem } from './validate';

/**
 * Bring a song from any earlier format version up to the current one. Each
 * future version adds one step here (v1 → v2, v2 → v3, ...), so old files
 * keep loading.
 */
export function migrateSong(input: unknown): unknown {
  if (typeof input !== 'object' || input === null) return input;
  const song = input as { version?: unknown };
  if (typeof song.version !== 'number') return input;
  if (song.version > SONG_VERSION) {
    throw new Error(`This song is format version ${song.version}; this runtime only reads up to ${SONG_VERSION}`);
  }
  // No older versions exist yet
  return input;
}

export class SongError extends Error {
  public constructor(public problems: Problem[]) {
    super(`Invalid song:\n${problems.map(p => `  ${p.path || '(song)'}: ${p.message}`).join('\n')}`);
  }
}

/** Migrate and validate a song (parsed JSON, or a JSON string); throws a SongError if it's invalid */
export function parseSong(input: unknown): Song {
  const data = migrateSong(typeof input === 'string' ? JSON.parse(input) : input);
  const { errors } = validateSong(data);
  if (errors.length) throw new SongError(errors);
  return data as Song;
}
