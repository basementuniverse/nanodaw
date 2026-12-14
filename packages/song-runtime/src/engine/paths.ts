import type { AnyPatch, Duration, Patch, Rate, Song, Track } from '../format/types';
import { fxValues } from '../fx';
import { controlValues, noteValues } from '../synth/instrument';
import { zonePatches } from '../synth/stack';

// Every value in a song that can change while it plays, by the path the
// runtime knows it by. Automation, macros and `SongPlayer.update` all go
// through these paths.

/** The names of every patch the song plays: tracks' patches, and the patches their stacks play */
export function usedPatches(song: Song): Set<string> {
  const used = new Set<string>();
  for (const track of song.tracks) {
    used.add(track.patch);
    const patch = song.patches[track.patch];
    if (patch?.type === 'stack') for (const zone of patch.zones) used.add(zone.patch);
  }
  return used;
}

/** A track's patch, if it has one */
export function trackPatch(song: Song, track: Track): AnyPatch | undefined {
  return song.patches[track.patch];
}

/** Every value `update` can change in place, by its param path, with the song's value */
export function liveValues(song: Song): [path: string, value: number | Duration | Rate][] {
  const values: [string, number | Duration | Rate][] = [];
  for (const track of song.tracks) {
    values.push([`${track.id}.gain`, track.gain ?? 1], [`${track.id}.pan`, track.pan ?? 0]);
    const patch = trackPatch(song, track);
    if (!patch) continue;
    if (patch.type === 'stack') {
      for (const { zone, patch: zonePatch } of zonePatches(patch, song.patches)) {
        const at = `${track.id}.${zone.id}`;
        values.push([`${at}.gain`, zone.gain ?? 1], [`${at}.pan`, zone.pan ?? 0]);
        for (const [name, value] of synthValues(zonePatch)) values.push([`${at}.${name}`, value]);
      }
    } else for (const [name, value] of synthValues(patch)) values.push([`${track.id}.${name}`, value]);
  }
  for (const [id, def] of Object.entries(song.nodes)) for (const [name, value] of fxValues(def)) values.push([`${id}.${name}`, value]);
  for (const [from, to, level] of song.edges) values.push([`${from}>${to}`, level ?? 1]);
  values.push(['master.gain', song.master?.gain ?? 1]);
  for (const macro of song.macros ?? []) values.push([`macro.${macro.id}`, macro.value]);
  return values;
}

/** A synth patch's values: the ones that move sounding notes, then the ones each note reads as it starts */
function synthValues(patch: Patch): [string, number | Rate][] {
  return [...controlValues(patch), ...noteValues(patch)];
}

/** Every live value's path */
export function livePaths(song: Song): Set<string> {
  return new Set(liveValues(song).map(([path]) => path));
}
