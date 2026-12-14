import { songEnd, type Song, type Track } from '@basementuniverse/song-runtime';
import type { Engine } from '../audio/engine';
import { updateTrack } from '../state/edits';
import type { Store } from '../state/store';
import { gridLines } from '../view/grid';
import { noteIndex, visibleRange } from '../view/notes';
import { TimeView, trackColour } from '../view/time-view';
import { Fader, faderGain, formatDb, formatPan, Knob, linear } from './controls';
import { Canvas, drag, el } from './dom';
import { showError } from './dialogs';
import { duplicateSelectedTrack, editMenuEntries, newTrack } from './edit-menu';
import { icon } from './icons';
import { inlineInput } from './inline-input';
import { LAYERS, LayerPreview } from './layers';
import { contextMenu, dropdown } from './menu';
import { bindParam } from './param-menu';
import { createRuler } from './ruler';
import { theme } from './theme';
import { createTimeScrollbar } from './time-scrollbar';

export const ROW_HEIGHT = 58;
/** A drag starts once the pointer has moved this far, in pixels */
const DRAG_THRESHOLD = 3;

/** Is a track heard, given mutes and solo? */
export function audible(store: Store, track: Track): boolean {
  const { solo } = store.view;
  return !track.mute && (solo.length === 0 || solo.includes(track.id));
}

/**
 * The arrangement: a channel strip per track on the left (name, patch,
 * mute, solo, level, pan) and its notes along the timeline on the right.
 */
