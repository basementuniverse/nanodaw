// After tsc has written the declarations to dist/types:
//
// - Relative imports get their `.js` extensions, which TypeScript needs in a
//   game that resolves modules the Node way ("moduleResolution": "node16"
//   or "nodenext").
// - A copy goes to dist/types-cjs, marked as CommonJS, for games whose
//   TypeScript compiles to CommonJS: they `require` dist/song-runtime.cjs.

import { cpSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '../dist');
const esm = join(root, 'types');
const cjs = join(root, 'types-cjs');

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (name.endsWith('.d.ts')) yield path;
  }
}

let fixed = 0;
for (const file of files(esm)) {
  const text = readFileSync(file, 'utf8');
  const out = text.replace(/(from\s+|import\()(['"])(\.{1,2}\/[^'"]+)\2/g, (whole, lead, quote, spec) => {
    if (/\.(js|cjs|mjs)$/.test(spec)) return whole;
    const base = resolve(dirname(file), spec);
    const target = existsSync(`${base}.d.ts`) ? `${spec}.js` : existsSync(join(base, 'index.d.ts')) ? `${spec}/index.js` : null;
    if (!target) throw new Error(`${file}: can't resolve ${spec}`);
    fixed++;
    return `${lead}${quote}${target}${quote}`;
  });
  if (out !== text) writeFileSync(file, out);
}

rmSync(cjs, { recursive: true, force: true });
cpSync(esm, cjs, { recursive: true });
writeFileSync(join(cjs, 'package.json'), '{ "type": "commonjs" }\n');
console.log(`types: ${fixed} imports given extensions; CommonJS copy in dist/types-cjs`);
