import { el } from './dom';

/** Each entry: the keys (alternatives, each written as `Ctrl+Shift+Z`) and what they do */
type Entry = [keys: string[], action: string];

const SECTIONS: { title: string; note?: string; entries: Entry[] }[] = [
  {
    title: 'Transport',
    entries: [
      [['Space'], 'Play or stop'],
      [['Enter', 'Home'], 'Go to the start (or the loop’s start)'],
      [['L'], 'Loop on or off'],
      [['R'], 'Record, or stop recording'],
      [['F'], 'Follow the playhead'],
    ],
  },
  {
    title: 'Song',
    entries: [
      [['Ctrl+Z'], 'Undo'],
      [['Ctrl+Shift+Z', 'Ctrl+Y'], 'Redo'],
      [['Ctrl+S'], 'Save'],
      [['Ctrl+Shift+S'], 'Save as'],
      [['Ctrl+O'], 'Open'],
      [['Ctrl+D'], 'Duplicate the selected notes, or the bars between the locators'],
      [['?'], 'These shortcuts'],
    ],
  },
  {
    title: 'Tracks',
    entries: [
      [['↑', '↓'], 'Select a track'],
      [['M'], 'Mute the selected track'],
      [['S'], 'Solo the selected track'],
      [['Ctrl+Shift+D'], 'Duplicate the selected track'],
    ],
  },
  {
    title: 'Piano roll',
    entries: [
      [['D'], 'Draw mode'],
      [['G'], 'Show other tracks’ notes'],
      [['Ctrl+A'], 'Select every note'],
      [['Esc'], 'Select none'],
      [['Ctrl+C', 'Ctrl+X', 'Ctrl+V'], 'Copy, cut, paste'],
      [['Delete'], 'Delete the selected notes'],
      [['↑', '↓'], 'Transpose (Shift: by octaves)'],
      [['←', '→'], 'Nudge (Shift: by bars)'],
      [['Q'], 'Quantise starts'],
      [['Shift+Q'], 'Quantise starts and ends'],
      [['+', '−'], 'Louder, softer'],
    ],
  },
  {
    title: 'Computer keyboard',
    note: 'Plays the selected track while it’s on',
    entries: [
      [['`'], 'On or off'],
      [['A – ’'], 'Notes from C to the F an octave up: A S D F G H J K L ; ’ are white, W E T Y U O P black'],
      [['Z', 'X'], 'Octave down, up'],
      [['C', 'V'], 'Softer, louder'],
    ],
  },
  {
    title: 'Routing and automation',
    entries: [
      [['Delete'], 'Remove the selected effect, macro or automation point'],
      [['Esc'], 'Deselect the automation point'],
      [['Arrows', 'W A S D'], 'Move around the graph (when it has focus)'],
    ],
  },
  {
    title: 'Mouse',
    entries: [
      [['Shift+drag', 'Middle drag'], 'Pan the view'],
      [['Shift+wheel'], 'Scroll sideways'],
      [['Ctrl+wheel'], 'Zoom time (in Routing, the wheel zooms)'],
      [['Alt+wheel'], 'Zoom the piano roll’s keys'],
      [['Shift+click'], 'Add a note to the selection, or take it out'],
      [['Ctrl+drag'], 'Copy notes; in empty space, add a box to the selection'],
      [['Alt+drag'], 'Move or draw off the grid'],
      [['Double-click'], 'Add or delete a note'],
      [['Right-click'], 'A knob’s menu: automate, MIDI-learn, macros'],
    ],
  },
];

/** One key combination as keycaps: `Ctrl+Shift+Z` → Ctrl Shift Z */
function combo(keys: string): HTMLElement {
  // A lone '+' is a key of its own, not a joiner
  const parts = keys === '+' ? ['+'] : keys.split('+');
  return el('span', { class: 'combo' }, ...parts.map(p => el('kbd', { text: p })));
}

/** The keyboard shortcuts, in a modal: closed with Escape, its button, or a click outside */
export function showShortcuts() {
  const existing = document.querySelector<HTMLDialogElement>('dialog.shortcuts');
  if (existing?.open) return;
  existing?.remove();
  const sections = SECTIONS.map(section =>
    el(
      'section',
      { class: 'shortcut-section' },
      el('h3', { text: section.title }),
      ...(section.note ? [el('p', { class: 'shortcut-note', text: section.note })] : []),
      el(
        'dl',
        {},
        ...section.entries.flatMap(([keys, action]) => [
          el('dt', {}, ...keys.flatMap((k, i) => (i ? [el('span', { class: 'or', text: '/' }), combo(k)] : [combo(k)]))),
          el('dd', { text: action }),
        ]),
      ),
    ),
  );
  const dialog = el(
    'dialog',
    { class: 'dialog shortcuts', attrs: { 'aria-label': 'Keyboard shortcuts' } },
    el('h2', { text: 'Keyboard shortcuts' }),
    el('div', { class: 'shortcut-grid' }, ...sections),
    el('form', { attrs: { method: 'dialog' } }, el('button', { text: 'Close', attrs: { autofocus: true } })),
  );
  // Keys typed here don't reach the app's shortcuts (Space would otherwise also play); Escape still closes
  dialog.addEventListener('keydown', e => {
    e.stopPropagation();
    if (e.key === '?') dialog.close();
  });
  // A click on the backdrop (outside the dialog's box) closes it
  dialog.addEventListener('click', e => {
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
  });
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}
