import { parseSong, stringifySong, type Song } from '@basementuniverse/song-runtime';
import type { FileInfo, Store, View } from './store';

// Opening and saving songs. Chrome's File System Access API lets Save write
// back to the file that was opened; elsewhere it falls back to upload and
// download. The open song is also kept in localStorage, so a reload or a
// crash loses nothing.

// The File System Access API isn't in TypeScript's DOM types yet
interface PickerOptions {
  suggestedName?: string;
  types?: { description: string; accept: Record<string, string[]> }[];
}
interface FsWindow {
  showOpenFilePicker?(options?: PickerOptions): Promise<FileSystemFileHandle[]>;
  showSaveFilePicker?(options?: PickerOptions): Promise<FileSystemFileHandle>;
}
interface PermissionHandle {
  queryPermission?(options: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission?(options: { mode: 'readwrite' }): Promise<PermissionState>;
}

const fs = window as unknown as FsWindow;
const TYPES = [{ description: 'Song', accept: { 'application/json': ['.json'] } }];
const SESSION_KEY = 'minidaw.session';

/** Songs in the repo's songs/ folder, for the Demo menu (empty in a build without them) */
export const DEMO_SONGS: Record<string, string> = Object.fromEntries(
  Object.entries(
    import.meta.glob('../../../../songs/*.song.json', { query: '?url', import: 'default', eager: true }) as Record<string, string>,
  ).map(([path, url]) => [path.split('/').pop()!.replace('.song.json', ''), url]),
);

export function fileNameFor(song: Song): string {
  const slug = song.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'song';
  return `${slug}.song.json`;
}

/** Parse and check a song; throws with every problem listed */
export function readSong(text: string): Song {
  return parseSong(JSON.parse(text));
}

export async function openSong(store: Store): Promise<boolean> {
  if (fs.showOpenFilePicker) {
    let handle: FileSystemFileHandle;
    try {
      [handle] = await fs.showOpenFilePicker({ types: TYPES });
    } catch {
      return false; // Cancelled
    }
    const file = await handle.getFile();
    store.load(readSong(await file.text()), { name: file.name, handle });
    void rememberHandle(handle);
    return true;
  }
  const file = await pickFile();
  if (!file) return false;
  store.load(readSong(await file.text()), { name: file.name });
  return true;
}

export async function openFile(store: Store, file: File) {
  store.load(readSong(await file.text()), { name: file.name });
  void rememberHandle(null);
}

export async function openDemo(store: Store, name: string) {
  const text = await (await fetch(DEMO_SONGS[name])).text();
  store.load(readSong(text), { name: `${name}.song.json` });
  void rememberHandle(null);
}

/** Save to the open file, or ask where (`as`, or there is no file yet) */
export async function saveSong(store: Store, options: { as?: boolean } = {}): Promise<boolean> {
  const text = stringifySong(store.song);
  let handle = options.as ? undefined : store.file?.handle;
  if (!handle && fs.showSaveFilePicker) {
    try {
      handle = await fs.showSaveFilePicker({ suggestedName: store.file?.name ?? fileNameFor(store.song), types: TYPES });
    } catch {
      return false; // Cancelled
    }
  }
  if (!handle) {
    download(text, store.file?.name ?? fileNameFor(store.song));
    store.saved({ name: store.file?.name ?? fileNameFor(store.song) });
    return true;
  }
  const permissions = handle as unknown as PermissionHandle;
  if ((await permissions.queryPermission?.({ mode: 'readwrite' })) === 'prompt') {
    if ((await permissions.requestPermission?.({ mode: 'readwrite' })) !== 'granted') return false;
  }
  const writable = await handle.createWritable();
  await writable.write(text);
  await writable.close();
  store.saved({ name: handle.name, handle });
  void rememberHandle(handle);
  return true;
}

/** Download a copy, leaving the open file as it is */
export function downloadSong(store: Store) {
  download(stringifySong(store.song), store.file?.name ?? fileNameFor(store.song));
}

/** Save text to a file the user picks (or download it where the browser can't ask); false if cancelled */
export async function saveTextFile(text: string, suggestedName: string, types = TYPES): Promise<boolean> {
  if (!fs.showSaveFilePicker) {
    download(text, suggestedName);
    return true;
  }
  let handle: FileSystemFileHandle;
  try {
    handle = await fs.showSaveFilePicker({ suggestedName, types });
  } catch {
    return false; // Cancelled
  }
  const writable = await handle.createWritable();
  await writable.write(text);
  await writable.close();
  return true;
}

function download(text: string, name: string) {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function pickFile(accept = '.json,application/json'): Promise<File | null> {
  return new Promise(resolve => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

// ---- the session: autosave and restore ----------------------------------------

interface Session {
  song: Song;
  file: string | null;
  dirty: boolean;
  view: Partial<View>;
}

export function saveSession(store: Store) {
  const session: Session = { song: store.song, file: store.file?.name ?? null, dirty: store.dirty, view: { ...store.view, notes: undefined } };
  try {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } catch {
    // Over quota: the session just isn't kept
  }
}

/** Restore the last session into the store; false if there isn't one */
export async function restoreSession(store: Store): Promise<boolean> {
  const text = localStorage.getItem(SESSION_KEY);
  if (!text) return false;
  try {
    const session = JSON.parse(text) as Session;
    const song = parseSong(session.song);
    const handle = await recallHandle();
    const file: FileInfo | null = session.file ? { name: session.file, ...(handle?.name === session.file ? { handle } : {}) } : null;
    store.load(song, file, session.view);
    store.dirty = session.dirty;
    return true;
  } catch {
    return false;
  }
}

// File handles survive a reload in IndexedDB (not in localStorage)

function db(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open('minidaw', 1);
    request.onupgradeneeded = () => request.result.createObjectStore('handles');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function rememberHandle(handle: FileSystemFileHandle | null) {
  try {
    const tx = (await db()).transaction('handles', 'readwrite');
    if (handle) tx.objectStore('handles').put(handle, 'song');
    else tx.objectStore('handles').delete('song');
  } catch {
    // No IndexedDB: Save asks where next time
  }
}

async function recallHandle(): Promise<FileSystemFileHandle | null> {
  try {
    const request = (await db()).transaction('handles').objectStore('handles').get('song');
    return await new Promise(resolve => {
      request.onsuccess = () => resolve((request.result as FileSystemFileHandle) ?? null);
      request.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}
