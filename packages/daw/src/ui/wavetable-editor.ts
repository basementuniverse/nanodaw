import { MAX_FRAMES, wavetableCycle, type Wavetable } from '@basementuniverse/song-runtime';
import { Canvas, drag, el } from './dom';
import { dropdown, type MenuEntry } from './menu';

// The wavetable's frames: a strip of thumbnails (click one to edit it; the
// marker shows where the position is), the selected frame's harmonics as
// bars to draw on, and one cycle of the sound at the current position.
//
// Drawing changes a frame as one undo step per stroke. Ctrl or the right
// button rubs harmonics out.

const SHOWN = 32;
const round = (v: number) => Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;

/** A frame as stored: rounded, without trailing silent harmonics */
export function tidyFrame(levels: number[]): number[] {
  const frame = levels.map(round);
  while (frame.length && frame[frame.length - 1] === 0) frame.pop();
  return frame;
}

const harmonics = (count: number, level: (h: number) => number) => tidyFrame(Array.from({ length: count }, (_, i) => level(i + 1)));

/** Shapes to start a frame from */
export const SHAPES: [name: string, frame: number[]][] = [
  ['Sine', [1]],
  ['Saw', harmonics(SHOWN, h => 1 / h)],
  ['Square', harmonics(SHOWN, h => (h % 2 ? 1 / h : 0))],
  ['Triangle', harmonics(SHOWN, h => (h % 2 ? 1 / (h * h) : 0))],
  ['Organ', [1, 0.7, 0.5, 0.5, 0, 0.3, 0, 0.25]],
  ['Hollow', harmonics(16, h => (h === 1 ? 0.5 : h % 2 ? 1 / Math.sqrt(h) : 0))],
  ['Bright', harmonics(24, h => 0.9 - h * 0.03)],
  ['Vowel “ah”', [0.6, 0.9, 1, 0.7, 0.4, 0.25, 0.3, 0.35, 0.25, 0.1, 0.05]],
];

export interface TableEditorOptions {
  /** Change one frame; `stroke` is the same for every change in one drag */
  setFrame(index: number, frame: number[], stroke: string): void;
  /** Replace the frames (add, remove, a shape) as one step */
  setFrames(frames: number[][], label: string): void;
  /** A stroke has ended */
  seal(): void;
  onError(e: unknown): void;
}