export function createArrange(store: Store, engine: Engine) {
  const view = new TimeView();
  const redraw = () => {
    ruler.invalidate();
    lanes.invalidate();
  };
  const ruler = createRuler(store, engine, view, () => {
    fitted = false;
    redraw();
  });
  let needsFit = true;
  /** Showing the whole song: refit when the window resizes, until zoomed or scrolled */
  let fitted = true;

  // ---- lanes -------------------------------------------------------------------
  const lanes = new Canvas('lanes', (ctx, width, height) => {
    if (fitted && width !== view.width) needsFit = true;
    view.width = width;
    if (needsFit) {
      fitted = true;
      view.fit(0, Math.max(songEnd(store.song), store.song.ppq * 16));
      needsFit = false;
      ruler.invalidate();
    }
    const { song, view: v } = store;
    ctx.fillStyle = theme.panel;
    ctx.fillRect(0, 0, width, height);

    song.tracks.forEach((track, row) => {
      const y = row * ROW_HEIGHT;
      if (track.id === v.selected) {
        ctx.fillStyle = theme.selectedRow;
        ctx.fillRect(0, y, width, ROW_HEIGHT);
      }
      ctx.fillStyle = theme.line;
      ctx.fillRect(0, y + ROW_HEIGHT - 1, width, 1);
    });

    for (const line of gridLines(song.ppq, song.meter, view.start, view.end, view.pxPerTick, 10)) {
      if (line.level === 2) continue;
      ctx.fillStyle = line.level === 0 ? theme.grid0 : theme.grid1;
      ctx.fillRect(Math.round(view.x(line.tick)), 0, 1, height);
    }

    if (v.loop && v.looping) {
      const [a, b] = v.loop.map(t => view.x(t));
      ctx.fillStyle = theme.loopShade;
      ctx.fillRect(a, 0, b - a, height);
    }

    // Notes: each lane spans its own track's range of keys
    song.tracks.forEach((track, row) => {
      const index = noteIndex(track.notes);
      const [first, last] = visibleRange(index, view.start, view.end);
      if (first >= last) return;
      const top = row * ROW_HEIGHT + 6;
      const inner = ROW_HEIGHT - 13;
      const span = index.highKey - index.lowKey + 1;
      const h = Math.max(1.5, Math.min(4, inner / span));
      const colour = trackColour(row);
      ctx.globalAlpha = audible(store, track) ? 1 : 0.3;
      for (let i = first; i < last; i++) {
        const [tick, length, key, velocity] = index.notes[i];
        const x = view.x(tick);
        const w = Math.max(1, length * view.pxPerTick - 1);
        const y = top + ((index.highKey - key) / Math.max(1, span - 1)) * (inner - h);
        ctx.fillStyle = colour;
        ctx.globalAlpha = (audible(store, track) ? 1 : 0.3) * (0.45 + (0.55 * velocity) / 127);
        ctx.fillRect(x, y, w, h);
      }
      ctx.globalAlpha = 1;
    });

    const end = view.x(songEnd(song));
    if (end < width) {
      ctx.fillStyle = theme.shade;
      ctx.fillRect(end, 0, width - end, height);
    }
    const cx = Math.round(view.x(v.cursor));
    ctx.fillStyle = theme.cursor;
    ctx.globalAlpha = 0.5;
    ctx.fillRect(cx, 0, 1, height);
    ctx.globalAlpha = 1;
    if (engine.playing) {
      ctx.fillStyle = theme.playhead;
      ctx.fillRect(Math.round(view.x(engine.position)), 0, 1, height);
    }
    scrollbar.update();
  });
  const scrollbar = createTimeScrollbar(
    view,
    () => songEnd(store.song) + store.song.ppq * 4 * 8,
    () => {
      fitted = false;
      redraw();
    },
  );

  const selectAt = (e: MouseEvent) => {
    const track = store.song.tracks[Math.floor(lanes.point(e).y / ROW_HEIGHT)];
    if (track) store.setView({ selected: track.id });
  };
  lanes.element.addEventListener('pointerdown', e => {
    // Shift+drag (or middle drag) pans: sideways in time, and up and down the tracks; a Shift+click still selects
    if (e.button === 1 || (e.button === 0 && e.shiftKey)) {
      e.preventDefault();
      const start = { x: e.clientX, y: e.clientY };
      let last = start;
      let moved = false;
      drag(
        e,
        m => {
          if (!moved && Math.hypot(m.clientX - start.x, m.clientY - start.y) < DRAG_THRESHOLD) return;
          if (!moved) lanes.element.classList.add('panning');
          moved = true;
          view.scroll(last.x - m.clientX);
          body.scrollTop += last.y - m.clientY;
          last = { x: m.clientX, y: m.clientY };
          fitted = false;
          redraw();
        },
        () => {
          lanes.element.classList.remove('panning');
          if (!moved && e.button === 0) selectAt(e);
        },
      );
      return;
    }
    selectAt(e);
  });
  // Shift held over the lanes: show that a drag will pan
  lanes.element.addEventListener('pointermove', e => lanes.element.classList.toggle('pan-ready', e.shiftKey));
  lanes.element.addEventListener('pointerleave', () => lanes.element.classList.remove('pan-ready'));
  // Double-click: show this place in the piano roll (pointer events don't count clicks, so this is its own event)
  lanes.element.addEventListener('dblclick', e => {
    store.setView({ dock: 'piano' });
    pianoFocus?.(view.tick(lanes.point(e).x));
  });
  lanes.element.addEventListener(
    'wheel',
    e => {
      if (e.ctrlKey || e.metaKey) {
        e.preventDefault();
        view.zoom(Math.exp(-e.deltaY * 0.002), lanes.point(e).x);
      } else if (e.shiftKey || Math.abs(e.deltaX) > Math.abs(e.deltaY)) {
        e.preventDefault();
        view.scroll(e.shiftKey ? e.deltaY : e.deltaX);
      } else return; // Plain wheel scrolls the tracks up and down
      fitted = false;
      redraw();
    },
    { passive: false },
  );
  lanes.element.title = 'Click to select a track; double-click to open it in the piano roll. Shift+drag pans, Shift+wheel scrolls, Ctrl+wheel zooms';

  // ---- track list --------------------------------------------------------------
  const list = el('div', { class: 'track-list' });
  const rows = new Map<string, TrackRow>();
  let order = '';

  function renderTracks() {
    const { song } = store;
    const ids = song.tracks.map(t => t.id).join('\n');
    if (ids !== order) {
      order = ids;
      list.replaceChildren();
      rows.clear();
      song.tracks.forEach((track, i) => {
        const row = new TrackRow(store, engine, track.id, i);
        rows.set(track.id, row);
        list.append(row.element);
      });
    }
    song.tracks.forEach(track => rows.get(track.id)!.update(track, song));
    lanesWrap.style.height = `${song.tracks.length * ROW_HEIGHT}px`;
    count.textContent = `${song.tracks.length} track${song.tracks.length === 1 ? '' : 's'}`;
  }

  const count = el('span', { class: 'count' });
  const fit = el(
    'button',
    {
      class: 'tool small',
      title: 'Zoom to fit the song',
      on: {
        click: () => {
          needsFit = true;
          redraw();
        },
      },
    },
    icon('fit'),
  );
  const add = el('button', { class: 'tool small', title: 'New track', on: { click: () => newTrack(store) } }, icon('plus'));
  const duplicate = el('button', { class: 'tool small', title: 'Duplicate the selected track (Ctrl+Shift+D)', on: { click: () => duplicateSelectedTrack(store) } }, icon('copy'));
  const editButton = el('button', { class: 'menu-button small', text: 'Edit', title: 'Edit the bars between the locators, the song’s loop and end, and tracks' });
  const editMenu = dropdown(editButton, () => editMenuEntries(store), e => showError('Couldn’t do that', e));
  const lanesWrap = el('div', { class: 'lanes-wrap' }, lanes.element);
  const body = el('div', { class: 'arrange-body' }, list, lanesWrap);
  const element = el(
    'section',
    { class: 'arrange' },
    el(
      'div',
      { class: 'arrange-head' },
      el('div', { class: 'arrange-corner' }, el('span', { class: 'label', text: 'Tracks' }), count, add, duplicate, editMenu, new LayerPreview(store, engine).element, fit),
      ruler.element,
    ),
    body,
    el('div', { class: 'arrange-foot' }, el('div', { class: 'arrange-foot-corner' }), scrollbar.element),
  );

  let pianoFocus: ((tick: number) => void) | null = null;

  store.subscribe(changes => {
    if (changes.has('file')) needsFit = true;
    if (changes.has('song') || changes.has('view')) renderTracks();
    redraw();
  });
  engine.onChange(redraw);
  renderTracks();

  return {
    element,
    /** Called every animation frame */
    frame() {
      if (!engine.playing) return;
      if (store.view.follow) view.follow(engine.position);
      redraw();
    },
    /** Lets the piano roll be told where to look */
    onPianoFocus(f: (tick: number) => void) {
      pianoFocus = f;
    },
  };
}

