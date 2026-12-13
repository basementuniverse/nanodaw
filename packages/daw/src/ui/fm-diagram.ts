import { fmAlgorithm } from '@basementuniverse/song-runtime';

// A small drawing of an FM algorithm: operators as numbered boxes, each
// modulator above the operators it bends, carriers on the bottom row
// feeding the output line. Operators the patch leaves out are dashed.

const SVG = 'http://www.w3.org/2000/svg';
const BOX_W = 18;
const BOX_H = 15;
const STEP_X = 26;
const STEP_Y = 24;
const PAD = 4;

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, text?: string): SVGElementTagNameMap[K] {
  const e = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
  if (text) e.textContent = text;
  return e;
}

/** Where each operator goes: column (in steps, may be fractional) and row (0 is the carriers) */
export function algorithmLayout(algorithm: number): Map<number, { x: number; row: number }> {
  const { mods, carriers } = fmAlgorithm(algorithm);
  const targets = (op: number) => mods.filter(([from]) => from === op).map(([, to]) => to);
  const rows = new Map<number, number>();
  const rowOf = (op: number): number => {
    if (!rows.has(op)) rows.set(op, carriers.includes(op) ? 0 : 1 + Math.max(0, ...targets(op).map(rowOf)));
    return rows.get(op)!;
  };
  const layout = new Map<number, { x: number; row: number }>();
  carriers.forEach((op, i) => layout.set(op, { x: i, row: 0 }));
  const ops = [1, 2, 3, 4].filter(op => !carriers.includes(op)).sort((a, b) => rowOf(a) - rowOf(b) || a - b);
  for (const op of ops) {
    const xs = targets(op).map(t => layout.get(t)!.x);
    layout.set(op, { x: xs.reduce((a, b) => a + b, 0) / xs.length, row: rowOf(op) });
  }
  // Operators that landed in the same place share it side by side
  const groups = new Map<string, number[]>();
  for (const [op, { x, row }] of layout) groups.set(`${x}:${row}`, [...(groups.get(`${x}:${row}`) ?? []), op]);
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.sort((a, b) => a - b).forEach((op, k) => (layout.get(op)!.x += k - (group.length - 1) / 2));
  }
  return layout;
}

/** The diagram, with `present[i]` saying whether operator i + 1 is in the patch */
export function algorithmDiagram(algorithm: number, present: boolean[]): SVGSVGElement {
  const { mods, carriers } = fmAlgorithm(algorithm);
  const layout = algorithmLayout(algorithm);
  const xs = [...layout.values()].map(p => p.x);
  const minX = Math.min(...xs);
  const top = Math.max(...[...layout.values()].map(p => p.row));
  const width = (Math.max(...xs) - minX) * STEP_X + BOX_W + 2 * PAD;
  const height = top * STEP_Y + BOX_H + 2 * PAD + 8;
  const at = (op: number) => {
    const p = layout.get(op)!;
    return { x: PAD + (p.x - minX) * STEP_X, y: PAD + (top - p.row) * STEP_Y };
  };

  const root = svg('svg', { class: 'alg-diagram', width, height, viewBox: `0 0 ${width} ${height}` });
  const busY = height - PAD;
  const carrierXs = carriers.map(op => at(op).x + BOX_W / 2);
  root.append(svg('line', { class: 'alg-wire', x1: Math.min(...carrierXs), x2: Math.max(...carrierXs) + 0.01, y1: busY, y2: busY }));
  for (const op of carriers) {
    const p = at(op);
    root.append(svg('line', { class: 'alg-wire', x1: p.x + BOX_W / 2, x2: p.x + BOX_W / 2, y1: p.y + BOX_H, y2: busY }));
  }
  for (const [from, to] of mods) {
    const a = at(from);
    const b = at(to);
    root.append(svg('line', { class: 'alg-wire', x1: a.x + BOX_W / 2, y1: a.y + BOX_H, x2: b.x + BOX_W / 2, y2: b.y }));
  }
  for (const op of [1, 2, 3, 4]) {
    const p = at(op);
    const kind = `${carriers.includes(op) ? 'carrier' : 'mod'}${present[op - 1] ? '' : ' missing'}`;
    const g = svg('g', { class: `alg-op ${kind}` });
    g.append(svg('rect', { x: p.x + 0.5, y: p.y + 0.5, width: BOX_W - 1, height: BOX_H - 1, rx: 2 }));
    g.append(svg('text', { x: p.x + BOX_W / 2, y: p.y + BOX_H / 2 + 0.5 }, String(op)));
    root.append(g);
  }
  return root;
}
