// Songs as a game ships them: the DAW's own state taken out, written compactly.

import { parseSong, usedPatches, type Song } from '@basementuniverse/song-runtime';

export interface GameExport {
  song: Song;
  /** Compact JSON, ready to save */
  text: string;
  /** What was taken out, for a summary ("editor state", "patch ‘lead 2’") */
  removed: string[];
}

/**
 * The song as a game plays it. It's checked first (a broken song throws a
 * SongError, listing every problem), then the editor's state (`ui`) and any
 * patch nothing plays (no track, and no stack a track plays) are taken out. Everything the runtime plays is kept,
 * muted tracks included: a game can bring one in with `setMute`.
 */
export function exportForGame(input: Song | unknown): GameExport {
  const song = parseSong(input);
  const removed: string[] = [];
  const { ui, ...rest } = song;
  if (ui !== undefined) removed.push('editor state');
  const used = usedPatches(song);
  const patches: Song['patches'] = {};
  for (const [name, patch] of Object.entries(song.patches)) {
    if (used.has(name)) patches[name] = patch;
    else removed.push(`patch ‘${name}’`);
  }
  const out: Song = { ...rest, patches };
  return { song: out, text: JSON.stringify(out), removed };
}

/** A song's file name in a game: its title as a slug, then `.song.json` */
export function gameFileName(song: Song): string {
  const slug = song.title.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'song';
  return `${slug}.song.json`;
}
