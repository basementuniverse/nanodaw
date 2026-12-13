import { barBeatAt, songEnd, type Song, type Tick, type Track } from '@basementuniverse/song-runtime';
import { addTrack, deleteTrack, duplicateTrack } from '../state/edits';
import { addMarker } from '../state/marker-edits';
import type { Store } from '../state/store';
import { clearNotes, deleteTime, duplicateTime, flattenTempo, insertTime, keepTime, setSongEnd, setSongLoop } from '../state/time-edits';
import { formatPosition } from '../view/grid';
import type { MenuEntry } from './menu';

/** "bars 5–8", "bar 5", or "5.3.1 to 8.1.1" when the range doesn't fall on bar lines */
export function rangeLabel(song: Song, [from, to]: [Tick, Tick]): string {
  const a = barBeatAt(from, song.ppq, song.meter);
  const b = barBeatAt(to, song.ppq, song.meter);
  if (a.beat === 0 && a.tick === 0 && b.beat === 0 && b.tick === 0) {
    const first = a.bar + 1;
    const last = b.bar;
    return first === last ? `bar ${first}` : `bars ${first}–${last}`;
  }
  return `${formatPosition(from, song.ppq, song.meter)} to ${formatPosition(to, song.ppq, song.meter)}`;
}

/** "Insert 4 empty bars at bar 5", or the same in positions off the bar lines */
function insertLabel(song: Song, [from, to]: [Tick, Tick]): string {
  const a = barBeatAt(from, song.ppq, song.meter);
  const b = barBeatAt(to, song.ppq, song.meter);
  if (a.beat === 0 && a.tick === 0 && b.beat === 0 && b.tick === 0) {
    const bars = b.bar - a.bar;
    return `Insert ${bars} empty bar${bars === 1 ? '' : 's'} at bar ${a.bar + 1}`;
  }
  return `Insert empty time at ${formatPosition(from, song.ppq, song.meter)}`;
}

/** The range the edit menu acts on: the transport loop's locators */
export function editRange(store: Store): [Tick, Tick] | null {
  const loop = store.view.loop;
  return loop && loop[1] > loop[0] ? loop : null;
}

/** Duplicate the range, and move the locators onto the copy (so it can be repeated) */
export function duplicateRange(store: Store) {
  const range = editRange(store);
  if (!range) return;
  const [from, to] = range;
  store.edit(`Duplicate ${rangeLabel(store.song, range)}`, s => duplicateTime(s, from, to));
  store.setView({ loop: [to, to + (to - from)] });
}

/** Add an empty track after the selected one (or at the end), and select it */
export function newTrack(store: Store) {
  let id: string | null = null;
  store.edit('New track', s => {
    const result = addTrack(s, store.view.selected ?? undefined);
    id = result.id;
    return result.song;
  });
  if (id) store.setView({ selected: id });
}

/** Copy the selected track, and select the copy */
export function duplicateSelectedTrack(store: Store) {
  const track = store.song.tracks.find(t => t.id === store.view.selected);
  if (!track) return;
  let id: string | null = null;
  store.edit(`Duplicate ${track.name}`, s => {
    const result = duplicateTrack(s, track.id);
    id = result.id;
    return result.song;
  });
  if (id) store.setView({ selected: id });
}

/** The arrangement's Edit menu: edits to time between the locators, the song's loop and end, tracks */
/** Whether any of the track's notes start in [from, to) */
const notesIn = (track: Track, from: number, to: number) => track.notes.some(([tick]) => tick >= from && tick < to);

