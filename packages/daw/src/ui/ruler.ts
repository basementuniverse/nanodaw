import { songEnd } from '@basementuniverse/song-runtime';
import type { Engine } from '../audio/engine';
import { addMarker, deleteMarker, moveMarker, renameMarker } from '../state/marker-edits';
import type { Store } from '../state/store';
import { formatPosition } from '../view/grid';
import { gridLines, snapTick } from '../view/grid';
import type { TimeView } from '../view/time-view';
import { showError } from './dialogs';
import { Canvas, drag } from './dom';
import { inlineInput } from './inline-input';
import { contextMenu } from './menu';
import { theme } from './theme';

/**
 * A bar ruler over a timeline: bar numbers, markers, the song's loop and
 * end, the transport loop, the cursor and the playhead. Click to move the
 * playhead; drag to set the loop range; wheel to zoom. Markers: drag one to
 * move it, double-click to rename it, right-click to add or delete them.
 */
export function createRuler(store: Store, engine: Engine, view: TimeView, changed: () => void): Canvas {
  /** Where each marker was drawn, for clicks: its index in the song's markers, and its span */
  let markerHits: { index: number; x0: number; x1: number }[] = [];
  const canvas = new Canvas('ruler', (ctx, width, height) => {
    view.width = width;
    const { song, view: v } = store;
    ctx.fillStyle = theme.panel2;
    ctx.fillRect(0, 0, width, height);

    // Transport loop
    if (v.loop) {
      const [a, b] = v.loop.map(t => view.x(t));
      ctx.fillStyle = v.looping ? theme.loop : theme.loopOff;
      ctx.fillRect(a, height - 9, b - a, 9);
    }
    // The song's own loop (what the game loops), as a thin line
    if (song.loop) {
      const [a, b] = song.loop.map(t => view.x(t));
      ctx.fillStyle = theme.songLoop;
      ctx.fillRect(a, 1, b - a, 2);
    }

    ctx.font = theme.monoSmall;
    ctx.textBaseline = 'top';
    for (const line of gridLines(song.ppq, song.meter, view.start, view.end, view.pxPerTick)) {
      const x = Math.round(view.x(line.tick)) + 0.5;
      ctx.strokeStyle = line.level === 0 ? theme.rulerBar : theme.rulerBeat;
      ctx.beginPath();
      ctx.moveTo(x, line.level === 0 ? 4 : line.level === 1 ? height - 8 : height - 4);
      ctx.lineTo(x, height);
      ctx.stroke();
      if (line.bar !== undefined) {
        ctx.fillStyle = theme.text2;
        ctx.fillText(String(line.bar), x + 3, 4);
      }
    }

    // Markers
    markerHits = [];
    for (const [index, m] of (song.markers ?? []).entries()) {
      const x = view.x(m.tick);
      if (x < -100 || x > width) continue;
      markerHits.push({ index, x0: x - 3, x1: x + 10 + ctx.measureText(m.name).width });
      ctx.fillStyle = theme.marker;
      ctx.beginPath();
      ctx.moveTo(x, 14);
      ctx.lineTo(x + 6, 14);
      ctx.lineTo(x, 20);
      ctx.fill();
      ctx.fillText(m.name, x + 8, 13);
    }

    // The end of the song
    const end = view.x(songEnd(song));
    if (end < width) {
      ctx.fillStyle = theme.shade;
      ctx.fillRect(end, 0, width - end, height);
    }

    // Cursor (where play starts) and playhead
    const cx = Math.round(view.x(v.cursor)) + 0.5;
    ctx.fillStyle = theme.cursor;
    ctx.beginPath();
    ctx.moveTo(cx - 5, height - 9);
    ctx.lineTo(cx + 5, height - 9);
    ctx.lineTo(cx, height - 2);
    ctx.fill();
    if (engine.playing) {
      const px = Math.round(view.x(engine.position)) + 0.5;
      ctx.strokeStyle = theme.playhead;
      ctx.beginPath();
      ctx.moveTo(px, 0);
      ctx.lineTo(px, height);
      ctx.stroke();
    }
    ctx.strokeStyle = theme.line;
    ctx.beginPath();
    ctx.moveTo(0, height - 0.5);
    ctx.lineTo(width, height - 0.5);
    ctx.stroke();
  });

  const el = canvas.element;
  /** The marker under a point, if any (they sit in the ruler's middle band) */
  const markerAt = (x: number, y: number) => (y >= 8 && y <= 24 ? ([...markerHits].reverse().find(h => x >= h.x0 && x <= h.x1)?.index ?? null) : null);
  const rename = (index: number) => {
    const marker = store.song.markers?.[index];
    if (!marker) return;
    const rect = el.getBoundingClientRect();
    inlineInput({
      x: rect.left + view.x(marker.tick) + 6,
      y: rect.top + 6,
      value: marker.name,
      onCommit: name => store.edit('Rename marker', s => renameMarker(s, index, name)),
    });
  };
  const add = (tick: number) => {
    let index = -1;
    store.edit('Add marker', s => {
      const added = addMarker(s, tick);
      index = added.index;
      return added.song;
    });
    // Name it straight away, once it's drawn
    requestAnimationFrame(() => rename(index));
  };

  el.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    const { song } = store;
    const snap = (x: number) => (e.altKey ? Math.round(view.tick(x)) : snapTick(view.tick(x), song.ppq, song.meter, view.pxPerTick));
    const startX = canvas.point(e).x;
    const hit = markerAt(startX, canvas.point(e).y);
    if (hit !== null) {
      // Drag a marker to move it; a click plays from it
      let index = hit;
      let moving = false;
      const tick = song.markers![hit].tick;
      drag(
        e,
        m => {
          const x = canvas.point(m).x;
          if (!moving && Math.abs(x - startX) < 4) return;
          moving = true;
          const to = snap(view.x(tick) + x - startX);
          if (to === store.song.markers?.[index]?.tick) return;
          store.edit(
            'Move marker',
            s => {
              const moved = moveMarker(s, index, to);
              index = moved.index;
              return moved.song;
            },
            { merge: 'marker-move', gesture: true },
          );
        },
        () => {
          if (moving) store.seal();
          else engine.seek(tick);
        },
      );
      return;
    }
    const from = snap(startX);
    let moved = false;
    drag(
      e,
      m => {
        const x = canvas.point(m).x;
        if (!moved && Math.abs(x - startX) < 4) return;
        moved = true;
        const to = snap(x);
        if (to !== from) store.setView({ loop: [Math.min(from, to), Math.max(from, to)], looping: true });
      },
      () => {
        if (!moved) engine.seek(from);
      },
    );
  });
  el.addEventListener('dblclick', e => {
    const p = canvas.point(e);
    const hit = markerAt(p.x, p.y);
    if (hit !== null) rename(hit);
  });
  el.addEventListener('contextmenu', e => {
    e.preventDefault();
    const { song } = store;
    const p = canvas.point(e);
    const hit = markerAt(p.x, p.y);
    const tick = snapTick(view.tick(p.x), song.ppq, song.meter, view.pxPerTick);
    const marker = hit !== null ? song.markers![hit] : null;
    contextMenu(
      e.clientX,
      e.clientY,
      marker
        ? [
            { heading: `Marker ‘${marker.name}’` },
            { label: 'Play from here', run: () => engine.seek(marker.tick) },
            { label: 'Rename…', run: () => rename(hit!) },
            { label: 'Delete', run: () => store.edit('Delete marker', s => deleteMarker(s, hit!)) },
          ]
        : [
            { heading: 'Markers (a game can jump to them by name)' },
            { label: `Add a marker at ${formatPosition(tick, song.ppq, song.meter)}`, run: () => add(tick) },
          ],
      err => showError('Couldn’t do that', err),
    );
  });
  el.addEventListener(
    'wheel',
    e => {
      e.preventDefault();
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY)) view.scroll(e.deltaX);
      else view.zoom(Math.exp(-e.deltaY * 0.002), canvas.point(e).x);
      changed();
    },
    { passive: false },
  );
  el.title = 'Click to move the playhead; drag to set the loop; wheel to zoom (Alt: no snap). Right-click to add a marker; drag a marker to move it, double-click to rename it';
  return canvas;
}
