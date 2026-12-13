import type { Macro, MacroTarget, Song } from '@basementuniverse/song-runtime';

// Pure edits to macros: named controls (0 to 1) that each set several
// values over their own ranges. A value is set by one macro at most, and
// while it is, its own knob, lane and MIDI mapping are set aside.

/** The path of a macro's own value */
export const macroPath = (id: string) => `macro.${id}`;

/** The macro id in a macro's path, or null if the path isn't a macro's */
export function macroIdOf(path: string): string | null {
  return path.startsWith('macro.') ? path.slice('macro.'.length) : null;
}

export function macroName(macro: Macro): string {
  return macro.name ?? macro.id;
}

/** "m1", "m2", ...: a macro id not used yet */
export function freeMacroId(song: Song): string {
  const taken = new Set((song.macros ?? []).map(m => m.id));
  for (let i = 1; ; i++) if (!taken.has(`m${i}`)) return `m${i}`;
}

/** "Macro 1", "Macro 2", ...: a name not used yet */
export function freeMacroName(song: Song): string {
  const taken = new Set((song.macros ?? []).map(macroName));
  for (let i = 1; ; i++) if (!taken.has(`Macro ${i}`)) return `Macro ${i}`;
}

/** The macro that sets a value, with its target, if any */
export function driverOf(song: Song, path: string): { macro: Macro; target: MacroTarget } | null {
  for (const macro of song.macros ?? []) {
    const target = macro.to.find(t => t[0] === path);
    if (target) return { macro, target };
  }
  return null;
}

/** Where a target's range puts it, with the macro at a value: what the runtime does */
export function mapTarget(target: MacroTarget, value: number): number {
  const [, min, max, curve] = target;
  return curve === 'exp' ? min * Math.pow(max / min, value) : min + (max - min) * value;
}

/** The value a macro gives a param now, or null if no macro sets it */
export function drivenValue(song: Song, path: string): number | null {
  const driver = driverOf(song, path);
  return driver ? mapTarget(driver.target, driver.macro.value) : null;
}

function setMacros(song: Song, macros: Macro[]): Song {
  const next = { ...song, macros };
  if (!macros.length) delete (next as Partial<Song>).macros;
  return next;
}

function updateMacro(song: Song, id: string, change: (macro: Macro) => Macro): Song {
  const macros = song.macros ?? [];
  const i = macros.findIndex(m => m.id === id);
  if (i < 0) return song;
  const next = change(macros[i]);
  if (next === macros[i]) return song;
  const copy = macros.slice();
  copy[i] = next;
  return setMacros(song, copy);
}

export function addMacro(song: Song, id: string, name: string, value = 0.5): Song {
  if ((song.macros ?? []).some(m => m.id === id)) return song;
  return setMacros(song, [...(song.macros ?? []), { id, name, value, to: [] }]);
}

/** Remove a macro and its automation lane; the values it set go back to their own settings */
export function removeMacro(song: Song, id: string): Song {
  const macros = song.macros ?? [];
  if (!macros.some(m => m.id === id)) return song;
  const next = setMacros(song, macros.filter(m => m.id !== id));
  const path = macroPath(id);
  if (!next.automation?.[path]) return next;
  const automation = { ...next.automation };
  delete automation[path];
  const out = { ...next, automation };
  if (!Object.keys(automation).length) delete (out as Partial<Song>).automation;
  return out;
}

export function renameMacro(song: Song, id: string, name: string): Song {
  const trimmed = name.trim();
  if (!trimmed) return song;
  return updateMacro(song, id, m => (macroName(m) === trimmed ? m : { ...m, name: trimmed }));
}

export function setMacroValue(song: Song, id: string, value: number): Song {
  const v = Math.min(1, Math.max(0, value));
  return updateMacro(song, id, m => (m.value === v ? m : { ...m, value: v }));
}

/** Move a macro in the list (its place in the strip) */
export function moveMacro(song: Song, id: string, by: number): Song {
  const macros = (song.macros ?? []).slice();
  const i = macros.findIndex(m => m.id === id);
  const j = i + by;
  if (i < 0 || j < 0 || j >= macros.length) return song;
  [macros[i], macros[j]] = [macros[j], macros[i]];
  return setMacros(song, macros);
}

/**
 * Let a macro set a value, over a range (both ends at `value` to start
 * with, so nothing changes until the range is edited). A value set by
 * another macro moves to this one. Returns the song unchanged for a macro's
 * own path.
 */
export function addTarget(song: Song, id: string, path: string, min: number, max: number, curve: 'lin' | 'exp' = 'lin'): Song {
  if (macroIdOf(path) !== null || !(song.macros ?? []).some(m => m.id === id)) return song;
  const target: MacroTarget = curve === 'exp' && min > 0 && max > 0 ? [path, min, max, 'exp'] : [path, min, max];
  const without = removeTarget(song, path);
  return updateMacro(without, id, m => ({ ...m, to: [...m.to, target] }));
}

/** Change a target's range or curve */
export function setTarget(song: Song, path: string, change: { min?: number; max?: number; curve?: 'lin' | 'exp' }): Song {
  const driver = driverOf(song, path);
  if (!driver) return song;
  const [, min0, max0, curve0] = driver.target;
  const min = change.min ?? min0;
  const max = change.max ?? max0;
  let curve = change.curve ?? curve0 ?? 'lin';
  // An exp range can't reach 0
  if (curve === 'exp' && (min <= 0 || max <= 0)) curve = 'lin';
  const target: MacroTarget = curve === 'exp' ? [path, min, max, 'exp'] : [path, min, max];
  if (target.every((v, i) => v === driver.target[i]) && target.length === driver.target.length) return song;
  return updateMacro(song, driver.macro.id, m => ({ ...m, to: m.to.map(t => (t[0] === path ? target : t)) }));
}

/** Stop a macro setting a value */
export function removeTarget(song: Song, path: string): Song {
  return withoutTargets(song, p => p === path);
}

/** Remove every target a test picks out: values that are going away with a track, an effect or a connection */
export function withoutTargets(song: Song, drop: (path: string) => boolean): Song {
  const macros = song.macros;
  if (!macros?.some(m => m.to.some(t => drop(t[0])))) return song;
  return setMacros(
    song,
    macros.map(m => (m.to.some(t => drop(t[0])) ? { ...m, to: m.to.filter(t => !drop(t[0])) } : m)),
  );
}

/** Rename target paths (a track's patch became a stack, and its values moved into a zone) */
export function moveTargets(song: Song, rename: (path: string) => string | null): Song {
  const macros = song.macros;
  if (!macros?.some(m => m.to.some(t => rename(t[0]) !== null))) return song;
  const move = (t: MacroTarget): MacroTarget => {
    const path = rename(t[0]);
    return path === null ? t : ([path, ...t.slice(1)] as MacroTarget);
  };
  return setMacros(
    song,
    macros.map(m => ({ ...m, to: m.to.map(move) })),
  );
}

/**
 * The routing node a target's value belongs to: a send's source, or the
 * first part of the path (a track, an effect, "master")
 */
export function targetNode(path: string): string {
  const send = path.indexOf('>');
  return send >= 0 ? path.slice(0, send) : path.split('.')[0];
}
