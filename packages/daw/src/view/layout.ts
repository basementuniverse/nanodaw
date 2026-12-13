import type { Song } from '@basementuniverse/song-runtime';

const COLUMN = 270;
const ROW = 76;

/**
 * Default positions: tracks on the left, each effect one column right of
 * whatever feeds it, master on the far right, and macros in a row above.
 */
export function autoLayout(song: Song): Record<string, [number, number]> {
  const depth = new Map<string, number>(song.tracks.map(t => [t.id, 0]));
  const ids = Object.keys(song.nodes);
  // Longest path from a track (routing has no cycles; the validator checks)
  for (let pass = 0; pass <= ids.length; pass++) {
    for (const [from, to] of song.edges) {
      if (to === 'master' || !depth.has(from)) continue;
      depth.set(to, Math.max(depth.get(to) ?? 0, depth.get(from)! + 1));
    }
  }
  for (const id of ids) if (!depth.has(id)) depth.set(id, 1);
  const deepest = Math.max(0, ...depth.values());
  depth.set('master', deepest + 1);
  const columns = new Map<number, string[]>();
  for (const [id, d] of depth) columns.set(d, [...(columns.get(d) ?? []), id]);
  const tallest = Math.max(...[...columns.values()].map(c => c.length));
  const positions: Record<string, [number, number]> = {};
  for (const [d, column] of columns) {
    const offset = ((tallest - column.length) * ROW) / 2;
    column.forEach((id, i) => (positions[id] = [d * COLUMN, offset + i * ROW]));
  }
  (song.macros ?? []).forEach((m, i) => (positions[`macro.${m.id}`] = [i * 190, -ROW * 1.6]));
  return positions;
}

