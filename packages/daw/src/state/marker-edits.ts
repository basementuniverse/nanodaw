import type { Marker, Song, Tick } from '@basementuniverse/song-runtime';

// Markers name places in the song, such as the start of a section; a game
// jumps to them by name (`player.jump('Chorus')`), so names are kept unique.
// The song's markers stay sorted by tick, and edits name one by its index.

function withMarkers(song: Song, markers: Marker[]): Song {
  const sorted = [...markers].sort((a, b) => a.tick - b.tick);
  const { markers: _, ...rest } = song;
  return sorted.length ? { ...rest, markers: sorted } : rest;
}

/** A name no other marker has: the name itself, or with a number after it */
export function freeMarkerName(song: Song, base: string, except?: number): string {
  const taken = new Set((song.markers ?? []).filter((_, i) => i !== except).map(m => m.name));
  if (!taken.has(base)) return base;
  const stem = base.replace(/\s+\d+$/, '');
  for (let n = 2; ; n++) if (!taken.has(`${stem} ${n}`)) return `${stem} ${n}`;
}

/** A name for a new marker: "Section A", "Section B"… */
export function nextMarkerName(song: Song): string {
  const taken = new Set((song.markers ?? []).map(m => m.name));
  for (let i = 0; i < 26; i++) {
    const name = `Section ${String.fromCharCode(65 + i)}`;
    if (!taken.has(name)) return name;
  }
  return freeMarkerName(song, 'Section');
}

/** Add a marker; returns the song and the new marker's index */
export function addMarker(song: Song, tick: Tick, name = nextMarkerName(song)): { song: Song; index: number } {
  const marker = { tick: Math.max(0, Math.round(tick)), name: freeMarkerName(song, name.trim() || 'Marker') };
  const next = withMarkers(song, [...(song.markers ?? []), marker]);
  return { song: next, index: next.markers!.indexOf(marker) };
}

export function renameMarker(song: Song, index: number, name: string): Song {
  const markers = song.markers ?? [];
  if (!markers[index] || !name.trim()) return song;
  const unique = freeMarkerName(song, name.trim(), index);
  return withMarkers(song, markers.map((m, i) => (i === index ? { ...m, name: unique } : m)));
}

/** Move a marker; returns the song and the marker's index once sorted */
export function moveMarker(song: Song, index: number, tick: Tick): { song: Song; index: number } {
  const markers = song.markers ?? [];
  const marker = markers[index];
  if (!marker) return { song, index };
  const moved = { ...marker, tick: Math.max(0, Math.round(tick)) };
  const next = withMarkers(song, markers.map((m, i) => (i === index ? moved : m)));
  return { song: next, index: next.markers!.indexOf(moved) };
}

export function deleteMarker(song: Song, index: number): Song {
  return withMarkers(song, (song.markers ?? []).filter((_, i) => i !== index));
}
