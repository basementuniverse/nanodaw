import { pickFile, saveTextFile } from '../state/files';
import {
  libraryPatches,
  loadPatchFile,
  patchFile,
  patchFileName,
  readPatchFile,
  removeFromLibrary,
  saveToLibrary,
  stringifyPatchFile,
  type PatchFile,
} from '../state/patch-files';
import type { Store } from '../state/store';
import { modal, showError, toast } from './dialogs';
import { el } from './dom';

// Saving and loading patches: to and from .patch.json files, and "My
// patches", the library kept in this browser (see state/patch-files.ts).

const TYPE_NAMES = { subtractive: 'Subtractive', fm: 'FM', wavetable: 'Wavetable' };

const TYPES = [{ description: 'Patch', accept: { 'application/json': ['.patch.json', '.json'] } }];

const selectedTrack = (store: Store) => store.song.tracks.find(t => t.id === store.view.selected) ?? null;

/** Give the selected track a patch from a file or the library */
export function givePatch(store: Store, file: PatchFile, label = 'Load patch') {
  const track = selectedTrack(store);
  if (!track) throw new Error('Select a track to load the patch into');
  store.edit(label, s => loadPatchFile(s, file, track.id));
}

/** Read a .patch.json file into the selected track */
export async function loadPatchFromFile(store: Store, file: File) {
  const read = readPatchFile(JSON.parse(await file.text()));
  givePatch(store, read);
  toast(`Loaded “${read.name}”`);
}

export async function pickPatchFile(): Promise<PatchFile | null> {
  const file = await pickFile('.json,application/json');
  return file ? readPatchFile(JSON.parse(await file.text())) : null;
}

export async function savePatchToFile(file: PatchFile): Promise<boolean> {
  return saveTextFile(stringifyPatchFile(file), patchFileName(file), TYPES);
}

/** Save a song's patch to the library; asks before replacing one of the same name */
export function savePatchToLibrary(store: Store, name: string): boolean {
  const file = patchFile(store.song, name);
  if (!file) return false;
  if (libraryPatches().some(f => f.name === name) && !confirm(`Replace “${name}” in My patches?`)) return false;
  saveToLibrary(file);
  toast(`Saved “${name}” to My patches`);
  return true;
}

const describe = (file: PatchFile) =>
  file.patch.type === 'stack' ? `Stack of ${file.patch.zones.length} zone${file.patch.zones.length === 1 ? '' : 's'}` : TYPE_NAMES[file.patch.type];

/** My patches, in a modal: load one into the selected track, save it to a file, or delete it */
export function showPatchLibrary(store: Store) {
  document.querySelector('dialog.patch-library')?.remove();
  const list = el('div', { class: 'library-list' });

  function render() {
    const files = libraryPatches();
    const track = selectedTrack(store);
    list.replaceChildren(
      ...(files.length
        ? files.map(file =>
            el(
              'div',
              { class: 'library-row' },
              el('span', { class: 'library-name', text: file.name }),
              el('span', { class: 'library-type', text: describe(file) }),
              el('button', {
                class: 'tool text',
                text: 'Load',
                title: track ? `Play this patch on “${track.name}”` : 'Select a track first',
                attrs: track ? {} : { disabled: true },
                on: { click: () => run(() => givePatch(store, file)) },
              }),
              el('button', { class: 'tool text', text: 'Save to file…', on: { click: () => run(() => savePatchToFile(file)) } }),
              el('button', {
                class: 'remove',
                text: '×',
                title: 'Delete from My patches',
                attrs: { 'aria-label': `Delete ${file.name}` },
                on: {
                  click: () => {
                    if (!confirm(`Delete “${file.name}” from My patches? This can’t be undone.`)) return;
                    removeFromLibrary(file.name);
                    render();
                  },
                },
              }),
            ),
          )
        : [el('p', { class: 'library-empty', text: 'Nothing here yet. In the Patch tab, Save ▾ → Save to My patches keeps a patch here, for any song.' })]),
    );
  }

  async function run(task: () => unknown) {
    try {
      await task();
      render();
    } catch (e) {
      showError('Couldn’t do that', e);
    }
  }

  const add = el('button', {
    class: 'left',
    text: 'Add from a file…',
    attrs: { type: 'button' },
    on: {
      click: () =>
        run(async () => {
          const file = await pickPatchFile();
          if (!file) return;
          if (libraryPatches().some(f => f.name === file.name) && !confirm(`Replace “${file.name}” in My patches?`)) return;
          saveToLibrary(file);
        }),
    },
  });
  const dialog = el(
    'dialog',
    { class: 'dialog patch-library', attrs: { 'aria-label': 'My patches' } },
    el('h2', { text: 'My patches' }),
    el('p', { class: 'dialog-note', text: 'Kept in this browser, for every song. Load gives a patch to the selected track.' }),
    list,
    el('form', { attrs: { method: 'dialog' } }, add, el('button', { text: 'Close', attrs: { autofocus: true } })),
  );
  modal(dialog);
  render();
}
