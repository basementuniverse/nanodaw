import { describe, expect, it } from 'vitest';
import type { SubtractivePatch } from '@basementuniverse/song-runtime';
import {
  addPatch,
  addTrack,
  BASIC_PATCH,
  deletePatch,
  duplicateTrack,
  freePatchName,
  newSong,
  renamePatch,
  setBpm,
  setGraphPositions,
  setIn,
  setMasterGain,
  setPatchValue,
  updateTrack,
} from '../src/state/edits';
import { Store, type Change } from '../src/state/store';

describe('Store', () => {
  it('undoes and redoes edits, sharing what did not change', () => {
    const store = new Store(newSong());
    const before = store.song;
    store.edit('Track level', s => updateTrack(s, 't1', { gain: 0.5 }));
    expect(store.song.tracks[0].gain).toBe(0.5);
    expect(store.song.nodes).toBe(before.nodes);
    expect(store.dirty).toBe(true);
    expect(store.undoLabel).toBe('Track level');
    store.undo();
    expect(store.song).toBe(before);
    expect(store.redoLabel).toBe('Track level');
    store.redo();
    expect(store.song.tracks[0].gain).toBe(0.5);
  });

  it('merges a run of edits with the same key into one step, until sealed', () => {
    const store = new Store(newSong());
    const before = store.song;
    for (const gain of [0.9, 0.8, 0.7]) store.edit('Track level', s => updateTrack(s, 't1', { gain }), { merge: 'gain:t1' });
    store.seal();
    store.edit('Track level', s => updateTrack(s, 't1', { gain: 0.6 }), { merge: 'gain:t1' });
    store.undo();
    expect(store.song.tracks[0].gain).toBe(0.7);
    store.undo();
    expect(store.song).toBe(before);
    expect(store.undoLabel).toBeNull();
  });

  it('ignores edits that change nothing, and a new edit clears redo', () => {
    const store = new Store(newSong());
    store.edit('Nothing', s => updateTrack(s, 't1', { gain: 1 }));
    expect(store.undoLabel).toBeNull();
    store.edit('Pan', s => updateTrack(s, 't1', { pan: 0.5 }));
    store.undo();
    store.edit('Mute', s => updateTrack(s, 't1', { mute: true }));
    expect(store.redoLabel).toBeNull();
  });

  it('tells listeners once per task, and keeps the selection pointing at a track', async () => {
    const store = new Store(newSong());
    const heard: Change[][] = [];
    store.subscribe(changes => heard.push([...changes].sort()));
    store.setView({ selected: 'gone', solo: ['gone', 't1'] });
    store.edit('Rename', s => updateTrack(s, 't1', { name: 'Lead' }));
    await Promise.resolve();
    expect(heard).toEqual([['history', 'song', 'view']]);
    expect(store.view.selected).toBe('t1');
    expect(store.view.solo).toEqual(['t1']);
  });

  it('starts fresh history when a song is loaded', () => {
    const store = new Store(newSong());
    store.edit('Pan', s => updateTrack(s, 't1', { pan: 0.5 }));
    store.load(newSong(), { name: 'x.song.json' });
    expect(store.undoLabel).toBeNull();
    expect(store.dirty).toBe(false);
  });
});

describe('edits', () => {
  it('leaves out values equal to the defaults', () => {
    const song = updateTrack(updateTrack(newSong(), 't1', { gain: 0.5, pan: 0.2 }), 't1', { gain: 1, pan: 0, mute: false });
    expect(song.tracks[0]).not.toHaveProperty('gain');
    expect(song.tracks[0]).not.toHaveProperty('pan');
    expect(song.tracks[0]).not.toHaveProperty('mute');
    expect(setMasterGain(setMasterGain(song, 0.5), 1).master).not.toHaveProperty('gain');
  });

  it('scales the whole tempo map, keeping ramps', () => {
    const song = { ...newSong(), tempo: [[0, 100], [1920, 120, 'lin']] as [number, number, 'lin'?][] };
    expect(setBpm(song as never, 50).tempo).toEqual([
      [0, 50],
      [1920, 60, 'lin'],
    ]);
  });

  it('keeps graph positions in song.ui alongside anything else there', () => {
    const song = setGraphPositions({ ...newSong(), ui: { other: 1 } }, { t1: [10, 20] });
    expect(song.ui).toEqual({ other: 1, graph: { t1: [10, 20] } });
  });
});

