import type { Song } from '@basementuniverse/song-runtime';
import { drivenValue } from '../state/macro-edits';
import type { Store } from '../state/store';
import { tidy } from '../view/format';
import type { Range } from '../view/params';
import { Fader, Knob } from './controls';
import { el } from './dom';
import { bindParam } from './param-menu';

// Labelled knobs, faders, buttons and selects that edit one value in the
// song and follow it (undo, MIDI, other views). Each returns an element
// and an update function to call when the song changes.

export interface Cell {
  element: HTMLElement;
  update(song: Song): void;
}

export interface ValueOptions {
  label: string;
  range: Range;
  read: (song: Song) => number;
  write: (song: Song, value: number) => Song;
  /** The undo label */
  undo: string;
  /** Automation and MIDI learn: the runtime's path for this value */
  param?: string;
  /**
   * Write only when the gesture ends: values that rebuild the effect (a
   * reverb's decay makes a new impulse response)
   */
  commitOnly?: boolean;
  title?: string;
}

function valueControl(store: Store, o: ValueOptions, make: (options: ConstructorParameters<typeof Knob>[0]) => Knob | Fader, readout: HTMLElement | null): Cell & { control: Knob | Fader } {
  const show = (v: number) => readout && (readout.textContent = Number.isFinite(v) ? o.range.format(v) : '—');
  const round = (v: number) => (o.range.step ? Math.round(v / o.range.step) * o.range.step : tidy(v));
  let pending: number | null = null;
  const key = `cell:${o.param ?? o.undo}`;
  // A value a macro sets shows where the macro puts it
  const current = (song: Song) => (o.param ? drivenValue(song, o.param) : null) ?? o.read(song);
  const initial = current(store.song);
  const control = make({
    value: Number.isFinite(initial) ? initial : o.range.default,
    default: o.range.default,
    scale: o.range.scale,
    format: o.range.format,
    step: o.range.step,
    bipolar: o.range.bipolar,
    label: o.label,
    onInput: v => {
      v = round(v);
      show(v);
      if (o.commitOnly) pending = v;
      else store.edit(o.undo, s => o.write(s, v), { merge: key });
    },
    onCommit: () => {
      if (o.commitOnly && pending !== null) {
        const v = pending;
        pending = null;
        store.edit(o.undo, s => o.write(s, v));
      }
      store.seal();
    },
  });
  if (o.param) bindParam(control.element, o.param);
  show(initial);
  return {
    control,
    element: control.element,
    update(song) {
      const v = current(song);
      if (Number.isFinite(v)) control.set(v);
      if (!control.element.classList.contains('active') && pending === null) show(v);
    },
  };
}

export function knobCell(store: Store, o: ValueOptions): Cell {
  const readout = el('div', { class: 'knob-value' });
  const cell = valueControl(store, o, options => new Knob(options), readout);
  const element = el('div', { class: 'knob-cell', title: o.title }, el('div', { class: 'knob-label', text: o.label }), cell.element, readout);
  return { element, update: cell.update };
}

export function faderCell(store: Store, o: ValueOptions): Cell {
  const cell = valueControl(store, o, options => new Fader(options), null);
  return { element: cell.element, update: cell.update };
}

/** A row of buttons, one lit */
export function choiceCell<T>(label: string, options: [T, string][], read: (song: Song) => T, pick: (value: T) => void): Cell {
  const buttons = options.map(([value, text]) => el('button', { class: 'seg', text, on: { click: () => pick(value) } }));
  return {
    element: el('div', { class: 'segs', attrs: { 'aria-label': label } }, ...buttons),
    update(song) {
      const v = read(song);
      buttons.forEach((b, i) => b.classList.toggle('on', options[i][0] === v));
    },
  };
}

/** A drop-down of fixed values */
export function selectCell(label: string, options: [string, string][], read: (song: Song) => string, pick: (value: string) => void, title?: string): Cell {
  const select = el('select', { class: 'rate-select', title }) as HTMLSelectElement;
  for (const [value, text] of options) select.append(el('option', { text, attrs: { value } }));
  select.addEventListener('change', () => {
    pick(select.value);
    select.blur();
  });
  return {
    element: el('div', { class: 'knob-cell' }, el('div', { class: 'knob-label', text: label }), select),
    update(song) {
      select.value = read(song);
    },
  };
}
