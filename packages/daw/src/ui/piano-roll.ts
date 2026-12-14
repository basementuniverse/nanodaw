import { arpeggiate, beatsToNoteValue, songEnd, type Arp, type Note, type Tick, type Track } from '@basementuniverse/song-runtime';
import type { Engine } from '../audio/engine';
import {
  addNotes,
  adjustVelocities,
  copyClip,
  copyNotes,
  deleteNotes,
  legatoNotes,
  moveNotes,
  pasteClip,
  quantizeNotes,
  resizeNotes,
  setVelocities,
  targets,
  type Clip,
  type Selection,
} from '../state/note-edits';
import type { Store } from '../state/store';
import { formatPosition, gridLines, isBlackKey, keyName } from '../view/grid';
import { noteIndex, visibleRange } from '../view/notes';
import { GRIDS, gridStep, snap, type Grid } from '../view/snap';
import { TimeView, trackColour } from '../view/time-view';
import { Canvas, drag, el } from './dom';
import { dropdown, type MenuEntry } from './menu';
import { createRuler } from './ruler';
import { theme } from './theme';
import { createTimeScrollbar } from './time-scrollbar';

const MIN_KEY_HEIGHT = 5;
const MAX_KEY_HEIGHT = 28;
/** A drag starts once the pointer has moved this far, in pixels */
const DRAG_THRESHOLD = 3;

type Part = 'body' | 'start' | 'end';

/** Copied notes, shared by every track's piano roll */
let clipboard: Clip | null = null;
let gestures = 0;

/**
 * The piano roll for the selected track.
 *
 * - Click a note to select it (Shift adds or removes), drag to move it
 *   (Ctrl copies, Alt ignores the grid), drag its ends to resize.
 * - Drag in empty space to select a box of notes (Ctrl adds to the
 *   selection); click there to move the playhead. Double-click adds a note,
 *   or deletes one.
 * - Shift+drag (or middle drag) pans, both ways.
 * - In Draw mode, drag in empty space to draw a note and click a note to
 *   delete it.
 * - Draw on the velocity lane to set velocities: the selected notes, or all.
 */
