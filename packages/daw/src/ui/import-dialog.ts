import { barBeatAt, barToTick, type Song } from '@basementuniverse/song-runtime';
import { parseMidi, type MidiFile } from '../import/midi-file';
import { addParts, importSong, partsOf, STARTER_NAMES, suggestTitle, type ImportPart, type PartChoice } from '../import/midi-import';
import type { Store } from '../state/store';
import { keyName } from '../view/grid';
import { showError } from './dialogs';
import { el } from './dom';

/**
 * Import a MIDI file: show its parts, and let the user pick which to keep,
 * what to call them and which patch each plays; then make a new song from
 * them, or add them to this one at a bar.
 */
export async function importMidi(store: Store, file: File, confirmDiscard: () => boolean) {
  let midi: MidiFile;
  try {
    midi = parseMidi(await file.arrayBuffer());
  } catch (e) {
    showError(`Couldn’t read ${file.name}`, e);
    return;
  }
  const parts = partsOf(midi);
  if (!parts.length) {
    showError(`Couldn’t import ${file.name}`, 'This MIDI file has no notes.');
    return;
  }
  showImportDialog(store, midi, parts, file.name, confirmDiscard);
}

function showImportDialog(store: Store, midi: MidiFile, parts: ImportPart[], fileName: string, confirmDiscard: () => boolean) {
  const song = store.song;
  const choices: Record<string, PartChoice> = Object.fromEntries(parts.map(p => [p.id, { keep: !p.drums, name: p.name, patch: p.patch }]));

  // ---- summary ------------------------------------------------------------------
  const bpms = midi.tempo.map(([, bpm]) => bpm);
  const low = Math.min(...bpms);
  const high = Math.max(...bpms);
  const meter = midi.meter.map(([, b, u]) => `${b}/${u}`).filter((m, i, all) => all.indexOf(m) === i);
  const seconds = secondsOf(midi);
  const summary = el('p', {
    class: 'import-summary',
    text: [
      `${parts.length} part${parts.length === 1 ? '' : 's'}`,
      meter.join(', '),
      low === high ? `${fmt(low)} bpm` : `${fmt(low)}–${fmt(high)} bpm (${midi.tempo.length} tempo changes)`,
      `${Math.floor(seconds / 60)}:${String(Math.round(seconds % 60)).padStart(2, '0')}`,
    ].join(' · '),
  });

  // ---- where it goes, and the tempo ------------------------------------------------
  const title = el('input', { class: 'import-title', attrs: { value: suggestTitle(midi, fileName), spellcheck: 'false' } }) as HTMLInputElement;
  const radio = (group: string, value: string, checked: boolean) =>
    el('input', { attrs: { type: 'radio', name: group, value, ...(checked ? { checked: true } : {}) } }) as HTMLInputElement;

  const toNew = radio('target', 'new', true);
  const toSong = radio('target', 'add', false);
  const cursorBar = barBeatAt(store.view.cursor, song.ppq, song.meter).bar + 1;
  const atBar = el('input', { class: 'import-bar', attrs: { type: 'number', min: '1', value: String(cursorBar) } }) as HTMLInputElement;

  const fileTempo = radio('tempo', 'file', true);
  const fixedTempo = radio('tempo', 'fixed', false);
  const bpm = el('input', { class: 'import-bpm', attrs: { type: 'number', min: '20', max: '400', step: '1', value: String(Math.round(bpms[0])) } }) as HTMLInputElement;
  for (const type of ['focus', 'input']) {
    bpm.addEventListener(type, () => (fixedTempo.checked = true));
    atBar.addEventListener(type, () => {
      toSong.checked = true;
      syncTarget();
    });
  }

  const tempoRow = el(
    'div',
    { class: 'import-row' },
    el('span', { class: 'import-label', text: 'Tempo' }),
    el('label', {}, fileTempo, midi.tempo.length > 1 ? ' The file’s tempo map' : ` ${fmt(bpms[0])} bpm, from the file`),
    el('label', {}, fixedTempo, ' One tempo: ', bpm, ' bpm'),
  );
  const titleRow = el('div', { class: 'import-row' }, el('span', { class: 'import-label', text: 'Title' }), title);
  const syncTarget = () => {
    const adding = toSong.checked;
    titleRow.hidden = adding;
    tempoRow.hidden = adding;
    renderParts();
  };
  toNew.addEventListener('change', syncTarget);
  toSong.addEventListener('change', syncTarget);

  // ---- parts ----------------------------------------------------------------------
  const table = el('div', { class: 'import-parts' });
  function renderParts() {
    table.replaceChildren(
      el(
        'div',
        { class: 'import-part head' },
        el('span', { text: '' }),
        el('span', { text: 'Name' }),
        el('span', { text: 'Instrument' }),
        el('span', { text: 'Range' }),
        el('span', { text: 'Notes' }),
        el('span', { text: 'Patch' }),
      ),
    );
    // In a new song, the starter patches; added to this song, its own patches first
    const patchNames = toSong.checked ? [...Object.keys(song.patches), ...STARTER_NAMES.filter(n => !song.patches[n])] : STARTER_NAMES;
    for (const part of parts) {
      const choice = choices[part.id];
      const keep = el('input', { attrs: { type: 'checkbox', ...(choice.keep ? { checked: true } : {}), 'aria-label': `Keep ${part.name}` } }) as HTMLInputElement;
      const name = el('input', { class: 'import-name', attrs: { value: choice.name, spellcheck: 'false' } }) as HTMLInputElement;
      const patch = el('select', { class: 'import-patch' }) as HTMLSelectElement;
      for (const n of patchNames) patch.append(el('option', { text: n, attrs: { value: n } }));
      if (!patchNames.includes(choice.patch)) choice.patch = patchNames[0];
      patch.value = choice.patch;
      const row = el(
        'div',
        { class: `import-part${choice.keep ? '' : ' off'}` },
        keep,
        name,
        el('span', { class: 'dim', text: part.instrument }),
        el('span', { class: 'mono dim', text: part.drums ? '' : `${keyName(part.low)}–${keyName(part.high)}` }),
        el('span', { class: 'mono dim', text: String(part.notes.length) }),
        patch,
      );
      keep.addEventListener('change', () => {
        choice.keep = keep.checked;
        row.classList.toggle('off', !keep.checked);
        updateButton();
      });
      name.addEventListener('input', () => (choice.name = name.value.trim() || part.name));
      patch.addEventListener('change', () => (choice.patch = patch.value));
      table.append(row);
    }
    updateButton();
  }

  // ---- buttons ----------------------------------------------------------------------
  const importButton = el('button', { class: 'primary', text: 'Import', attrs: { value: 'import' } }) as HTMLButtonElement;
  const cancel = el('button', { text: 'Cancel', attrs: { value: 'cancel', formnovalidate: true } });
  function updateButton() {
    const count = parts.filter(p => choices[p.id].keep).length;
    importButton.disabled = count === 0;
    importButton.textContent = count ? `Import ${count} part${count === 1 ? '' : 's'}` : 'Import';
  }

  const dialog = el(
    'dialog',
    { class: 'dialog import-dialog' },
    el('h2', { text: `Import ${fileName}` }),
    summary,
    el(
      'div',
      { class: 'import-row' },
      el('span', { class: 'import-label', text: 'Into' }),
      el('label', {}, toNew, ' A new song'),
      el('label', {}, toSong, ' This song, from bar ', atBar),
    ),
    titleRow,
    tempoRow,
    table,
    el('p', { class: 'import-note', text: 'Drum parts are left out at first: there’s no drum voice yet. You can change patches and trim bars after importing.' }),
    el('form', { attrs: { method: 'dialog' } }, cancel, importButton),
  );
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (dialog.returnValue !== 'import') return;
    try {
      if (toSong.checked) {
        const at = barToTick(Math.max(1, Math.round(Number(atBar.value) || 1)) - 1, song.ppq, song.meter);
        store.edit('Import MIDI parts', s => addParts(s, midi, parts, choices, at));
      } else {
        if (!confirmDiscard()) return;
        const tempo = fixedTempo.checked ? Math.max(20, Math.min(400, Number(bpm.value) || bpms[0])) : 'file';
        const next: Song = importSong(midi, parts, { title: title.value.trim() || 'Imported', tempo, parts: choices, fileName });
        store.load(next, null);
      }
    } catch (e) {
      showError('Couldn’t import that', e);
    }
  });
  document.body.append(dialog);
  renderParts();
  dialog.showModal();
}

const fmt = (bpm: number) => String(Math.round(bpm * 10) / 10);

/** The file's length in seconds, through its tempo map */
function secondsOf(midi: MidiFile): number {
  let seconds = 0;
  for (let i = 0; i < midi.tempo.length; i++) {
    const [tick, bpm] = midi.tempo[i];
    const next = Math.min(midi.end, midi.tempo[i + 1]?.[0] ?? midi.end);
    if (next > tick) seconds += ((next - tick) / midi.ppq) * (60 / bpm);
  }
  return seconds;
}
