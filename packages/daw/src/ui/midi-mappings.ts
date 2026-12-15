import type { LiveInput } from '../audio/live-input';
import { ccName, type MidiLearn } from '../audio/midi-learn';
import type { Store } from '../state/store';
import { paramInfo, songParams } from '../view/params';
import { modal } from './dialogs';
import { el } from './dom';

// Every MIDI-learned control in one place: which controller knob (CC) drives
// which value, the value now, and ways to learn again, forget, or map a new
// one. Mappings are kept in this browser by param path, so ones for values
// this song doesn't have (another song's tracks) show as such.

/** Channel, then CC number */
function order([a]: [string, string], [b]: [string, string]): number {
  const [ca, na] = a.split(':').map(Number);
  const [cb, nb] = b.split(':').map(Number);
  return ca - cb || na - nb;
}

export function showMidiMappings(store: Store, learn: MidiLearn, live: LiveInput) {
  if (document.querySelector<HTMLDialogElement>('dialog.midi-mappings')?.open) return;

  const status = el('p', { class: 'dialog-note midi-device' });
  const learning = el('div', { class: 'midi-learning' });
  const list = el('div', { class: 'mapping-list' });
  /** Each row's value readout, and the row, by CC */
  let rows = new Map<string, { row: HTMLElement; value: HTMLElement; path: string }>();
  let shape = '';

  const start = (path: string) => {
    learn.learn(path);
    // Learning needs MIDI; this click is the gesture Chrome asks for
    if (live.midi !== 'on') void live.connectMidi(true);
  };
  const name = (path: string) => {
    const info = paramInfo(store.song, path);
    return info ? `${info.group} · ${info.label}` : null;
  };

  // ---- adding a mapping: pick a value, then move a control --------------------------
  const add = el('select', { class: 'mapping-add', attrs: { 'aria-label': 'Map a control to a value' } }) as HTMLSelectElement;
  function fillAdd() {
    const groups = new Map<string, HTMLOptGroupElement>();
    const mapped = new Set(learn.mappings.map(([, p]) => p));
    add.replaceChildren(el('option', { text: '+ Map a control to…', attrs: { value: '' } }));
    for (const info of songParams(store.song)) {
      let group = groups.get(info.group);
      if (!group) {
        group = el('optgroup', { attrs: { label: info.group } });
        groups.set(info.group, group);
        add.append(group);
      }
      group.append(el('option', { text: `${info.label}${mapped.has(info.path) ? ' (mapped)' : ''}`, attrs: { value: info.path } }));
    }
  }
  add.addEventListener('pointerdown', fillAdd);
  add.addEventListener('focus', fillAdd);
  add.addEventListener('change', () => {
    if (add.value) start(add.value);
    add.value = '';
  });
  fillAdd();

  // ---- the list ---------------------------------------------------------------------
  function build() {
    const mappings = [...learn.mappings].sort(order);
    rows = new Map();
    if (!mappings.length) {
      list.replaceChildren(el('p', { class: 'library-empty', text: 'No controls mapped yet. Pick a value below, or right-click any knob and choose MIDI learn, then move a knob or fader on your controller.' }));
      return;
    }
    list.replaceChildren(
      el('div', { class: 'mapping-row mapping-head' }, el('span', { text: 'Control' }), el('span', { text: 'Drives' }), el('span', { text: 'Value' })),
      ...mappings.map(([key, path]) => {
        const target = name(path);
        const value = el('span', { class: 'mapping-value' });
        const relearning = learn.learning === path;
        const row = el(
          'div',
          { class: `mapping-row${target ? '' : ' missing'}${relearning ? ' learning' : ''}` },
          el('span', { class: 'mapping-cc', text: ccName(key) }),
          el('span', { class: 'mapping-target', text: target ?? path, title: target ? path : `${path}: not in this song (kept for songs that have it)` }),
          value,
          el('button', {
            class: 'tool text',
            text: relearning ? 'Cancel' : 'Learn',
            title: relearning ? 'Stop waiting for a control' : 'Move another control to drive this instead',
            attrs: target ? {} : { disabled: true },
            on: { click: () => (relearning ? learn.learn(null) : start(path)) },
          }),
          el('button', {
            class: 'remove',
            text: '×',
            title: `Forget ${ccName(key)}`,
            attrs: { 'aria-label': `Forget ${ccName(key)}` },
            on: { click: () => learn.forget(path) },
          }),
        );
        rows.set(key, { row, value, path });
        return row;
      }),
    );
  }

  function values() {
    for (const { value, path } of rows.values()) {
      const info = paramInfo(store.song, path);
      if (!info) {
        value.textContent = '—';
        continue;
      }
      const v = info.read(store.song);
      value.textContent = Number.isNaN(v) ? 'synced' : info.format(v);
    }
  }

  let flashed: { key: string; timer: number } | null = null;
  function render() {
    const next = JSON.stringify([learn.mappings, learn.learning, learn.mappings.map(([, p]) => name(p))]);
    if (next !== shape) {
      shape = next;
      build();
    }
    values();

    // The control being learned, when it isn't one already in the list
    const waiting = learn.learning && !learn.mappingFor(learn.learning) ? learn.learning : null;
    learning.hidden = !waiting;
    if (waiting) {
      learning.replaceChildren(
        el('span', { text: `Move a knob or fader on your controller for ${name(waiting) ?? waiting}…` }),
        el('button', { class: 'tool text', text: 'Cancel', on: { click: () => learn.learn(null) } }),
      );
    }

    // Light up the row of the control that just moved
    const last = learn.last?.key;
    if (last && rows.has(last)) {
      if (flashed) {
        clearTimeout(flashed.timer);
        if (flashed.key !== last) rows.get(flashed.key)?.row.classList.remove('active');
      }
      rows.get(last)!.row.classList.add('active');
      flashed = { key: last, timer: window.setTimeout(() => rows.get(last)?.row.classList.remove('active'), 300) };
    }

    const names = live.devices.join(', ');
    status.replaceChildren(
      live.midi === 'on'
        ? names
          ? `Listening to ${names}. Mappings are kept in this browser, for every song.`
          : 'No MIDI inputs: plug a controller in.'
        : live.midi === 'denied'
          ? 'Chrome was not allowed to use MIDI devices: allow it in the site settings.'
          : live.midi === 'unsupported'
            ? 'This browser has no Web MIDI.'
            : 'MIDI isn’t connected. ',
      live.midi === 'off' || live.midi === 'denied'
        ? el('button', { class: 'tool text', text: 'Connect', attrs: { type: 'button' }, on: { click: () => void live.connectMidi(true) } })
        : '',
    );
    clearAll.disabled = !learn.mappings.length;
  }

  const clearAll = el('button', {
    class: 'left',
    text: 'Forget all',
    attrs: { type: 'button' },
    on: {
      click: () => {
        if (confirm(`Forget all ${learn.mappings.length} MIDI mappings? This can’t be undone.`)) learn.clear();
      },
    },
  });

  const dialog = el(
    'dialog',
    { class: 'dialog midi-mappings', attrs: { 'aria-label': 'MIDI mappings' } },
    el('h2', { text: 'MIDI mappings' }),
    status,
    list,
    learning,
    el('div', { class: 'mapping-footer' }, add),
    el('form', { attrs: { method: 'dialog' } }, clearAll, el('button', { text: 'Close', attrs: { autofocus: true } })),
  );
  // Escape while waiting for a control stops waiting, rather than closing
  dialog.addEventListener('cancel', e => {
    if (!learn.learning) return;
    e.preventDefault();
    learn.learn(null);
  });
  const unsubscribe = [learn.onChange(render), store.subscribe(values), live.onChange(render)];
  dialog.addEventListener('close', () => {
    for (const u of unsubscribe) u();
    if (learn.learning) learn.learn(null);
  });
  modal(dialog);
  render();
}
