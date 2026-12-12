// Convert the Portal game's music into song files.
//
//   npm run convert                          all four pieces
//   npm run convert -- brandenburg-6-allegro just one
//   npm run convert -- --music <dir> --out <dir>
//
// Reads <music>/<id>.json (default ../portal-game/web/music) and the
// arrangements in packages/song-tools/fixtures, and writes
// <out>/<id>.song.json (default songs/).

import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { validateSong } from '@basementuniverse/song-runtime';
import { convertGameScore, type ConvertOptions, type GameArrangement, type GameScore } from '../convert-game-score';
import { formatSong } from '../format-song';

const here = import.meta.dirname;
const arrangements: GameArrangement[] = JSON.parse(readFileSync(join(here, '../../fixtures/portal-arrangements.json'), 'utf8'));

/**
 * Per-piece extras: friendlier track names, and a master gain found by
 * rendering, which puts each piece's loudest 400 ms at about −15 dBFS RMS
 * (peaks then land between −2 and −5 dBFS), so they all sit at one level.
 */
const EXTRAS: Record<string, ConvertOptions> = {
  'minuet-in-g': { masterGain: 2.57 },
  'ave-maria': { masterGain: 1.6 },
  'brandenburg-2-allegro': { masterGain: 1.55 },
  'brandenburg-6-allegro': {
    masterGain: 2.2,
    names: { v1: 'Viola 1', v2: 'Viola 2', g1: 'Gamba 1', g2: 'Gamba 2', vc: 'Cello', vn: 'Violone' },
  },
};

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    music: { type: 'string', default: '../portal-game/web/music' },
    out: { type: 'string', default: 'songs' },
  },
});

const ids = positionals.length ? positionals : arrangements.map(a => a.id);
mkdirSync(values.out!, { recursive: true });
let failed = false;
for (const id of ids) {
  const arrangement = arrangements.find(a => a.id === id);
  if (!arrangement) {
    console.error(`No arrangement called "${id}". Known: ${arrangements.map(a => a.id).join(', ')}`);
    failed = true;
    continue;
  }
  const score: GameScore = JSON.parse(readFileSync(resolve(values.music!, `${id}.json`), 'utf8'));
  const song = convertGameScore(score, arrangement, EXTRAS[id]);
  const { errors, warnings } = validateSong(song);
  for (const p of [...errors, ...warnings]) console.warn(`  ${id}: ${p.path}: ${p.message}`);
  if (errors.length) {
    failed = true;
    continue;
  }
  const file = join(values.out!, `${id}.song.json`);
  const json = formatSong(song);
  writeFileSync(file, json);
  const notes = song.tracks.reduce((n, t) => n + t.notes.length, 0);
  console.log(`${file}: ${song.tracks.length} tracks, ${notes} notes, ${(json.length / 1024).toFixed(0)} KB`);
}
process.exit(failed ? 1 : 0);