export function editMenuEntries(store: Store): MenuEntry[] {
  const song = store.song;
  const range = editRange(store);
  const entries: MenuEntry[] = [];
  const track = song.tracks.find(t => t.id === store.view.selected) ?? null;

  if (range) {
    const [from, to] = range;
    const label = rangeLabel(song, range);
    const length = to - from;
    entries.push(
      { heading: `Between the locators: ${label}` },
      {
        label: `Delete ${label}`,
        title: 'Remove these bars from every track and close the gap',
        run: () => store.edit(`Delete ${label}`, s => deleteTime(s, from, to)),
      },
      {
        label: insertLabel(song, range),
        title: 'Push everything from here on later, leaving silence as long as the range',
        run: () => store.edit('Insert time', s => insertTime(s, from, length)),
      },
      { label: `Duplicate ${label}`, shortcut: 'Ctrl+D', title: 'Insert a copy straight after', run: () => duplicateRange(store) },
      {
        label: `Keep only ${label}`,
        title: 'Cut everything else; these bars become the whole song',
        run: () => {
          store.edit(`Keep only ${label}`, s => keepTime(s, from, to));
          store.setView({ loop: [0, length], cursor: 0 });
        },
      },
      {
        label: `Clear notes in ${label}`,
        title: 'Remove the notes, keeping the time',
        disabled: !song.tracks.some(t => notesIn(t, from, to)),
        run: () => store.edit(`Clear ${label}`, s => clearNotes(s, from, to)),
      },
      ...(track
        ? [
            {
              label: `Clear ${track.name}’s notes in ${label}`,
              disabled: !notesIn(track, from, to),
              run: () => store.edit(`Clear ${label} in ${track.name}`, (s: Song) => clearNotes(s, from, to, [track.id])),
            },
          ]
        : []),
      { heading: 'The song (what the game plays)' },
      { label: `Loop ${label} in the game`, title: 'Set the song’s own loop', run: () => store.edit('Set the song loop', s => setSongLoop(s, [from, to])) },
      { label: `End the song at ${formatPosition(to, song.ppq, song.meter)}`, title: 'Where the song stops when it doesn’t loop', run: () => store.edit('Set the song end', s => setSongEnd(s, to)) },
    );
  } else {
    entries.push({ heading: 'Between the locators' }, { note: 'Drag in the ruler to choose bars: then delete, insert, duplicate or keep them.' }, { heading: 'The song (what the game plays)' });
  }
  if (song.loop) entries.push({ label: `Stop looping ${rangeLabel(song, song.loop)}`, run: () => store.edit('Clear the song loop', s => setSongLoop(s, null)) });
  if (song.end !== undefined) {
    const { end: _, ...open } = song;
    const natural = songEnd(open);
    if (natural !== song.end) entries.push({ label: 'End after the last note', run: () => store.edit('Clear the song end', s => setSongEnd(s, null)) });
  }
  const cursor = store.view.cursor;
  entries.push({
    label: `Add a marker at ${formatPosition(cursor, song.ppq, song.meter)}`,
    title: 'Name a place a game can jump to (right-click the ruler for more; double-click a marker to rename it)',
    run: () => store.edit('Add marker', s => addMarker(s, cursor).song),
  });
  if (song.tempo.length > 1) {
    const bpm = Math.round(song.tempo[0][1]);
    entries.push({
      label: `Use one tempo, ${bpm} bpm`,
      title: `Drop the ${song.tempo.length - 1} tempo changes; set the tempo in the transport afterwards`,
      run: () => store.edit('One tempo', s => flattenTempo(s, bpm)),
    });
  }
  entries.push(
    { heading: 'Tracks' },
    {
      label: track ? `New track after ${track.name}` : 'New track',
      title: 'An empty track playing the basic patch, routed like the track above it',
      run: () => newTrack(store),
    },
  );
  if (track) {
    entries.push(
      {
        label: `Duplicate ${track.name}`,
        shortcut: 'Ctrl+Shift+D',
        title: 'Copy its notes, settings, routing and automation into a new track playing the same patch',
        run: () => duplicateSelectedTrack(store),
      },
      {
        label: `Delete ${track.name}`,
        disabled: song.tracks.length < 2,
        title: song.tracks.length < 2 ? 'A song needs a track' : 'Delete this track, its notes and its routing',
        run: () => store.edit(`Delete ${track.name}`, s => deleteTrack(s, track.id)),
      },
    );
  }
  return entries;
}