export function createTableEditor(options: TableEditorOptions) {
  let table: Wavetable = { frames: [[1]], position: 0 };
  let selected = 0;
  let strokes = 0;

  const frames = () => table.frames;
  const current = () => frames()[Math.min(selected, frames().length - 1)] ?? [];

  // ---- the strip of frames ------------------------------------------------------------

  const strip = el('div', { class: 'frame-strip' });
  const marker = el('div', { class: 'frame-marker', title: 'The position' });
  const thumbs = el('div', { class: 'frame-thumbs' });
  strip.append(thumbs, marker);

  const add = el('button', {
    class: 'frame-add',
    text: '+',
    title: 'Add a frame: a copy of this one, after it',
    on: {
      click: () => {
        if (frames().length >= MAX_FRAMES) return;
        const next = frames().slice();
        next.splice(selected + 1, 0, current().slice());
        selected++;
        options.setFrames(next, 'Add frame');
      },
    },
  }) as HTMLButtonElement;
  const remove = el('button', {
    class: 'frame-add',
    text: '−',
    title: 'Remove this frame',
    on: {
      click: () => {
        if (frames().length <= 1) return;
        const next = frames().filter((_, i) => i !== selected);
        selected = Math.max(0, selected - 1);
        options.setFrames(next, 'Remove frame');
      },
    },
  }) as HTMLButtonElement;
  const shape = el('button', { class: 'frame-add shape', text: 'Shape ▾', title: 'Start this frame from a shape' }) as HTMLButtonElement;
  const shapeMenu = dropdown(
    shape,
    (): MenuEntry[] => [
      { heading: 'Start this frame from' },
      ...SHAPES.map(([name, frame]) => ({ label: name, run: () => options.setFrames(frames().map((f, i) => (i === selected ? frame.slice() : f)), `Frame shape: ${name}`) })),
      { label: 'Silence', title: 'A silent frame: blending towards it fades the sound', run: () => options.setFrames(frames().map((f, i) => (i === selected ? [] : f)), 'Clear frame') },
    ],
    options.onError,
  );

  function renderStrip() {
    thumbs.replaceChildren(
      ...frames().map((frame, i) => {
        const c = el('canvas', { class: `frame-thumb${i === selected ? ' on' : ''}`, title: `Frame ${i + 1}`, attrs: { width: '72', height: '44' } });
        drawCycle(c.getContext('2d')!, wavetableCycle([frame], 0, 72), 72, 44, i === selected ? '#57b6a9' : '#8b929b', 2);
        c.addEventListener('pointerdown', () => {
          selected = i;
          render();
        });
        return c;
      }),
    );
    add.disabled = frames().length >= MAX_FRAMES;
    remove.disabled = frames().length <= 1;
    placeMarker();
  }

  function placeMarker() {
    const n = frames().length;
    marker.hidden = n < 2;
    // From the first thumbnail's centre to the last's: 36 px wide, 4 px apart
    const first = 18;
    const last = 18 + (n - 1) * 40;
    marker.style.left = `${first + Math.min(1, Math.max(0, table.position)) * (last - first)}px`;
  }

  // ---- the harmonic bars ----------------------------------------------------------------

  const bars = new Canvas('harmonic-bars', (ctx, w, h) => {
    const frame = current();
    const bw = w / SHOWN;
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0d1210';
    ctx.fillRect(0, 0, w, h);
    const top = 4;
    const bottom = h - 12;
    ctx.strokeStyle = 'rgba(159, 216, 180, 0.08)';
    for (const v of [0.25, 0.5, 0.75]) {
      const y = bottom - v * (bottom - top);
      ctx.beginPath();
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(w, y + 0.5);
      ctx.stroke();
    }
    for (let i = 0; i < SHOWN; i++) {
      const v = frame[i] ?? 0;
      const x = i * bw;
      ctx.fillStyle = v > 0 ? '#57b6a9' : 'rgba(255, 255, 255, 0.05)';
      const bh = Math.max(1, v * (bottom - top));
      ctx.fillRect(x + 1, bottom - bh, bw - 2, bh);
      if (i === 0 || (i + 1) % 4 === 0) {
        ctx.fillStyle = '#5d646d';
        ctx.font = '9px ui-monospace, monospace';
        ctx.textAlign = 'center';
        ctx.fillText(String(i + 1), x + bw / 2, h - 2);
      }
    }
  });
  bars.element.title = 'Harmonics 1 to 32: drag to draw (Ctrl or right button to erase)';

  bars.element.addEventListener('contextmenu', e => e.preventDefault());
  bars.element.addEventListener('pointerdown', e => {
    e.preventDefault();
    const stroke = `stroke${++strokes}`;
    const erase = e.ctrlKey || e.button === 2;
    let levels = current().slice();
    let last: { i: number; v: number } | null = null;
    const paint = (m: PointerEvent) => {
      const { x, y } = bars.point(m);
      const bw = bars.width / SHOWN;
      const i = Math.max(0, Math.min(SHOWN - 1, Math.floor(x / bw)));
      const bottom = bars.height - 12;
      const v = erase ? 0 : round((bottom - y) / (bottom - 4));
      // Fill every bar between this point and the last, so fast strokes leave no gaps
      const from = last ?? { i, v };
      const steps = Math.abs(i - from.i);
      levels = levels.slice();
      for (let k = 0; k <= steps; k++) {
        const j = from.i + Math.sign(i - from.i) * k;
        while (levels.length <= j) levels.push(0);
        levels[j] = steps ? round(from.v + ((v - from.v) * k) / steps) : v;
      }
      last = { i, v };
      options.setFrame(Math.min(selected, frames().length - 1), tidyFrame(levels), stroke);
    };
    paint(e);
    drag(e, paint, () => options.seal());
  });

  // ---- the cycle ------------------------------------------------------------------------

  const cycle = new Canvas('table-cycle', (ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    ctx.fillStyle = '#0d1210';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = 'rgba(159, 216, 180, 0.12)';
    ctx.beginPath();
    ctx.moveTo(0, h / 2 + 0.5);
    ctx.lineTo(w, h / 2 + 0.5);
    ctx.stroke();
    drawCycle(ctx, wavetableCycle([current()], 0, 128), w, h, 'rgba(139, 146, 155, 0.6)', 1);
    drawCycle(ctx, wavetableCycle(frames(), table.position, 128), w, h, '#9fd8b4', 1.5);
  });
  cycle.element.title = 'One cycle: bright at the position, dim the frame you’re editing';

  const element = el(
    'div',
    { class: 'table-editor' },
    el('div', { class: 'frame-row' }, strip, add, remove, shapeMenu),
    el('div', { class: 'frame-row' }, bars.element, cycle.element),
  );

  function render() {
    renderStrip();
    bars.invalidate();
    cycle.invalidate();
  }

  return {
    element,
    /** Show the patch's table (after any change, undo included) */
    update(next: Wavetable) {
      const framesChanged = next.frames !== table.frames;
      table = next;
      selected = Math.min(selected, next.frames.length - 1);
      if (framesChanged) renderStrip();
      else placeMarker();
      bars.invalidate();
      cycle.invalidate();
    },
  };
}

function drawCycle(ctx: CanvasRenderingContext2D, data: Float32Array, w: number, h: number, colour: string, width: number) {
  const mid = h / 2;
  const amp = h / 2 - 3;
  ctx.strokeStyle = colour;
  ctx.lineWidth = width;
  ctx.beginPath();
  for (let i = 0; i <= data.length; i++) {
    const x = (i / data.length) * w;
    const y = mid - data[i % data.length] * amp;
    if (i) ctx.lineTo(x, y);
    else ctx.moveTo(x, y);
  }
  ctx.stroke();
  ctx.lineWidth = 1;
}