/** One channel strip in the track list */
class TrackRow {
  public readonly element: HTMLElement;
  private readonly name: HTMLElement;
  private readonly patch: HTMLSelectElement;
  private readonly layer: HTMLButtonElement;
  private readonly mute: HTMLButtonElement;
  private readonly solo: HTMLButtonElement;
  private readonly gain: Fader;
  private readonly pan: Knob;
  private patches = '';

  public constructor(
    private readonly store: Store,
    engine: Engine,
    private readonly id: string,
    index: number,
  ) {
    const edit = (label: string, patch: Partial<Track>, merge?: string) =>
      store.edit(label, s => updateTrack(s, id, patch), merge ? { merge: `${merge}:${id}` } : {});

    this.name = el('div', { class: 'track-name', title: 'Double-click to rename' });
    this.name.addEventListener('dblclick', () => this.rename());
    this.patch = el('select', { class: 'track-patch', title: 'Patch' });
    this.patch.addEventListener('change', () => edit('Change patch', { patch: this.patch.value }));
    this.layer = el('button', {
      class: 'track-layer',
      title: 'Layer: a game fades layers in and out (click to change)',
      on: { click: e => this.pickLayer(e.currentTarget as HTMLElement) },
    });
    this.mute = el('button', { class: 'toggle mute', text: 'M', title: 'Mute (M)', on: { click: () => this.toggleMute() } });
    this.solo = el('button', { class: 'toggle solo', text: 'S', title: 'Solo (S); Ctrl+click to solo only this', on: { click: e => this.toggleSolo(e.ctrlKey || e.metaKey) } });
    this.gain = new Fader({
      label: 'Level',
      value: 1,
      default: 1,
      scale: faderGain,
      format: formatDb,
      onInput: v => edit('Track level', { gain: Math.round(v * 10000) / 10000 }, 'gain'),
      onCommit: () => store.seal(),
    });
    this.pan = new Knob({
      label: 'Pan',
      value: 0,
      default: 0,
      bipolar: true,
      scale: linear(-1, 1),
      step: 0.01,
      format: formatPan,
      onInput: v => edit('Track pan', { pan: v }, 'pan'),
      onCommit: () => store.seal(),
    });

    bindParam(this.gain.element, `${id}.gain`);
    bindParam(this.pan.element, `${id}.pan`);
    this.element = el(
      'div',
      { class: 'track-row', on: { pointerdown: () => store.setView({ selected: id }) } },
      el('div', { class: 'track-colour', style: `background:${trackColour(index)}` }),
      el('div', { class: 'track-main' }, this.name, el('div', { class: 'track-sub' }, this.patch, this.layer)),
      el('div', { class: 'track-buttons' }, this.mute, this.solo),
      el('div', { class: 'track-mix' }, this.gain.element),
      this.pan.element,
    );
    // Preview: hold Alt and click the colour bar to hear the patch
    this.element.querySelector('.track-colour')!.addEventListener('pointerdown', e => {
      const pe = e as PointerEvent;
      if (!pe.altKey) return;
      engine.noteOn(id, 60, 100);
      window.addEventListener('pointerup', () => engine.noteOff(id, 60), { once: true });
    });
  }

