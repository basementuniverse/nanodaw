import { ARP_RHYTHMS, type Arp, type ArpMode, type NoteValue, type Song } from '@basementuniverse/song-runtime';
import { setArp } from '../state/edits';
import type { Store } from '../state/store';
import { percent } from '../view/format';
import { choiceCell, knobCell, selectCell, type Cell } from './cells';
import { linear } from './controls';
import { el } from './dom';

// The selected track's arpeggiator, as a row under the dock's tabs (in
// reach from the piano roll, where you play): the Arp button in the dock's
// header turns it on and off, and this row shows while it's on. The track
// keeps the keys as you held them; the pattern is made as the song plays,
// so everything here can change after recording.

const MODES: [ArpMode, string][] = [
  ['up', 'Up'],
  ['down', 'Down'],
  ['updown', 'Up & down'],
  ['downup', 'Down & up'],
  ['played', 'As played'],
  ['random', 'Random'],
  ['chord', 'Chord'],
];

const RATES: NoteValue[] = ['1/4', '1/8.', '1/8', '1/8t', '1/16.', '1/16', '1/16t', '1/32'];

const STEP_TITLES: Record<string, string> = { x: 'Plays', X: 'Plays, accented', '-': 'Rests', _: 'Holds the last step on' };

/** The track's arpeggiator, if it has one */
export function arpOf(song: Song, track: string | null): Arp | undefined {
  return song.tracks.find(t => t.id === track)?.arp;
}

/** Turn the arpeggiator on (adding one if there's none) or off, keeping its settings */
export function toggleArp(store: Store) {
  const id = store.view.selected;
  if (!id) return;
  const arp = arpOf(store.song, id);
  const on = !arp || arp.bypass;
  store.edit(on ? 'Arpeggiator on' : 'Arpeggiator off', s => setArp(s, id, { bypass: !on }));
}

export function createArpStrip(store: Store) {
  const element = el('div', { class: 'arp-strip' });
  const steps = el('div', { class: 'arp-steps' });
  let built: string | null = null;
  let cells: Cell[] = [];
  let rhythmSelect: HTMLSelectElement | null = null;

  /** Edit the selected track's arpeggiator */
  const set = (label: string, change: Partial<Arp>) => {
    const id = store.view.selected;
    if (id) store.edit(label, s => setArp(s, id, change));
  };
  const read = <K extends keyof Arp>(key: K, fallback: NonNullable<Arp[K]>) => (s: Song) => arpOf(s, store.view.selected)?.[key] ?? fallback;

  function build(track: string) {
    built = track;
    const mode = selectCell('Mode', MODES, read('mode', 'up'), v => set('Arpeggiator mode', { mode: v as ArpMode }), 'How it picks from the keys held: Chord plays them all, on every step');
    const rhythm = selectCell(
      'Rhythm',
      ARP_RHYTHMS.map(r => [r.steps, r.name]),
      read('steps', 'x'),
      v => set('Arpeggiator rhythm', { steps: v }),
      'Which steps play, rest, hold on or are accented; it lines up with the song’s bars',
    );
    const rate = selectCell('Rate', RATES.map(v => [v, v]), read('rate', '1/16'), v => set('Arpeggiator rate', { rate: v as NoteValue }), 'One step');
    const gate = knobCell(store, {
      label: 'Gate',
      range: { scale: linear(0.05, 1), default: 0.5, format: percent, step: 0.01 },
      read: read('gate', 0.5),
      write: (s, v) => setArp(s, track, { gate: v }),
      undo: 'Arpeggiator gate',
      title: 'How much of its step each note lasts; 100% is legato',
    });
    const octaves = choiceCell<number>(
      'Octaves',
      [1, 2, 3, 4].map(n => [n, String(n)]),
      read('octaves', 1),
      n => set('Arpeggiator octaves', { octaves: n }),
    );
    cells = [mode, rhythm, rate, gate, octaves];
    rhythmSelect = rhythm.element.querySelector('select');
    const octaveCell = el('div', { class: 'knob-cell arp-octaves', title: 'Octaves up from the keys held; in Chord mode, each step climbs one' }, el('div', { class: 'knob-label', text: 'Octaves' }), octaves.element);
    element.replaceChildren(
      el('span', { class: 'patch-label', text: 'Arp' }),
      mode.element,
      rhythm.element,
      steps,
      rate.element,
      gate.element,
      octaveCell,
      el('div', { class: 'spacer' }),
      el('button', {
        class: 'tool small text',
        text: 'Remove',
        title: 'Take the arpeggiator off this track (Arp turns it off and keeps its settings)',
        on: { click: () => store.edit('Remove arpeggiator', s => setArp(s, track, null)) },
      }),
    );
  }

  function render() {
    const { song, view } = store;
    const arp = arpOf(song, view.selected);
    element.hidden = !arp || !!arp.bypass;
    if (element.hidden || !view.selected) return;
    if (built !== view.selected) build(view.selected);
    for (const c of cells) c.update(song);
    // A rhythm that isn't built in (from a file) still shows, as its steps
    const pattern = arp!.steps || 'x';
    if (rhythmSelect) {
      rhythmSelect.querySelector('option.custom')?.remove();
      if (!ARP_RHYTHMS.some(r => r.steps === pattern)) {
        rhythmSelect.append(el('option', { class: 'custom', text: `Custom (${pattern})`, attrs: { value: pattern } }));
        rhythmSelect.value = pattern;
      }
    }
    steps.replaceChildren(...[...pattern].map(c => el('span', { class: `arp-step s${c === '-' ? 'rest' : c === '_' ? 'tie' : c}`, title: STEP_TITLES[c] })));
    steps.title = `${pattern.length} step${pattern.length === 1 ? '' : 's'}, repeating`;
  }

  store.subscribe(render);
  render();
  return { element };
}