describe('patch edits', () => {
  const twoTracks = () => {
    const song = newSong();
    return { ...song, tracks: [song.tracks[0], { ...song.tracks[0], id: 't2', name: 'Two' }] };
  };

  it('copies only along the path, and deletes with undefined', () => {
    const value = { a: { b: 1, c: [1, 2, 3] }, d: { e: 2 } };
    const next = setIn(value, ['a', 'b'], 5);
    expect(next.a.b).toBe(5);
    expect(next.d).toBe(value.d);
    expect(next.a.c).toBe(value.a.c);
    expect(setIn(value, ['a', 'b'], 1)).toBe(value);
    expect(setIn(value, ['a', 'c', 1], undefined).a.c).toEqual([1, 3]);
    expect('b' in setIn(value, ['a', 'b'], undefined).a).toBe(false);
    expect(setIn(value, ['a', 'x'], undefined)).toBe(value);
  });

  it('sets a patch value, and ignores patches that do not exist', () => {
    const song = newSong();
    const name = song.tracks[0].patch;
    const next = setPatchValue(song, name, ['filter', 'cutoff'], 500);
    expect((next.patches[name] as SubtractivePatch).filter.cutoff).toBe(500);
    expect(next.tracks).toBe(song.tracks);
    expect(setPatchValue(song, 'nope', ['filter', 'cutoff'], 500)).toBe(song);
  });

  it('names new patches without clashing', () => {
    const song = addPatch(addPatch(newSong(), 'pad', BASIC_PATCH), 'pad 2', BASIC_PATCH);
    expect(freePatchName(song, 'lead')).toBe('lead');
    expect(freePatchName(song, 'pad')).toBe('pad 3');
    expect(freePatchName(song, 'pad 2')).toBe('pad 3');
  });

  it('adds a patch for a track, and renames one with every track that uses it', () => {
    const song = twoTracks();
    const old = song.tracks[0].patch;
    const added = addPatch(song, 'copy', BASIC_PATCH, 't2');
    expect(added.tracks[1].patch).toBe('copy');
    expect(added.tracks[0].patch).toBe(old);

    const renamed = renamePatch(song, old, 'warm');
    expect(renamed.tracks.map(t => t.patch)).toEqual(['warm', 'warm']);
    expect(Object.keys(renamed.patches)[0]).toBe('warm');
    expect(old in renamed.patches).toBe(false);
    // Not onto a name that's taken
    expect(renamePatch(added, old, 'copy')).toBe(added);
  });

  it('deletes only patches no track uses', () => {
    const song = addPatch(twoTracks(), 'spare', BASIC_PATCH);
    expect(deletePatch(song, song.tracks[0].patch)).toBe(song);
    expect('spare' in deletePatch(song, 'spare').patches).toBe(false);
  });
});

describe('adding tracks', () => {
  it('adds an empty track after another, routed like it, with names and ids that do not clash', () => {
    let song = newSong();
    song = { ...song, tracks: [...song.tracks, { id: 't2', name: 'Track 2', patch: 'basic', notes: [] }], edges: [...song.edges, ['t2', 'master']] };
    const { song: next, id } = addTrack(song, 't1');
    expect(id).toBe('t3');
    expect(next.tracks.map(t => t.id)).toEqual(['t1', 't3', 't2']);
    expect(next.tracks[1]).toEqual({ id: 't3', name: 'Track 3', patch: 'basic', notes: [] });
    expect(next.edges.filter(e => e[0] === 't3')).toEqual([
      ['t3', 'master'],
      ['t3', 'delay', 0.15],
      ['t3', 'reverb', 0.3],
    ]);
    expect(addTrack(song).song.tracks.at(-1)!.id).toBe('t3');
  });

  it('skips ids nodes use, and adds the basic patch if the song has none', () => {
    const song = { ...newSong(), patches: { lead: BASIC_PATCH }, nodes: { ...newSong().nodes, t2: { type: 'reverb' as const, decay: 2 } } };
    song.tracks = [{ ...song.tracks[0], patch: 'lead' }];
    const { song: next, id } = addTrack(song);
    expect(id).toBe('t3');
    expect(next.patches.basic).toBe(BASIC_PATCH);
    expect(next.tracks[1].patch).toBe('basic');
  });

  it('routes a track in an empty song to master, and puts it under its neighbour in the graph', () => {
    const song = setGraphPositions(newSong(), { t1: [10, 20] });
    expect(addTrack({ ...song, tracks: [], edges: [] }).song.edges).toEqual([['t1', 'master']]);
    expect((addTrack(song, 't1').song.ui as { graph: Record<string, number[]> }).graph.t2).toEqual([10, 96]);
  });

  it('duplicates a track with its notes, settings, routing, automation and macro targets', () => {
    const base = newSong();
    const song = {
      ...base,
      tracks: [{ ...base.tracks[0], name: 'Lead', gain: 0.5, layer: 'melody', notes: [[0, 240, 60, 100]] as [number, number, number, number][] }],
      automation: { 't1.filter.cutoff': [[0, 500]] as [number, number][], 't1>reverb': [[0, 0.2]] as [number, number][], 'reverb.mix': [[0, 1]] as [number, number][] },
      macros: [{ id: 'm1', value: 0.5, to: [['t1.gain', 0, 1] as [string, number, number]] }],
    };
    const { song: next, id } = duplicateTrack(song, 't1');
    expect(id).toBe('t1-2');
    const copy = next.tracks[1];
    expect(copy).toMatchObject({ id: 't1-2', name: 'Lead copy', gain: 0.5, layer: 'melody', patch: 'basic' });
    expect(copy.notes).toEqual(song.tracks[0].notes);
    expect(copy.notes[0]).not.toBe(song.tracks[0].notes[0]);
    expect(next.edges.slice(0, 2)).toEqual([
      ['t1', 'master'],
      ['t1-2', 'master'],
    ]);
    expect(next.edges.filter(e => e[0] === 't1-2')).toHaveLength(3);
    expect(Object.keys(next.automation!)).toEqual(['t1.filter.cutoff', 't1-2.filter.cutoff', 't1>reverb', 't1-2>reverb', 'reverb.mix']);
    expect(next.macros![0].to.map(t => t[0])).toEqual(['t1.gain', 't1-2.gain']);
    expect(duplicateTrack(next, 't1-2').song.tracks.map(t => [t.id, t.name])).toEqual([
      ['t1', 'Lead'],
      ['t1-2', 'Lead copy'],
      ['t1-3', 'Lead copy 2'],
    ]);
    expect(duplicateTrack({ ...song, tracks: [{ ...song.tracks[0], id: 'viola-1', name: 'Viola 1' }], edges: [] }, 'viola-1').song.tracks[1]).toMatchObject({ id: 'viola-2', name: 'Viola 1 copy' });
    expect(duplicateTrack(song, 'gone').song).toBe(song);
  });
});
