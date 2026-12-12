// Render a song to WAV through the song runtime, in your installed Google
// Chrome (headless), so the file is exactly what Chrome plays in the DAW
// and the games.
//
//   npm run render -- songs/brandenburg-6-allegro.song.json
//   npm run render -- <song.json> [--out out/x.wav] [--from 0] [--to 7680] [--tail 4] [--rate 48000] [--bits 16]
//
// --from and --to are in ticks. Prints the levels when it's done.

import { mkdirSync, readFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    out: { type: 'string' },
    from: { type: 'string' },
    to: { type: 'string' },
    tail: { type: 'string', default: '4' },
    rate: { type: 'string', default: '48000' },
    bits: { type: 'string', default: '24' },
  },
});

if (positionals.length !== 1) {
  console.error('Usage: npm run render -- <song.json> [--out file.wav] [--from tick] [--to tick] [--tail seconds] [--rate hz] [--bits 16|24]');
  process.exit(1);
}

const songPath = resolve(positionals[0]);
const song = JSON.parse(readFileSync(songPath, 'utf8'));
const out = resolve(values.out ?? join('out', basename(songPath).replace(/(\.song)?\.json$/, '') + '.wav'));
mkdirSync(dirname(out), { recursive: true });

const server = await createServer({
  root: join(import.meta.dirname, '../../render-page'),
  logLevel: 'error',
  server: { port: 0, host: '127.0.0.1' },
  configFile: false,
});
await server.listen();
const url = server.resolvedUrls!.local[0];

const browser = await chromium.launch({ channel: 'chrome', headless: true });
try {
  const page = await browser.newPage();
  page.on('pageerror', e => console.error('page error:', e.message));
  await page.goto(url);
  await page.waitForFunction(() => typeof window.renderToWav === 'function');

  const options = {
    filename: basename(out),
    sampleRate: Number(values.rate),
    tail: Number(values.tail),
    bits: Number(values.bits) as 16 | 24,
    ...(values.from !== undefined ? { from: Number(values.from) } : {}),
    ...(values.to !== undefined ? { to: Number(values.to) } : {}),
  };
  console.log(`Rendering ${basename(songPath)} in ${browser.version().replace(/^/, 'Chrome ')}...`);
  const download = page.waitForEvent('download', { timeout: 0 });
  const stats = await page.evaluate(([s, o]) => window.renderToWav(s, o), [song, options] as const);
  await (await download).saveAs(out);

  const speed = stats.seconds / stats.renderSeconds;
  console.log(`${out}`);
  console.log(`  length   ${stats.seconds.toFixed(1)} s, rendered in ${stats.renderSeconds.toFixed(1)} s (${speed.toFixed(0)}× real time)`);
  console.log(`  peak     ${stats.peakDb} dBFS${stats.clipped ? `, ${stats.clipped} samples at full scale` : ''}`);
  console.log(`  RMS      ${stats.rmsDb} dBFS overall, ${stats.loudestDb} dBFS in the loudest 400 ms`);
  console.log(`  max step ${stats.maxStep} (sample to sample)`);
  if (stats.invalid) console.log(`  ${stats.invalid} samples were NaN or infinite!`);
} finally {
  await browser.close();
  await server.close();
}
