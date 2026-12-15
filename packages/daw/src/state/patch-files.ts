import { parseSong, SongError, type AnyPatch, type Patch, type Song } from '@basementuniverse/song-runtime';
import { addPatch, freePatchName, newSong, updateTrack } from './edits';

// Patches on their own, outside a song: saved to a .patch.json file, or to
// "My patches", a library kept in this browser. A stack's zones play other
// patches by name, so a stack's file carries those patches too, and loading
// it adds them alongside.

const FORMAT = 'minidaw-patch';
const LIBRARY_KEY = 'minidaw.patches';

export interface PatchFile {
  format: typeof FORMAT;
  version: 1;
  name: string;
  patch: AnyPatch;
  /** A stack's zone patches, by the names its zones use */
  zones?: Record<string, Patch>;
}

/** A song's patch as a patch file; null if there's no such patch */
export function patchFile(song: Song, name: string): PatchFile | null {
  const patch = song.patches[name];
  if (!patch) return null;
  const file: PatchFile = { format: FORMAT, version: 1, name, patch: structuredClone(patch) };
  if (patch.type === 'stack') {
    const zones: Record<string, Patch> = {};
    for (const zone of patch.zones) {
      const p = song.patches[zone.patch];
      if (p && p.type !== 'stack') zones[zone.patch] = structuredClone(p);
    }
    file.zones = zones;
  }
  return file;
}

/** Check a patch file (parsed JSON): throws if it isn't one, or its patch has problems */
export function readPatchFile(data: unknown): PatchFile {
  const file = (data ?? {}) as Partial<PatchFile>;
  if (typeof file !== 'object' || file.format !== FORMAT || typeof file.patch !== 'object') throw new Error('This isn’t a patch file');
  if (file.version !== 1) throw new Error(`This patch file is format version ${String(file.version)}; this DAW reads version 1`);
  const name = typeof file.name === 'string' && file.name.trim() ? file.name.trim() : 'patch';
  const zones = file.patch.type === 'stack' && file.zones && typeof file.zones === 'object' ? file.zones : undefined;
  // Checked as a song is: in a song of its own, played by its one track
  const probe = newSong();
  let song: Song;
  try {
    song = parseSong({ ...probe, patches: { ...zones, [name]: file.patch }, tracks: [{ ...probe.tracks[0], patch: name }] });
  } catch (e) {
    if (!(e instanceof SongError)) throw e;
    throw new Error(`This patch has problems:\n${e.problems.map(p => `${p.path.replace(/^patches\./, '')}: ${p.message}`).join('\n')}`);
  }
  return { format: FORMAT, version: 1, name, patch: song.patches[name], ...(zones ? { zones } : {}) };
}

/** The file's text: numbers lists (wavetable frames, ranges) on one line */
export function stringifyPatchFile(file: PatchFile): string {
  return `${JSON.stringify(file, null, 2).replace(/\[\s*(-?[\d.e+-]+(?:,\s*-?[\d.e+-]+)*)\s*\]/g, (_, inner: string) => `[${inner.split(/,\s*/).join(', ')}]`)}\n`;
}

export function patchFileName(file: PatchFile): string {
  return `${file.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'patch'}.patch.json`;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Add a patch file's patch to the song and give it to a track. A patch the
 * song already has (same name, same settings) is used rather than copied;
 * otherwise a taken name gets a number ("lead 2").
 */
export function loadPatchFile(song: Song, file: PatchFile, trackId: string): Song {
  let next = song;
  const renamed: Record<string, string> = {};
  for (const [zoneName, patch] of Object.entries(file.zones ?? {})) {
    if (same(next.patches[zoneName], patch)) continue;
    const name = freePatchName(next, zoneName);
    renamed[zoneName] = name;
    next = addPatch(next, name, structuredClone(patch));
  }
  let patch = structuredClone(file.patch);
  if (patch.type === 'stack') patch = { ...patch, zones: patch.zones.map(z => ({ ...z, patch: renamed[z.patch] ?? z.patch })) };
  if (same(next.patches[file.name], patch)) return updateTrack(next, trackId, { patch: file.name });
  return addPatch(next, freePatchName(next, file.name), patch, trackId);
}

// ---- my patches: the library in this browser ---------------------------------------

export function libraryPatches(): PatchFile[] {
  let saved: unknown;
  try {
    saved = JSON.parse(localStorage.getItem(LIBRARY_KEY) ?? '[]');
  } catch {
    return [];
  }
  if (!Array.isArray(saved)) return [];
  const files: PatchFile[] = [];
  for (const entry of saved) {
    try {
      files.push(readPatchFile(entry));
    } catch {
      // A broken entry is left out
    }
  }
  return files.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
}

function storeLibrary(files: PatchFile[]) {
  localStorage.setItem(LIBRARY_KEY, JSON.stringify(files));
}

/** Add to the library, replacing one of the same name */
export function saveToLibrary(file: PatchFile) {
  storeLibrary([...libraryPatches().filter(f => f.name !== file.name), file]);
}

export function removeFromLibrary(name: string) {
  storeLibrary(libraryPatches().filter(f => f.name !== name));
}

export function renameInLibrary(from: string, to: string) {
  storeLibrary(libraryPatches().flatMap(f => (f.name === to && from !== to ? [] : f.name === from ? [{ ...f, name: to }] : [f])));
}
