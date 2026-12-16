import { eqFilters, type EqFx, type Song } from '@basementuniverse/song-runtime';
import type { Cell } from './cells';
import { Canvas, el } from './dom';
import { theme } from './theme';

// An EQ's frequency response, drawn in the routing inspector. It's
// measured from the same biquads the runtime builds (`eqFilters`), on a
// context that never plays, so what you see is what you hear.

const LOW = 20;
const HIGH = 20000;
/** dB at the top and bottom edges */
const SPAN = 18;
const POINTS = 240;

let context: OfflineAudioContext | null = null;
const frequencies = new Float32Array(POINTS).map((_, i) => LOW * Math.pow(HIGH / LOW, i / (POINTS - 1)));

/** The EQ's gain in dB at each of `frequencies` */
export function eqResponse(def: EqFx): Float32Array {
  context ??= new OfflineAudioContext(1, 1, 48000);
  const total = new Float32Array(POINTS).fill(1);
  const magnitude = new Float32Array(POINTS);
  const phase = new Float32Array(POINTS);
  for (const f of eqFilters(context, def).chain) {
    f.getFrequencyResponse(frequencies, magnitude, phase);
    for (let i = 0; i < POINTS; i++) total[i] *= magnitude[i];
  }
  return total.map(m => 20 * Math.log10(Math.max(m, 1e-6)));
}

const xOf = (hz: number, w: number) => (Math.log(hz / LOW) / Math.log(HIGH / LOW)) * w;

/** The response curve of the EQ node `id`, redrawn when its settings change */
export function eqCurveCell(id: string): Cell {
  let def: EqFx | null = null;
  let key = '';
  const canvas = new Canvas('eq-curve', (ctx, w, h) => {
    const yOf = (db: number) => h / 2 - (Math.max(-SPAN, Math.min(SPAN, db)) / SPAN) * (h / 2 - 4);
    ctx.clearRect(0, 0, w, h);

    // Grid: decades and their 2× and 5×, and every 6 dB
    ctx.font = theme.monoSmall;
    ctx.textBaseline = 'bottom';
    for (let decade = 10; decade <= HIGH; decade *= 10) {
      for (const m of [1, 2, 5]) {
        const hz = decade * m;
        if (hz < LOW || hz > HIGH) continue;
        const x = Math.round(xOf(hz, w)) + 0.5;
        ctx.strokeStyle = m === 1 ? theme.grid0 : theme.grid2;
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, h);
        ctx.stroke();
        if (m === 1 && hz > LOW) {
          ctx.fillStyle = theme.text3;
          ctx.fillText(hz >= 1000 ? `${hz / 1000}k` : String(hz), x + 3, h - 1);
        }
      }
    }
    for (let db = -SPAN + 6; db < SPAN; db += 6) {
      const y = Math.round(yOf(db)) + 0.5;
      ctx.strokeStyle = db === 0 ? theme.grid0 : theme.grid1;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
      ctx.stroke();
    }
    if (!def) return;

    // The curve, filled towards 0 dB
    const response = eqResponse(def);
    const points = Array.from(frequencies, (hz, i): [number, number] => [xOf(hz, w), yOf(response[i])]);
    const zero = yOf(0);
    ctx.beginPath();
    ctx.moveTo(0, zero);
    for (const [x, y] of points) ctx.lineTo(x, y);
    ctx.lineTo(w, zero);
    ctx.closePath();
    ctx.fillStyle = 'rgba(232,163,61,0.12)';
    ctx.fill();
    ctx.beginPath();
    points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
    ctx.strokeStyle = theme.accent;
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.lineWidth = 1;

    // A dot at each band's frequency
    const bands = [def.lowCut, def.lowFreq ?? 200, def.midFreq ?? 1000, def.highFreq ?? 5000, def.highCut];
    ctx.fillStyle = theme.text;
    for (const hz of bands) {
      if (hz === undefined) continue;
      const i = Math.round((Math.log(hz / LOW) / Math.log(HIGH / LOW)) * (POINTS - 1));
      if (i < 0 || i >= POINTS) continue;
      ctx.beginPath();
      ctx.arc(points[i][0], points[i][1], 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  });

  return {
    element: el('div', { class: 'eq-curve-wrap', title: 'The EQ’s response: gain against frequency, ±18 dB' }, canvas.element),
    update(song: Song) {
      const node = song.nodes[id];
      const next = node?.type === 'eq' ? node : null;
      const nextKey = JSON.stringify(next);
      if (nextKey === key) return;
      key = nextKey;
      def = next;
      canvas.invalidate();
    },
  };
}