export function createPianoRoll(store: Store, engine: Engine, onError: (e: unknown) => void) {
  const view = new TimeView();
  view.maxPxPerTick = 4;
  /** The key at the top edge (fractional while scrolling) */
  let topKey = 84;
  let keyHeight = 12;
  let hover: { note: Note; x: number; y: number } | null = null;
  let pressedKey: number | null = null;
  let needsFit = true;
  let lastSelected: string | null = null;
  /** A box being dragged out to select notes, in canvas pixels */
  let marquee: { x0: number; y0: number; x1: number; y1: number } | null = null;
  /** The velocity being drawn, for its label */
  let painting: { x: number; y: number; value: number } | null = null;
  /** New notes get the length and velocity of the last note touched */
  let lastLength: Tick | null = null;
  let lastVelocity = 96;

  const redraw = () => {
    ruler.invalidate();
    notes.invalidate();
    keys.invalidate();
    velocity.invalidate();
  };
  const ruler = createRuler(store, engine, view, redraw);
  const selectedTrack = (): Track | null => store.song.tracks.find(t => t.id === store.view.selected) ?? null;
  const selectedIndex = () => store.song.tracks.findIndex(t => t.id === store.view.selected);
  const y = (key: number) => (topKey - key) * keyHeight;
  const keyAt = (py: number) => Math.ceil(topKey - py / keyHeight);

  // ---- the grid ------------------------------------------------------------------------
  const grid = () => store.view.grid;
  const snapTick = (tick: Tick, how: 'round' | 'floor' | 'ceil' = 'round', g: Grid = grid()) =>
    snap(tick, g, store.song.ppq, store.song.meter, view.pxPerTick, how);
  /** One grid step at a tick; a sixteenth when the grid is off */
  const stepAt = (tick: Tick) => gridStep(grid(), store.song.ppq, store.song.meter, tick, view.pxPerTick) || store.song.ppq / 4;
  const newLength = (at: Tick) => lastLength ?? stepAt(at);

  /** The selected notes that belong to the selected track */
  function selection(track: Track | null = selectedTrack()): Selection {
    const chosen = store.view.notes;
    if (!track || !chosen.size) return new Set();
    return new Set(track.notes.filter(n => chosen.has(n)));
  }

  function clampScroll(height: number) {
    const visible = height / keyHeight;
    topKey = Math.max(visible - 1, Math.min(127, topKey));
  }

  /** Centre the selected track's notes vertically */
  function centreKeys(height: number) {
    const track = selectedTrack();
    if (!track) return;
    const index = noteIndex(track.notes);
    const middle = (index.lowKey + index.highKey) / 2 + (track.transpose ?? 0);
    const span = index.highKey - index.lowKey + 6;
    keyHeight = Math.max(9, Math.min(16, height / span));
    topKey = middle + height / keyHeight / 2;
    clampScroll(height);
  }

  /** Hear a key on the selected track for a moment */
  function audition(key: number, vel: number, ms = 250) {
    const track = selectedTrack();
    if (!track || engine.playing) return;
    engine.noteOn(track.id, key, vel);
    setTimeout(() => engine.noteOff(track.id, key), ms);
  }

  // ---- the note grid ------------------------------------------------------------------
  const notes = new Canvas('roll-notes', (ctx, width, height) => {
    view.width = width;
    const { song, view: v } = store;
    if (needsFit) {
      const [, beats, unit] = song.meter[0] ?? [0, 4, 4];
      const bar = (beats * song.ppq * 4) / unit;
      const start = Math.floor(v.cursor / bar) * bar;
      view.fit(start, start + bar * 8, 0);
      needsFit = false;
      ruler.invalidate();
    }
    if (lastSelected !== v.selected) {
      lastSelected = v.selected;
      centreKeys(height);
      keys.invalidate();
    }
    clampScroll(height);

    ctx.fillStyle = theme.panel;
    ctx.fillRect(0, 0, width, height);
    const low = Math.floor(topKey - height / keyHeight);
    for (let key = Math.ceil(topKey); key >= low; key--) {
      const ky = y(key);
      if (isBlackKey(key)) {
        ctx.fillStyle = theme.blackKeyRow;
        ctx.fillRect(0, ky, width, keyHeight);
      }
      if (key % 12 === 0) {
        ctx.fillStyle = theme.grid1;
        ctx.fillRect(0, Math.round(ky + keyHeight) - 1, width, 1);
      }
    }
    for (const line of gridLines(song.ppq, song.meter, view.start, view.end, view.pxPerTick, 12)) {
      ctx.fillStyle = line.level === 0 ? theme.grid0 : line.level === 1 ? theme.grid1 : theme.grid2;
      ctx.fillRect(Math.round(view.x(line.tick)), 0, 1, height);
    }
    if (v.loop && v.looping) {
      const [a, b] = v.loop.map(t => view.x(t));
      ctx.fillStyle = theme.loopShade;
      ctx.fillRect(a, 0, b - a, height);
    }

    // Other tracks, faintly
    if (v.ghosts) {
      song.tracks.forEach((track, i) => {
        if (track.id === v.selected) return;
        const index = noteIndex(track.notes);
        const [first, last] = visibleRange(index, view.start, view.end);
        const transpose = track.transpose ?? 0;
        ctx.fillStyle = trackColour(i);
        ctx.globalAlpha = 0.13;
        for (let n = first; n < last; n++) {
          const [tick, length, key] = index.notes[n];
          ctx.fillRect(view.x(tick), y(key + transpose) + 1, Math.max(1, length * view.pxPerTick - 1), keyHeight - 2);
        }
        ctx.globalAlpha = 1;
      });
    }

    // The selected track's notes, at the pitch they sound: brighter for louder
    const track = selectedTrack();
    if (track) {
      const transpose = track.transpose ?? 0;
      const colour = trackColour(selectedIndex());
      // With the arpeggiator on, the notes are keys held: dimmer, under what it plays
      const arp = track.arp && !track.arp.bypass ? track.arp : null;
      const dim = arp ? 0.3 : 1;
      const index = noteIndex(track.notes);
      const [first, last] = visibleRange(index, view.start, view.end);
      const chosen = v.notes;
      const anyChosen = chosen.size > 0;
      for (let n = first; n < last; n++) {
        const note = index.notes[n];
        const [tick, length, key, vel] = note;
        const nx = view.x(tick);
        const ny = y(key + transpose);
        const w = Math.max(2, length * view.pxPerTick - 1);
        if (ny + keyHeight < 0 || ny > height) continue;
        const isChosen = chosen.has(note);
        ctx.globalAlpha = dim * (isChosen ? 1 : (anyChosen ? 0.25 : 0.35) + ((anyChosen ? 0.45 : 0.65) * vel) / 127);
        ctx.fillStyle = colour;
        ctx.fillRect(nx, ny + 1, w, keyHeight - 2);
        ctx.globalAlpha = 1;
        if (isChosen) {
          ctx.strokeStyle = theme.playhead;
          ctx.lineWidth = 1.5;
          ctx.strokeRect(nx + 0.75, ny + 1.75, w - 1.5, keyHeight - 3.5);
          ctx.lineWidth = 1;
        } else {
          ctx.strokeStyle = hover?.note === note ? theme.playhead : 'rgba(0,0,0,0.45)';
          ctx.strokeRect(nx + 0.5, ny + 1.5, w - 1, keyHeight - 3);
        }
        if (keyHeight >= 12 && w > 26) {
          ctx.fillStyle = 'rgba(0,0,0,0.7)';
          ctx.font = theme.monoSmall;
          ctx.textBaseline = 'middle';
          ctx.fillText(keyName(key + transpose), nx + 3, ny + keyHeight / 2);
        }
      }
      if (arp) {
        // What the arpeggiator plays, as thin bars
        const played = noteIndex(arpNotes(track.notes, arp, song.ppq));
        const [from, to] = visibleRange(played, view.start, view.end);
        const inset = keyHeight >= 8 ? 2 : 1;
        const bar = keyHeight - 2 * inset;
        for (let n = from; n < to; n++) {
          const [tick, length, key, vel] = played.notes[n];
          const ny = y(key + transpose) + inset;
          if (ny + bar < 0 || ny > height) continue;
          const nx = Math.round(view.x(tick));
          const w = Math.max(2, Math.round(length * view.pxPerTick) - 1);
          ctx.globalAlpha = 0.6 + (0.4 * vel) / 127;
          ctx.fillStyle = colour;
          ctx.fillRect(nx, ny, w, bar);
          ctx.globalAlpha = 1;
          ctx.fillStyle = 'rgba(255,255,255,0.55)';
          ctx.fillRect(nx, ny, 1, bar);
        }
      }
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

    if (marquee) {
      const x = Math.min(marquee.x0, marquee.x1);
      const my = Math.min(marquee.y0, marquee.y1);
      const w = Math.abs(marquee.x1 - marquee.x0);
      const h = Math.abs(marquee.y1 - marquee.y0);
      ctx.fillStyle = 'rgba(232,163,61,0.08)';
      ctx.fillRect(x, my, w, h);
      ctx.strokeStyle = 'rgba(232,163,61,0.7)';
      ctx.strokeRect(Math.round(x) + 0.5, Math.round(my) + 0.5, Math.round(w), Math.round(h));
    }

    // Details of the note under the pointer
    if (hover) {
      const [tick, length, key, vel] = hover.note;
      const transpose = track?.transpose ?? 0;
      const text = `${keyName(key + transpose)}  ${formatPosition(tick, song.ppq, song.meter)}  ${beatsToNoteValue(length / song.ppq)}  vel ${vel}`;
      ctx.font = theme.mono;
      const w = ctx.measureText(text).width + 12;
      const tx = Math.min(hover.x + 12, width - w - 4);
      const ty = hover.y > 30 ? hover.y - 26 : hover.y + 14;
      ctx.fillStyle = 'rgba(16,18,21,0.94)';
      ctx.fillRect(tx, ty, w, 20);
      ctx.fillStyle = theme.text;
      ctx.textBaseline = 'middle';
      ctx.fillText(text, tx + 6, ty + 10);
    }
    scrollbar.update();
  });
  /** Room past the song's end to write into */
  const scrollbar = createTimeScrollbar(view, () => songEnd(store.song) + store.song.ppq * 4 * 8, redraw);

  /** The note under a point, and which part of it: its ends resize it */
  function hit(p: { x: number; y: number }): { note: Note; part: Part } | null {
    const track = selectedTrack();
    if (!track) return null;
    const key = keyAt(p.y) - (track.transpose ?? 0);
    const index = noteIndex(track.notes);
    // Reach a few pixels past a note's end, so short notes can be grabbed there
    const slack = 4 / view.pxPerTick;
    const tick = view.tick(p.x);
    const [first, last] = visibleRange(index, tick - slack, tick + 1);
    let found: Note | null = null;
    for (let i = last - 1; i >= first; i--) {
      const n = index.notes[i];
      if (n[2] !== key || n[0] > tick) continue;
      if (n[0] + n[1] > tick) {
        found = n;
        break;
      }
      if (!found && n[0] + n[1] + slack > tick) found = n;
    }
    if (!found) return null;
    const x0 = view.x(found[0]);
    const x1 = view.x(found[0] + found[1]);
    const w = x1 - x0;
    if (p.x >= x1 - Math.min(6, w / 3)) return { note: found, part: 'end' };
    if (w > 16 && p.x <= x0 + Math.min(4, w / 4)) return { note: found, part: 'start' };
    return { note: found, part: 'body' };
  }

  function setCursor(p: { x: number; y: number } | null, shift = false) {
    const h = p && hit(p);
    notes.element.style.cursor = !p ? '' : shift ? 'grab' : h ? (h.part === 'body' ? 'move' : 'ew-resize') : store.view.draw ? 'crosshair' : '';
  }

  notes.element.addEventListener('pointermove', e => {
    if (e.buttons) return;
    const p = notes.point(e);
    const h = hit(p);
    setCursor(p, e.shiftKey);
    if (h?.note !== hover?.note || h) {
      hover = h ? { note: h.note, ...p } : null;
      notes.invalidate();
    }
  });
  notes.element.addEventListener('pointerleave', () => {
    hover = null;
    notes.invalidate();
  });

  /** Shift+drag or middle drag pans both ways; `click` runs instead if the pointer doesn't move */
  function pan(e: PointerEvent, click?: () => void) {
    e.preventDefault();
    const start = { x: e.clientX, y: e.clientY };
    let last = start;
    let moved = false;
    drag(
      e,
      m => {
        if (!moved && Math.hypot(m.clientX - start.x, m.clientY - start.y) < DRAG_THRESHOLD) return;
        if (!moved) notes.element.style.cursor = 'grabbing';
        moved = true;
        view.scroll(last.x - m.clientX);
        topKey += (m.clientY - last.y) / keyHeight;
        last = { x: m.clientX, y: m.clientY };
        redraw();
      },
      u => {
        setCursor(notes.point(u), u.shiftKey);
        if (!moved) click?.();
      },
    );
  }

  notes.element.addEventListener('pointerdown', e => {
    if (e.button === 1) return pan(e);
    if (e.button !== 0) return;
    const track = selectedTrack();
    const p = notes.point(e);
    hover = null;
    const h = track && hit(p);
    if (e.shiftKey) {
      // A Shift+click still adds a note to the selection (or takes it out), or moves the playhead
      pan(e, () => {
        if (track && h) grabNote(e, track, p, h.note, h.part);
        else engine.seek(view.tick(p.x));
      });
      return;
    }
    if (!track) return;
    if (h) grabNote(e, track, p, h.note, h.part);
    else if (store.view.draw) drawNote(e, track, p);
    else selectBox(e, track, p);
  });

  /** Select, move, copy or resize notes from the one under the pointer */
  function grabNote(e: PointerEvent, track: Track, p: { x: number; y: number }, note: Note, part: Part) {
    const transpose = track.transpose ?? 0;
    const current = selection(track);
    if (e.shiftKey) {
      // Shift+click adds the note to the selection, or takes it out
      const next = new Set(current);
      if (next.has(note)) next.delete(note);
      else next.add(note);
      store.setView({ notes: next });
      if (next.has(note)) audition(note[2] + transpose, note[3]);
      return;
    }
    if (!current.has(note)) store.setView({ notes: new Set([note]) });
    audition(note[2] + transpose, note[3]);
    lastLength = note[1];
    lastVelocity = note[3];

    const notes0 = track.notes;
    const selected0 = selection(track);
    const copy = e.ctrlKey || e.metaKey;
    const key0 = keyAt(p.y);
    const merge = `notes-${++gestures}`;
    let moved = false;
    let lastKey = note[2];
    drag(
      e,
      m => {
        const q = notes.point(m);
        if (!moved && Math.hypot(q.x - p.x, q.y - p.y) < DRAG_THRESHOLD) return;
        moved = true;
        const raw = (q.x - p.x) / view.pxPerTick;
        const free = m.altKey || grid() === 'off';
        const along = (tick: Tick) => (free ? Math.round(tick + raw) : snapTick(tick + raw)) - tick;
        if (part === 'body') {
          const dt = along(note[0]);
          const dk = keyAt(q.y) - key0;
          store.editNotes(
            copy ? 'Copy notes' : 'Move notes',
            track.id,
            () => (copy ? copyNotes(notes0, selected0, dt, dk) : moveNotes(notes0, selected0, dt, dk)),
            { merge, gesture: true },
          );
          if (note[2] + dk !== lastKey) {
            lastKey = note[2] + dk;
            audition(lastKey + transpose, note[3], 180);
          }
        } else {
          const edge = part === 'end' ? note[0] + note[1] : note[0];
          const delta = along(edge);
          const min = free ? Math.max(1, store.song.ppq / 32) : stepAt(note[0]);
          store.editNotes('Resize notes', track.id, () => resizeNotes(notes0, selected0, part, delta, min), { merge, gesture: true });
          const resized = store.view.notes.values().next().value;
          if (resized && selected0.size === 1) lastLength = resized[1];
        }
      },
      () => {
        store.seal();
        if (moved) return;
        // In Draw mode, a click on a note (without a drag) deletes it
        if (store.view.draw) store.editNotes('Delete a note', track.id, n => deleteNotes(n, new Set([note])));
        // A click on one of several selected notes selects just that one (a drag moves them all)
        else if (selected0.size > 1) store.setView({ notes: new Set([note]) });
      },
    );
  }

  /** Add a note where the pointer is; dragging sets its length */
  function drawNote(e: PointerEvent, track: Track, p: { x: number; y: number }) {
    const transpose = track.transpose ?? 0;
    const free = e.altKey || grid() === 'off';
    const tick = view.tick(p.x);
    const start = free ? Math.round(tick) : snapTick(tick, 'floor');
    const key = Math.max(0, Math.min(127, keyAt(p.y) - transpose));
    const notes0 = track.notes;
    const merge = `notes-${++gestures}`;
    const add = (length: Tick) =>
      store.editNotes('Add a note', track.id, () => addNotes(notes0, [[start, Math.max(1, Math.round(length)), key, lastVelocity]]), {
        merge,
        gesture: true,
      });
    add(newLength(start));
    audition(key + transpose, lastVelocity);
    let moved = false;
    drag(
      e,
      m => {
        const q = notes.point(m);
        if (!moved && Math.abs(q.x - p.x) < DRAG_THRESHOLD) return;
        moved = true;
        const at = view.tick(q.x);
        const end = m.altKey || grid() === 'off' ? at : snapTick(at);
        const length = Math.max(m.altKey ? 1 : stepAt(start), end - start);
        lastLength = Math.round(length);
        add(length);
      },
      () => store.seal(),
    );
  }

  /** Drag out a box to select notes; a click in empty space moves the playhead */
  function selectBox(e: PointerEvent, track: Track, p: { x: number; y: number }) {
    const transpose = track.transpose ?? 0;
    const add = e.ctrlKey || e.metaKey;
    const base = add ? selection(track) : new Set<Note>();
    let moved = false;
    drag(
      e,
      m => {
        const q = notes.point(m);
        if (!moved && Math.hypot(q.x - p.x, q.y - p.y) < DRAG_THRESHOLD) return;
        moved = true;
        marquee = { x0: p.x, y0: p.y, x1: q.x, y1: q.y };
        const t0 = view.tick(Math.min(p.x, q.x));
        const t1 = view.tick(Math.max(p.x, q.x));
        const high = keyAt(Math.min(p.y, q.y)) - transpose;
        const low = keyAt(Math.max(p.y, q.y)) - transpose;
        const inside = track.notes.filter(([tick, length, key]) => tick < t1 && tick + length > t0 && key >= low && key <= high);
        store.setView({ notes: new Set([...base, ...inside]) });
        notes.invalidate();
      },
      () => {
        marquee = null;
        notes.invalidate();
        if (moved) return;
        if (!add) store.setView({ notes: new Set() });
        engine.seek(view.tick(p.x));
      },
    );
  }

  // Double-click: delete the note under the pointer, or add one
  notes.element.addEventListener('dblclick', e => {
    const track = selectedTrack();
    if (!track || store.view.draw) return;
    const p = notes.point(e);
    const h = hit(p);
    if (h) {
      store.editNotes('Delete a note', track.id, n => deleteNotes(n, new Set([h.note])));
      return;
    }
    const transpose = track.transpose ?? 0;
    const tick = view.tick(p.x);
    const start = e.altKey || grid() === 'off' ? Math.round(tick) : snapTick(tick, 'floor');
    const key = Math.max(0, Math.min(127, keyAt(p.y) - transpose));
    store.editNotes('Add a note', track.id, n => addNotes(n, [[start, newLength(start), key, lastVelocity]]));
    audition(key + transpose, lastVelocity);
  });

  const wheel = (e: WheelEvent, canvas: Canvas) => {
    e.preventDefault();
    const p = canvas.point(e);
    if (e.ctrlKey || e.metaKey) view.zoom(Math.exp(-e.deltaY * 0.002), p.x);
    else if (e.altKey) {
      const anchor = topKey - p.y / keyHeight;
      keyHeight = Math.max(MIN_KEY_HEIGHT, Math.min(MAX_KEY_HEIGHT, keyHeight * Math.exp(-(e.deltaY || e.deltaX) * 0.002)));
      topKey = anchor + p.y / keyHeight;
    } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) view.scroll(e.shiftKey ? e.deltaY : e.deltaX);
    else topKey -= e.deltaY / keyHeight / 2;
    hover = null;
    redraw();
  };
  notes.element.addEventListener('wheel', e => wheel(e, notes), { passive: false });

  // ---- the keyboard -----------------------------------------------------------------
  const keys = new Canvas('roll-keys', (ctx, width, height) => {
    clampScroll(height);
    const low = Math.floor(topKey - height / keyHeight);
    ctx.fillStyle = theme.panel3;
    ctx.fillRect(0, 0, width, height);
    for (let key = Math.ceil(topKey); key >= low; key--) {
      const ky = y(key);
      const black = isBlackKey(key);
      ctx.fillStyle = key === pressedKey || engine.held.has(key) ? theme.accent : black ? '#16181b' : '#d8dadd';
      ctx.fillRect(black ? 0 : 0, ky + 0.5, black ? width * 0.62 : width, keyHeight - 1);
      if (!black && key % 12 === 0 && keyHeight >= 7) {
        ctx.fillStyle = '#4a4f57';
        ctx.font = theme.monoSmall;
        ctx.textBaseline = 'middle';
        ctx.fillText(keyName(key), width - 26, ky + keyHeight / 2);
      }
    }
  });
  keys.element.addEventListener('pointerdown', e => {
    const track = selectedTrack();
    if (!track || e.button !== 0) return;
    const play = (key: number) => {
      if (key === pressedKey) return;
      if (pressedKey !== null) engine.noteOff(track.id, pressedKey);
      pressedKey = key;
      engine.noteOn(track.id, key, 100);
      keys.invalidate();
    };
    play(keyAt(keys.point(e).y));
    drag(
      e,
      m => play(keyAt(keys.point(m).y)),
      () => {
        if (pressedKey !== null) engine.noteOff(track.id, pressedKey);
        pressedKey = null;
        keys.invalidate();
      },
    );
  });
  keys.element.addEventListener('wheel', e => wheel(e, keys), { passive: false });
  engine.onHeld(() => keys.invalidate());
  keys.element.title = 'Click or drag to play the patch';

  // ---- velocity lane -----------------------------------------------------------------
  const VELOCITY_TOP = 6;
  const velocityAt = (py: number) => Math.max(1, Math.min(127, Math.round(((velocity.height - py) / (velocity.height - VELOCITY_TOP - 2)) * 127)));

  const velocity = new Canvas('roll-velocity', (ctx, width, height) => {
    ctx.fillStyle = theme.panel2;
    ctx.fillRect(0, 0, width, height);
    for (const line of gridLines(store.song.ppq, store.song.meter, view.start, view.end, view.pxPerTick, 12)) {
      if (line.level === 2) continue;
      ctx.fillStyle = line.level === 0 ? theme.grid0 : theme.grid1;
      ctx.fillRect(Math.round(view.x(line.tick)), 0, 1, height);
    }
    const track = selectedTrack();
    if (!track) return;
    const index = noteIndex(track.notes);
    const [first, last] = visibleRange(index, view.start, view.end);
    const chosen = store.view.notes;
    const anyChosen = chosen.size > 0;
    ctx.fillStyle = trackColour(selectedIndex());
    for (let n = first; n < last; n++) {
      const note = index.notes[n];
      const x = Math.round(view.x(note[0]));
      const h = ((height - VELOCITY_TOP - 2) * note[3]) / 127;
      ctx.globalAlpha = chosen.has(note) || hover?.note === note ? 1 : anyChosen ? 0.3 : 0.75;
      ctx.fillRect(x, height - h, 2, h);
      ctx.fillRect(x - 1, height - h - 1, 4, 3);
    }
    ctx.globalAlpha = 1;
    if (painting) {
      ctx.font = theme.mono;
      ctx.textBaseline = 'middle';
      ctx.fillStyle = theme.text;
      const text = String(painting.value);
      const tx = Math.min(painting.x + 8, width - ctx.measureText(text).width - 4);
      ctx.fillText(text, tx, Math.max(10, Math.min(height - 8, painting.y)));
    }
  });

  // Draw across the stems to set velocities along the line you draw
  velocity.element.addEventListener('pointerdown', e => {
    const track = selectedTrack();
    if (!track || e.button !== 0) return;
    const notes0 = track.notes;
    const selected0 = selection(track);
    const pool = [...targets(notes0, selected0)];
    const values = new Map<Note, number>();
    const merge = `velocity-${++gestures}`;
    let last = velocity.point(e);
    const paint = (to: { x: number; y: number }) => {
      const [a, b] = last.x <= to.x ? [last, to] : [to, last];
      const v0 = velocityAt(a.y);
      const v1 = velocityAt(b.y);
      for (const note of pool) {
        const x = view.x(note[0]);
        if (x < a.x - 2 || x > b.x + 2) continue;
        const t = b.x - a.x < 1 ? 1 : Math.max(0, Math.min(1, (x - a.x) / (b.x - a.x)));
        values.set(note, v0 + (v1 - v0) * t);
      }
      last = to;
      painting = { ...to, value: velocityAt(to.y) };
      store.editNotes('Set velocities', track.id, () => setVelocities(notes0, selected0, values), { merge, gesture: true });
      velocity.invalidate();
    };
    paint(last);
    drag(
      e,
      m => paint(velocity.point(m)),
      () => {
        store.seal();
        painting = null;
        velocity.invalidate();
        const touched = [...values.values()];
        if (touched.length) lastVelocity = Math.round(touched.at(-1)!);
      },
    );
  });
  velocity.element.addEventListener('wheel', e => wheel(e, velocity), { passive: false });
  velocity.element.title = 'Draw across the stems to set velocities: the selected notes, or all of them';

  // ---- commands -----------------------------------------------------------------------
  /** Run a note edit on the selection (or every note, for `all` edits when nothing is selected) */
  function onNotes(label: string, change: (notes: Note[], selected: Selection) => ReturnType<typeof moveNotes>, all = false, merge?: string) {
    const track = selectedTrack();
    if (!track) return;
    const chosen = all ? targets(track.notes, selection(track)) : selection(track);
    if (!chosen.size) return;
    const wasAll = all && !selection(track).size;
    store.editNotes(
      label,
      track.id,
      notes => {
        const result = change(notes, chosen);
        // Quantising every note shouldn't leave them all selected
        return wasAll ? { notes: result.notes, selected: new Set() } : result;
      },
      merge ? { merge } : {},
    );
  }

  const quantize = (ends: boolean) =>
    onNotes(ends ? 'Quantise starts and ends' : 'Quantise', (notes, chosen) => quantizeNotes(notes, chosen, (t, how) => snapTick(t, how, grid() === 'off' ? '1/16' : grid())), true);

  function copySelection(cut: boolean) {
    const track = selectedTrack();
    const clip = track && copyClip(track.notes, selection(track));
    if (!clip) return;
    clipboard = clip;
    if (cut) onNotes('Cut notes', deleteNotes);
  }

  function paste() {
    const track = selectedTrack();
    if (!track || !clipboard) return;
    const clip = clipboard;
    const at = engine.playing ? snapTick(engine.position, 'floor') : store.view.cursor;
    store.editNotes('Paste notes', track.id, notes => pasteClip(notes, clip, at));
    focus(at);
  }

  /** Copies of the selection straight after it, rounded up to the grid */
  function duplicate() {
    const track = selectedTrack();
    const chosen = selection(track);
    if (!track || !chosen.size) return;
    const clip = copyClip(track.notes, chosen)!;
    const start = Math.min(...[...chosen].map(n => n[0]));
    const shift = snapTick(start + clip.length, 'ceil') - start;
    store.editNotes('Duplicate notes', track.id, notes => copyNotes(notes, chosen, shift || clip.length, 0));
  }

  const nudge = (direction: number, bar: boolean) => {
    const track = selectedTrack();
    const chosen = selection(track);
    if (!chosen.size) return;
    const first = Math.min(...[...chosen].map(n => n[0]));
    const step = bar ? gridStep('bar', store.song.ppq, store.song.meter, first, view.pxPerTick) : stepAt(first);
    onNotes('Nudge notes', (notes, c) => moveNotes(notes, c, direction * step, 0), false, 'nudge');
  };

  function selectAll() {
    const track = selectedTrack();
    if (track) store.setView({ notes: new Set(track.notes) });
  }

  /** The Notes menu */
  function menuEntries(): MenuEntry[] {
    const track = selectedTrack();
    const count = selection(track).size;
    const some = count > 0;
    const which = some ? `${count} selected note${count === 1 ? '' : 's'}` : 'All notes (none selected)';
    // Say which grid quantising uses: Auto changes with the zoom
    const chosen = selection(track);
    const first = chosen.size ? Math.min(...[...chosen].map(n => n[0])) : view.start;
    const to = grid() === 'off' ? '1/16' : grid() === 'bar' ? 'bars' : beatsToNoteValue(stepAt(first) / store.song.ppq);
    return [
      { heading: which },
      { label: `Quantise starts to ${to}`, shortcut: 'Q', run: () => quantize(false) },
      { label: `Quantise starts and ends to ${to}`, shortcut: 'Shift+Q', run: () => quantize(true) },
      {
        label: 'Legato',
        title: 'Stretch each note to the next start, so the line joins up',
        run: () => onNotes('Legato', legatoNotes, true),
      },
      { heading: 'Selected notes' },
      { label: 'Up an octave', shortcut: 'Shift+↑', disabled: !some, run: () => onNotes('Transpose', (n, c) => moveNotes(n, c, 0, 12)) },
      { label: 'Down an octave', shortcut: 'Shift+↓', disabled: !some, run: () => onNotes('Transpose', (n, c) => moveNotes(n, c, 0, -12)) },
      { label: 'Louder', shortcut: '+', disabled: !some, run: () => onNotes('Velocity', (n, c) => adjustVelocities(n, c, 8)) },
      { label: 'Softer', shortcut: '−', disabled: !some, run: () => onNotes('Velocity', (n, c) => adjustVelocities(n, c, -8)) },
      { label: 'Duplicate', shortcut: 'Ctrl+D', disabled: !some, run: duplicate },
      { label: 'Copy', shortcut: 'Ctrl+C', disabled: !some, run: () => copySelection(false) },
      { label: 'Cut', shortcut: 'Ctrl+X', disabled: !some, run: () => copySelection(true) },
      {
        label: `Paste at ${formatPosition(store.view.cursor, store.song.ppq, store.song.meter)}`,
        shortcut: 'Ctrl+V',
        disabled: !clipboard,
        run: paste,
      },
      { label: 'Delete', shortcut: 'Del', disabled: !some, run: () => onNotes('Delete notes', deleteNotes) },
      { label: 'Select all', shortcut: 'Ctrl+A', disabled: !track?.notes.length, run: selectAll },
      { note: '↑ ↓ transpose and ← → nudge the selection; with Shift, by octaves and bars.' },
    ];
  }

  /**
   * Piano-roll keys, while it's showing. True if the key was used. Arrows
   * and the delete keys only act when notes are selected, so ↑ and ↓ still
   * pick tracks otherwise.
   */
  function keyDown(e: KeyboardEvent): boolean {
    if (store.view.dock !== 'piano' || !selectedTrack()) return false;
    const some = selection().size > 0;
    const key = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      if (e.altKey || e.repeat) return false;
      if (key === 'a') selectAll();
      else if (key === 'c' && some) copySelection(false);
      else if (key === 'x' && some) copySelection(true);
      else if (key === 'v' && clipboard) paste();
      else if (key === 'd' && !e.shiftKey && some) duplicate();
      else return false;
      return true;
    }
    if (e.altKey) return false;
    const arrows: Record<string, () => void> = {
      arrowup: () => onNotes('Transpose', (n, c) => moveNotes(n, c, 0, e.shiftKey ? 12 : 1), false, 'transpose'),
      arrowdown: () => onNotes('Transpose', (n, c) => moveNotes(n, c, 0, e.shiftKey ? -12 : -1), false, 'transpose'),
      arrowleft: () => nudge(-1, e.shiftKey),
      arrowright: () => nudge(1, e.shiftKey),
    };
    if (arrows[key]) {
      if (!some) return false;
      arrows[key]();
      return true;
    }
    if (e.repeat && !['+', '=', '-'].includes(key)) return false;
    switch (key) {
      case 'delete':
      case 'backspace':
        if (!some) return false;
        onNotes('Delete notes', deleteNotes);
        return true;
      case 'escape':
        if (!some) return false;
        store.setView({ notes: new Set() });
        return true;
      case 'q':
        quantize(e.shiftKey);
        return true;
      case 'd':
        store.setView({ draw: !store.view.draw });
        return true;
      case '+':
      case '=':
      case '-':
        if (!some) return false;
        onNotes('Velocity', (n, c) => adjustVelocities(n, c, key === '-' ? -4 : 4), false, 'velocity');
        return true;
      default:
        return false;
    }
  }

  // ---- tools, in the dock's header ------------------------------------------------------
  const drawButton = el('button', {
    class: 'tool text',
    text: 'Draw',
    title: 'Draw (D): drag in empty space to draw a note, click a note to delete it',
    on: { click: () => store.setView({ draw: !store.view.draw }) },
  });
  const gridSelect = el(
    'select',
    {
      class: 'grid-select',
      title: 'Snap: notes you draw, move and resize land on this grid. Alt while dragging ignores it',
      on: {
        change: () => {
          store.setView({ grid: gridSelect.value as Grid });
          gridSelect.blur();
        },
      },
    },
    ...GRIDS.map(g => el('option', { text: g.label, attrs: { value: g.value } })),
  );
  const notesButton = el('button', { class: 'menu-button small', text: 'Notes' });
  const tools = el(
    'div',
    { class: 'piano-tools' },
    drawButton,
    el('label', { class: 'grid-label' }, el('span', { text: 'Snap' }), gridSelect),
    dropdown(notesButton, menuEntries, onError, 'right'),
  );

  const element = el(
    'div',
    { class: 'piano' },
    el('div', { class: 'piano-corner' }),
    ruler.element,
    keys.element,
    notes.element,
    el('div', { class: 'piano-corner velocity-label', text: 'Velocity' }),
    velocity.element,
    el('div', { class: 'piano-corner scroll-corner' }),
    scrollbar.element,
  );
  notes.element.title =
    'Click a note to select it (Shift+click adds), drag to move (Ctrl copies, Alt ignores the grid), drag its end to resize. Drag in empty space to select (Ctrl adds), double-click to add or delete. Shift+drag pans; wheel scrolls; Ctrl+wheel zooms';

  function render() {
    drawButton.classList.toggle('on', store.view.draw);
    gridSelect.value = store.view.grid;
  }

  store.subscribe(changes => {
    if (changes.has('file')) {
      needsFit = true;
      lastSelected = null;
      lastLength = null;
    }
    hover = null;
    render();
    redraw();
  });
  engine.onChange(redraw);
  render();

  function focus(tick: number) {
    if (view.x(tick) >= 0 && view.x(tick) <= view.width * 0.9) return;
    view.start = Math.max(0, tick - view.width / view.pxPerTick / 3);
    redraw();
  }

  return {
    element,
    tools,
    keyDown,
    frame() {
      if (!engine.playing) return;
      if (store.view.follow) view.follow(engine.position);
      redraw();
    },
    /** Scroll so a tick is in view */
    focus(tick: number) {
      view.start = Math.max(0, tick - view.width / view.pxPerTick / 3);
      redraw();
    },
  };
}

/** A track's notes through its arpeggiator, worked out once per change */
const arpCache = new WeakMap<Note[], { arp: Arp; ppq: number; notes: Note[] }>();
function arpNotes(notes: Note[], arp: Arp, ppq: number): Note[] {
  const hit = arpCache.get(notes);
  if (hit && hit.arp === arp && hit.ppq === ppq) return hit.notes;
  const out = arpeggiate(notes, arp, ppq);
  arpCache.set(notes, { arp, ppq, notes: out });
  return out;
}
