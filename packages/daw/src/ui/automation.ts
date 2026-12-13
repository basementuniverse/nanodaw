import { songEnd, valueAt, type AutoPoint, type Song } from '@basementuniverse/song-runtime';
import type { Engine } from '../audio/engine';
import { setLane } from '../state/fx-edits';
import type { Store } from '../state/store';
import { tidy } from '../view/format';
import { gridLines } from '../view/grid';
import { songParams, type ParamInfo } from '../view/params';
import { snap } from '../view/snap';
import { TimeView } from '../view/time-view';
import { Canvas, drag, el } from './dom';
import { contextMenu, dropdown, type MenuEntry } from './menu';
import { createRuler } from './ruler';
import { theme } from './theme';

// Automation lanes: one row per automated value, its curve drawn on the
// song's timeline. Click to add a point and drag it; drag a point to move
// it (snapped to the grid; Alt for free); Shift+drag to draw a run of
// points; double-click or Delete removes one; right-click a point for its
// curve. A lane holds its first value before its first point.

const LANE_H = 76;
const PAD = 8;
const HIT = 7;

type Curve = NonNullable<AutoPoint[2]>;

interface Lane {
  path: string;
  info: ParamInfo | null;
  points: AutoPoint[];
}

export function createAutomation(store: Store, engine: Engine, onError: (e: unknown) => void) {
  const view = new TimeView();
  let needsFit = true;
  /** The point being edited, by lane and index */
  let selected: { path: string; index: number } | null = null;
  let lanes: Lane[] = [];

  const redraw = () => {
    ruler.invalidate();
    canvas.invalidate();
  };
  const ruler = createRuler(store, engine, view, redraw);

  function currentLanes(song: Song): Lane[] {
    const automation = song.automation ?? {};
    const params = songParams(song);
    const known = params.filter(p => automation[p.path]?.length).map(p => ({ path: p.path, info: p, points: automation[p.path] }));
    const orphans = Object.keys(automation)
      .filter(path => automation[path].length && !params.some(p => p.path === path))
      .map(path => ({ path, info: null, points: automation[path] }));
    return [...known, ...orphans];
  }

  // ---- drawing --------------------------------------------------------------------------------

  const yOf = (info: ParamInfo, row: number, value: number) => {
    const pos = Math.max(0, Math.min(1, info.scale.toPos(value)));
    return row * LANE_H + PAD + (1 - pos) * (LANE_H - PAD * 2);
  };
  const valueOf = (info: ParamInfo, row: number, y: number) => {
    const pos = Math.max(0, Math.min(1, 1 - (y - row * LANE_H - PAD) / (LANE_H - PAD * 2)));
    const v = info.scale.toValue(pos);
    return info.step ? Math.round(v / info.step) * info.step : tidy(v);
  };

  const canvas = new Canvas('automation-canvas', (ctx, width, height) => {
    view.width = width;
    if (needsFit) {
      needsFit = false;
      view.fit(0, Math.max(songEnd(store.song), store.song.ppq * 16));
      ruler.invalidate();
    }
    const { song, view: v } = store;
    ctx.fillStyle = theme.panel;
    ctx.fillRect(0, 0, width, height);
    for (const line of gridLines(song.ppq, song.meter, view.start, view.end, view.pxPerTick, 10)) {
      ctx.fillStyle = line.level === 0 ? theme.grid0 : theme.grid1;
      if (line.level === 2) continue;
      ctx.fillRect(Math.round(view.x(line.tick)), 0, 1, height);
    }
    lanes.forEach((lane, row) => {
      const top = row * LANE_H;
      if (lane.path === v.lane) {
        ctx.fillStyle = theme.selectedRow;
        ctx.fillRect(0, top, width, LANE_H);
      }
      ctx.fillStyle = theme.line;
      ctx.fillRect(0, top + LANE_H - 1, width, 1);
      const info = lane.info;
      if (!info) return;
      // The default value, faintly, as a reference
      ctx.fillStyle = 'rgba(255,255,255,0.05)';
      ctx.fillRect(0, Math.round(yOf(info, row, info.default)), width, 1);
      // The curve, sampled so log scales and exponential ramps draw true
      ctx.beginPath();
      for (let x = 0; x <= width; x += 2) {
        const y = yOf(info, row, valueAt(lane.points, view.tick(x)));
        if (x === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.strokeStyle = theme.teal;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.lineTo(width, top + LANE_H - PAD);
      ctx.lineTo(0, top + LANE_H - PAD);
      ctx.closePath();
      ctx.fillStyle = 'rgba(87,182,169,0.08)';
      ctx.fill();
      lane.points.forEach(([tick, value, curve], i) => {
        const x = view.x(tick);
        if (x < -HIT || x > width + HIT) return;
        const y = yOf(info, row, value);
        const on = selected?.path === lane.path && selected.index === i;
        ctx.beginPath();
        if (curve === 'step') ctx.rect(x - 3.5, y - 3.5, 7, 7);
        else ctx.arc(x, y, 3.5, 0, Math.PI * 2);
        ctx.fillStyle = on ? theme.accent : theme.panel;
        ctx.fill();
        ctx.strokeStyle = on ? theme.accent : theme.teal;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        if (curve === 'exp') {
          ctx.fillStyle = theme.text3;
          ctx.font = theme.monoSmall;
          ctx.fillText('exp', x + 6, y - 6);
        }
      });
    });
    if (v.loop && v.looping) {
      const [a, b] = v.loop.map(t => view.x(t));
      ctx.fillStyle = theme.loopShade;
      ctx.fillRect(a, 0, b - a, height);
    }
    const end = view.x(songEnd(song));
    if (end < width) {
      ctx.fillStyle = theme.shade;
      ctx.fillRect(end, 0, width - end, height);
    }
    ctx.fillStyle = theme.cursor;
    ctx.globalAlpha = 0.5;
    ctx.fillRect(Math.round(view.x(v.cursor)), 0, 1, height);
    ctx.globalAlpha = 1;
    if (engine.playing) {
      ctx.fillStyle = theme.playhead;
      ctx.fillRect(Math.round(view.x(engine.position)), 0, 1, height);
    }
  });

  // ---- editing --------------------------------------------------------------------------------

  const snapTick = (tick: number, free: boolean) => {
    const { song, view: v } = store;
    return Math.max(0, Math.round(free ? tick : snap(tick, v.grid, song.ppq, song.meter, view.pxPerTick)));
  };

  function write(path: string, label: string, points: AutoPoint[], gesture = false) {
    store.edit(label, s => setLane(s, path, points), gesture ? { merge: `lane:${path}`, gesture: true } : {});
  }

  function hitPoint(lane: Lane, row: number, x: number, y: number): number {
    if (!lane.info) return -1;
    let best = -1;
    let bestD = HIT;
    lane.points.forEach(([tick, value], i) => {
      const d = Math.hypot(view.x(tick) - x, yOf(lane.info!, row, value) - y);
      if (d <= bestD) {
        best = i;
        bestD = d;
      }
    });
    return best;
  }

  /** Move point `index` of a lane with the pointer, between its neighbours */
  function movePoint(e: PointerEvent, lane: Lane, row: number, index: number, added: boolean) {
    const info = lane.info!;
    const label = added ? `Add ${info.label} point` : `Move ${info.label} point`;
    drag(
      e,
      m => {
        const { x, y } = canvas.point(m);
        const points = (store.song.automation?.[lane.path] ?? []).slice();
        const point = points[index];
        if (!point) return;
        const lo = index > 0 ? points[index - 1][0] : 0;
        const hi = index < points.length - 1 ? points[index + 1][0] : Infinity;
        const tick = Math.max(lo, Math.min(hi, snapTick(view.tick(x), m.altKey)));
        const value = valueOf(info, row, y);
        points[index] = point[2] ? [tick, value, point[2]] : [tick, value];
        write(lane.path, label, points, true);
      },
      () => store.seal(),
    );
  }

  /** Shift+drag: draw points along the grid, replacing what's under the stroke */
  function drawPoints(e: PointerEvent, lane: Lane, row: number) {
    const info = lane.info!;
    let last: number | null = null;
    const put = (m: PointerEvent) => {
      const { x, y } = canvas.point(m);
      const tick = snapTick(view.tick(x), m.altKey);
      const value = valueOf(info, row, y);
      const from = Math.min(last ?? tick, tick);
      const to = Math.max(last ?? tick, tick);
      const points = (store.song.automation?.[lane.path] ?? []).filter(([t]) => t < from || t > to);
      points.push([tick, value]);
      last = tick;
      write(lane.path, `Draw ${info.label}`, points, true);
    };
    put(e);
    drag(e, put, () => store.seal());
  }

  canvas.element.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    const { x, y } = canvas.point(e);
    const row = Math.floor(y / LANE_H);
    const lane = lanes[row];
    if (!lane) return;
    store.setView({ lane: lane.path });
    if (!lane.info) return;
    const hit = hitPoint(lane, row, x, y);
    if (hit >= 0) {
      selected = { path: lane.path, index: hit };
      redraw();
      movePoint(e, lane, row, hit, false);
      return;
    }
    if (e.shiftKey) {
      selected = null;
      drawPoints(e, lane, row);
      return;
    }
    // A new point, dragged from where it lands
    const tick = snapTick(view.tick(x), e.altKey);
    const points = lane.points.slice();
    let index = points.findIndex(([t]) => t > tick);
    if (index < 0) index = points.length;
    points.splice(index, 0, [tick, valueOf(lane.info, row, y)]);
    write(lane.path, `Add ${lane.info.label} point`, points, true);
    selected = { path: lane.path, index };
    movePoint(e, { ...lane, points }, row, index, true);
  });

  // Double-click a point to delete it (pointer events don't count clicks)
  canvas.element.addEventListener('dblclick', e => {
    const { x, y } = canvas.point(e);
    const row = Math.floor(y / LANE_H);
    const lane = lanes[row];
    const hit = lane ? hitPoint(lane, row, x, y) : -1;
    if (hit >= 0) deletePoint(lane.path, hit);
  });

  function deletePoint(path: string, index: number) {
    const points = (store.song.automation?.[path] ?? []).slice();
    if (!points[index]) return;
    // The last point can't go: removing the lane is a separate, explicit choice
    if (points.length === 1) return;
    points.splice(index, 1);
    write(path, 'Delete automation point', points);
    selected = null;
  }

  function setCurve(path: string, index: number, curve: Curve | undefined) {
    const points = (store.song.automation?.[path] ?? []).slice();
    const p = points[index];
    if (!p) return;
    points[index] = curve && curve !== 'lin' ? [p[0], p[1], curve] : [p[0], p[1]];
    write(path, 'Change automation curve', points);
  }

  canvas.element.addEventListener('contextmenu', e => {
    e.preventDefault();
    const { x, y } = canvas.point(e);
    const row = Math.floor(y / LANE_H);
    const lane = lanes[row];
    if (!lane) return;
    const hit = hitPoint(lane, row, x, y);
    const entries: MenuEntry[] = [];
    if (hit >= 0) {
      const curve = lane.points[hit][2] ?? 'lin';
      selected = { path: lane.path, index: hit };
      redraw();
      entries.push(
        { heading: 'Into this point' },
        { label: `${curve === 'lin' ? '● ' : ''}Straight`, run: () => setCurve(lane.path, hit, 'lin') },
        { label: `${curve === 'exp' ? '● ' : ''}Exponential (even in pitch and loudness)`, run: () => setCurve(lane.path, hit, 'exp') },
        { label: `${curve === 'step' ? '● ' : ''}Step (jump here)`, run: () => setCurve(lane.path, hit, 'step') },
        { label: 'Delete point', disabled: lane.points.length === 1, run: () => deletePoint(lane.path, hit) },
      );
    }
    entries.push({ heading: lane.info ? `${lane.info.group} · ${lane.info.label}` : lane.path }, { label: 'Remove lane', run: () => removeLane(lane.path) });
    contextMenu(e.clientX, e.clientY, entries, onError);
  });

  canvas.element.addEventListener(
    'wheel',
    e => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        view.zoom(Math.exp(-e.deltaY * 0.002), canvas.point(e).x);
      } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
        view.scroll(e.shiftKey ? e.deltaY : e.deltaX);
      } else return;
      redraw();
    },
    { passive: false },
  );
  canvas.element.title = 'Click to add a point · drag to move (Alt: off the grid) · Shift+drag draws · double-click deletes · right-click for curves · Ctrl+wheel zooms';

  function removeLane(path: string) {
    const info = lanes.find(l => l.path === path)?.info;
    store.edit(`Remove ${info?.label ?? path} automation`, s => setLane(s, path, []));
  }

  // ---- lane headers --------------------------------------------------------------------------

  const headers = el('div', { class: 'auto-headers' });
  const readouts = new Map<string, HTMLElement>();
  let headerKey = '';

  function renderHeaders() {
    const key = JSON.stringify([lanes.map(l => [l.path, l.info?.group, l.info?.label]), store.view.lane]);
    if (key === headerKey) return;
    headerKey = key;
    readouts.clear();
    headers.replaceChildren(
      ...lanes.map(lane => {
        const readout = el('span', { class: 'auto-value' });
        readouts.set(lane.path, readout);
        return el(
          'div',
          { class: `auto-header${lane.path === store.view.lane ? ' on' : ''}`, on: { pointerdown: () => store.setView({ lane: lane.path }) } },
          el('div', { class: 'auto-group', text: lane.info?.group ?? 'Missing' }),
          el('div', { class: 'auto-name', text: lane.info?.label ?? lane.path, title: lane.path }),
          readout,
          el('button', { class: 'remove', text: '×', title: 'Remove this lane', on: { click: () => removeLane(lane.path) } }),
        );
      }),
    );
    updateReadouts();
  }

  function updateReadouts() {
    const tick = engine.playing ? engine.position : store.view.cursor;
    for (const lane of lanes) {
      const r = readouts.get(lane.path);
      if (r && lane.info) r.textContent = lane.info.format(valueAt(lane.points, tick));
    }
  }

  // ---- adding lanes ---------------------------------------------------------------------------

  const addButton = el('button', { class: 'menu-button small', text: '+ Lane', title: 'Automate a value' });
  const addMenu = dropdown(
    addButton,
    () => {
      const song = store.song;
      const entries: MenuEntry[] = [];
      let group = '';
      for (const p of songParams(song)) {
        if (song.automation?.[p.path]?.length) continue;
        if (p.group !== group) {
          group = p.group;
          entries.push({ heading: group });
        }
        entries.push({
          label: p.label,
          run: () => {
            const value = p.read(store.song);
            store.edit(`Automate ${p.label}`, s => setLane(s, p.path, [[0, Number.isFinite(value) ? value : p.default]]));
            store.setView({ lane: p.path });
          },
        });
      }
      return entries.length ? entries : [{ note: 'Everything is automated already' }];
    },
    onError,
  );

  const empty = el(
    'div',
    { class: 'auto-empty' },
    el('p', { text: 'No automation yet.' }),
    el('p', { text: 'Right-click any knob or fader and choose Automate, or add a lane with + Lane. A lane holds its first value until its first point, then follows its points.' }),
  );
  const body = el('div', { class: 'auto-body' }, headers, el('div', { class: 'auto-lanes' }, canvas.element));
  const element = el(
    'div',
    { class: 'automation' },
    el('div', { class: 'auto-corner' }, addMenu),
    ruler.element,
    body,
    empty,
  );

  function render() {
    lanes = currentLanes(store.song);
    if (selected && !lanes.some(l => l.path === selected!.path && l.points[selected!.index])) selected = null;
    empty.hidden = lanes.length > 0;
    body.hidden = lanes.length === 0;
    (canvas.element.parentElement as HTMLElement).style.height = `${lanes.length * LANE_H}px`;
    renderHeaders();
    redraw();
  }

  /** Bring a newly focused lane into view */
  let focused: string | null = null;
  function reveal() {
    if (store.view.lane === focused) return;
    focused = store.view.lane;
    const row = lanes.findIndex(l => l.path === focused);
    if (row < 0) return;
    const top = row * LANE_H;
    if (top < body.scrollTop || top + LANE_H > body.scrollTop + body.clientHeight) body.scrollTop = Math.max(0, top - LANE_H);
  }

  store.subscribe(changes => {
    if (changes.has('file')) needsFit = true;
    if (element.closest('[hidden]')) return;
    render();
    reveal();
  });
  engine.onChange(redraw);

  return {
    element,
    show() {
      focused = null;
      headerKey = '';
      render();
      requestAnimationFrame(reveal);
    },
    frame() {
      if (element.closest('[hidden]')) return;
      updateReadouts();
      if (!engine.playing) return;
      if (store.view.follow) view.follow(engine.position);
      redraw();
    },
    /** Delete removes the selected point */
    keyDown(e: KeyboardEvent): boolean {
      if (store.view.dock !== 'automation' || !selected) return false;
      if (e.key === 'Delete' || e.key === 'Backspace') {
        deletePoint(selected.path, selected.index);
        return true;
      }
      if (e.key === 'Escape') {
        selected = null;
        redraw();
        return true;
      }
      return false;
    },
  };
}