  public update(track: Track, song: Song) {
    const { view } = this.store;
    if (document.activeElement?.parentElement !== this.name) this.name.textContent = track.name;
    const patches = Object.keys(song.patches).join('\n');
    if (patches !== this.patches) {
      this.patches = patches;
      this.patch.replaceChildren(...Object.keys(song.patches).map(p => el('option', { text: p, attrs: { value: p } })));
    }
    this.patch.value = track.patch;
    this.layer.textContent = track.layer ?? '+ layer';
    this.layer.title = `${track.layer ? `Layer: ${track.layer}` : 'No layer'}. A game fades layers in and out (click to change)`;
    this.layer.classList.toggle('none', !track.layer);
    this.mute.classList.toggle('on', !!track.mute);
    this.solo.classList.toggle('on', view.solo.includes(this.id));
    this.gain.set(track.gain ?? 1);
    this.pan.set(track.pan ?? 0);
    this.element.classList.toggle('selected', view.selected === this.id);
    this.element.classList.toggle('silent', !audible(this.store, track));
    this.element.title = `${track.notes.length} notes`;
  }

  public toggleMute() {
    const track = this.store.song.tracks.find(t => t.id === this.id);
    if (track) this.store.edit(track.mute ? 'Unmute' : 'Mute', s => updateTrack(s, this.id, { mute: !track.mute }));
  }

  public toggleSolo(exclusive = false) {
    const { solo } = this.store.view;
    const on = solo.includes(this.id);
    this.store.setView({ solo: exclusive ? (on && solo.length === 1 ? [] : [this.id]) : on ? solo.filter(s => s !== this.id) : [...solo, this.id] });
  }

  private pickLayer(anchor: HTMLElement) {
    const { song } = this.store;
    const track = song.tracks.find(t => t.id === this.id);
    if (!track) return;
    const set = (layer: string | undefined) =>
      this.store.edit(layer ? `Layer: ${layer}` : 'No layer', s => updateTrack(s, this.id, { layer }));
    const used = song.tracks.map(t => t.layer).filter((l): l is string => !!l);
    const layers = [...new Set([...LAYERS, ...used])];
    const rect = anchor.getBoundingClientRect();
    contextMenu(
      rect.left,
      rect.bottom + 2,
      [
        { heading: 'Layer (a game fades layers in and out)' },
        ...layers.map(layer => ({ label: layer === track.layer ? `✓ ${layer}` : layer, run: () => set(layer) })),
        { label: 'New layer…', run: () => inlineInput({ x: rect.left, y: rect.top - 2, width: 110, value: '', onCommit: name => set(name.toLowerCase()) }) },
        ...(track.layer ? [{ label: 'No layer', run: () => set(undefined) }] : []),
      ],
      e => showError('Couldn’t do that', e),
    );
  }

  private rename() {
    const input = el('input', { class: 'rename', attrs: { value: this.name.textContent ?? '', spellcheck: 'false' } });
    this.name.replaceChildren(input);
    input.focus();
    input.select();
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      const value = input.value.trim();
      input.remove();
      const track = this.store.song.tracks.find(t => t.id === this.id);
      this.name.textContent = track?.name ?? '';
      if (save && value && track && value !== track.name) this.store.edit('Rename track', s => updateTrack(s, this.id, { name: value }));
    };
    input.addEventListener('keydown', e => {
      if (e.key === 'Enter') finish(true);
      if (e.key === 'Escape') finish(false);
      e.stopPropagation();
    });
    input.addEventListener('blur', () => finish(true));
  }
}
