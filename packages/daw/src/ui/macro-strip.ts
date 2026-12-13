import type { Song } from '@basementuniverse/song-runtime';
import { macroName, macroPath, setMacroValue } from '../state/macro-edits';
import type { Store } from '../state/store';
import { MACRO } from '../view/params';
import { knobCell, type Cell } from './cells';
import { el } from './dom';
import { showMacro } from './param-menu';

// The song's macros as a row of knobs under the dock's tabs, in reach from
// every tab. Each is the macro's own value (so it automates and MIDI-learns
// like any knob); its name opens the macro in Routing, where its targets are.

export function createMacroStrip(store: Store) {
  const element = el('div', { class: 'macro-strip' });
  let shape = '';
  let cells: Cell[] = [];

  function render(song: Song) {
    const macros = song.macros ?? [];
    element.hidden = macros.length === 0;
    const next = JSON.stringify(macros.map(m => [m.id, macroName(m), m.to.length]));
    if (next !== shape) {
      shape = next;
      cells = [];
      const items = macros.map(m => {
        const cell = knobCell(store, {
          label: '',
          range: MACRO,
          read: s => s.macros?.find(x => x.id === m.id)?.value ?? 0,
          write: (s, v) => setMacroValue(s, m.id, Math.round(v * 1000) / 1000),
          undo: `Macro ${macroName(m)}`,
          param: macroPath(m.id),
          title: `${macroName(m)}: sets ${m.to.length} value${m.to.length === 1 ? '' : 's'}`,
        });
        cells.push(cell);
        return el(
          'div',
          { class: 'macro-item' },
          cell.element,
          el('button', { class: 'macro-label', text: macroName(m), title: 'Show this macro’s targets in Routing', on: { click: () => showMacro(store, m.id) } }),
        );
      });
      element.replaceChildren(el('span', { class: 'patch-label', text: 'Macros' }), ...items);
    }
    for (const c of cells) c.update(song);
  }

  store.subscribe(() => render(store.song));
  render(store.song);
  return { element };
}
