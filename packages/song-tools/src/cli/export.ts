// Export songs for a game: compact JSON, without the DAW's own state or
// unused patches (see src/export.ts).
//
//   npm run export -- songs/*.song.json --out ../portal-game/web/music
//
// Keeps each file's name; --out is out/ by default. Prints each file's size,
// and its size gzipped (what a web server usually sends).

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import { exportForGame } from '../export';

const { values, positionals } = parseArgs({ allowPositionals: true, options: { out: { type: 'string', default: 'out' } } });
if (!positionals.length) {
  console.error('Usage: npm run export -- <song.json>... [--out dir]');
  process.exit(1);
}

const outDir = resolve(values.out!);
mkdirSync(outDir, { recursive: true });
const kb = (n: number) => `${(n / 1024).toFixed(1)} KB`;
let failed = false;
for (const path of positionals) {
  const name = basename(path).replace(/(\.song)?\.json$/, '') + '.song.json';
  try {
    const { text, removed } = exportForGame(JSON.parse(readFileSync(path, 'utf8')));
    writeFileSync(join(outDir, name), text);
    const note = removed.length ? `; took out ${removed.join(', ')}` : '';
    console.log(`${name}: ${kb(text.length)}, ${kb(gzipSync(text).length)} gzipped${note}`);
  } catch (e) {
    failed = true;
    console.error(`${path}: ${(e as Error).message}`);
  }
}
console.log(`→ ${outDir}`);
if (failed) process.exit(1);
