import { describe, expect, it } from 'vitest';
import { newSong, setBpm, setGraphPositions, setMasterGain, updateTrack } from '../src/state/edits';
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
