import { beatsToNoteValue, songEnd, type Note } from '@basementuniverse/song-runtime';
import type { Engine } from '../audio/engine';
import type { Store } from '../state/store';
import { formatPosition, gridLines, isBlackKey, keyName } from '../view/grid';
import { noteAt, noteIndex, visibleRange } from '../view/notes';
import { TimeView, trackColour } from '../view/time-view';
import { Canvas, drag, el } from './dom';
import { createRuler } from './ruler';
import { theme } from './theme';

const MIN_KEY_HEIGHT = 5;
const MAX_KEY_HEIGHT = 28;

/**
 * The piano roll for the selected track. Read-only for now (editing is
 * phase 5): scroll, zoom, hover a note for its details, click a note or a
 * key to hear it, click empty space to move the playhead.
 */
export function createPianoRoll(store: Store, engine: Engine) {
  const view = new TimeView();
  view.maxPxPerTick = 4;
  /** The key at the top edge (fractional while scrolling) */
  let topKey = 84;
  let keyHeight = 12;
  let hover: { note: Note; x: number; y: number } | null = null;
  let pressedKey: number | null = null;
  let needsFit = true;
  let lastSelected: string | null = null;

  const redraw = () => {
    ruler.invalidate();
    notes.invalidate();
    keys.invalidate();
    velocity.invalidate();
  };
  const ruler = createRuler(store, engine, view, redraw);
  const selectedTrack = () => store.song.tracks.find(t => t.id === store.view.selected) ?? null;
  const selectedIndex = () => store.song.tracks.findIndex(t => t.id === store.view.selected);
  const y = (key: number) => (topKey - key) * keyHeight;
  const keyAt = (py: number) => Math.ceil(topKey - py / keyHeight);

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

  // ---- the note grid ------------------------------------------------------------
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
      const index = noteIndex(track.notes);
      const [first, last] = visibleRange(index, view.start, view.end);
      for (let n = first; n < last; n++) {
        const note = index.notes[n];
        const [tick, length, key, vel] = note;
        const nx = view.x(tick);
        const ny = y(key + transpose);
        const w = Math.max(2, length * view.pxPerTick - 1);
        if (ny + keyHeight < 0 || ny > height) continue;
        ctx.globalAlpha = 0.35 + (0.65 * vel) / 127;
        ctx.fillStyle = colour;
        ctx.fillRect(nx, ny + 1, w, keyHeight - 2);
        ctx.globalAlpha = 1;
        ctx.strokeStyle = hover?.note === note ? theme.playhead : 'rgba(0,0,0,0.45)';
        ctx.strokeRect(nx + 0.5, ny + 1.5, w - 1, keyHeight - 3);
        if (keyHeight >= 12 && w > 26) {
          ctx.fillStyle = 'rgba(0,0,0,0.7)';
          ctx.font = theme.monoSmall;
          ctx.textBaseline = 'middle';
          ctx.fillText(keyName(key + transpose), nx + 3, ny + keyHeight / 2);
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
  });

  const noteUnder = (e: MouseEvent): Note | null => {
    const track = selectedTrack();
    if (!track) return null;
    const p = notes.point(e);
    return noteAt(noteIndex(track.notes), view.tick(p.x), keyAt(p.y) - (track.transpose ?? 0));
  };

  notes.element.addEventListener('pointermove', e => {
    if (e.buttons) return;
    const note = noteUnder(e);
    const p = notes.point(e);
    if (note !== hover?.note || note) {
      hover = note ? { note, ...p } : null;
      notes.invalidate();
    }
  });
  notes.element.addEventListener('pointerleave', () => {
    hover = null;
    notes.invalidate();
  });
  notes.element.addEventListener('pointerdown', e => {
    if (e.button === 1) {
      // Middle drag pans both ways
      e.preventDefault();
      let last = { x: e.clientX, y: e.clientY };
      drag(e, m => {
        view.scroll(last.x - m.clientX);
        topKey += (m.clientY - last.y) / keyHeight;
        last = { x: m.clientX, y: m.clientY };
        redraw();
      });
      return;
    }
    if (e.button !== 0) return;
    const track = selectedTrack();
    const note = noteUnder(e);
    if (track && note) {
      // Hear the note, as long as it is (up to a second)
      const key = note[2] + (track.transpose ?? 0);
      engine.noteOn(track.id, key, note[3]);
      setTimeout(() => engine.noteOff(track.id, key), Math.min(1000, (note[1] / store.song.ppq) * (60000 / (store.song.tempo[0]?.[1] ?? 120))));
    } else engine.seek(view.tick(notes.point(e).x));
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
  notes.element.title = 'Wheel scrolls, Shift+wheel scrolls sideways, Ctrl+wheel zooms time, Alt+wheel zooms keys, middle-drag pans. Click a note to hear it';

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
    ctx.fillStyle = trackColour(selectedIndex());
    const top = 6;
    for (let n = first; n < last; n++) {
      const [tick, , , vel] = index.notes[n];
      const x = Math.round(view.x(tick));
      const h = ((height - top - 2) * vel) / 127;
      ctx.globalAlpha = hover?.note === index.notes[n] ? 1 : 0.75;
      ctx.fillRect(x, height - h, 2, h);
      ctx.fillRect(x - 1, height - h - 1, 4, 3);
    }
    ctx.globalAlpha = 1;
  });
  velocity.element.addEventListener('wheel', e => wheel(e, velocity), { passive: false });

  const element = el(
    'div',
    { class: 'piano' },
    el('div', { class: 'piano-corner' }),
    ruler.element,
    keys.element,
    notes.element,
    el('div', { class: 'piano-corner velocity-label', text: 'Velocity' }),
    velocity.element,
  );

  store.subscribe(changes => {
    if (changes.has('file')) {
      needsFit = true;
      lastSelected = null;
    }
    hover = null;
    redraw();
  });
  engine.onChange(redraw);

  return {
    element,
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
