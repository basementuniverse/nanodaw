import type { Note } from '@basementuniverse/song-runtime';
import { describe, expect, it } from 'vitest';
import { newSong } from '../src/state/edits';
import {
  copyClip,
  copyNotes,
  deleteNotes,
  legatoNotes,
  moveNotes,
  pasteClip,
  quantizeNotes,
  resizeNotes,
  setTrackNotes,
  setVelocities,
  targets,
} from '../src/state/note-edits';
import { Store } from '../src/state/store';
import { gridStep, snap } from '../src/view/snap';

const PPQ = 480;
const four: [number, number, number][] = [[0, 4, 4]];

function sample() {
  const a: Note = [0, 480, 60, 100];
  const b: Note = [480, 240, 64, 90];
  const c: Note = [960, 480, 67, 80];
  return { a, b, c, notes: [a, b, c] };
}

describe('note edits', () => {
  it('moves the selected notes, sharing the others, and keeps them on the keyboard and after 0', () => {
    const { a, b, c, notes } = sample();
    const moved = moveNotes(notes, new Set([b, c]), 120, 2);
    expect(moved.notes[0]).toBe(a);
    expect(moved.notes.slice(1)).toEqual([
      [600, 240, 66, 90],
      [1080, 480, 69, 80],
    ]);
    expect([...moved.selected]).toEqual(moved.notes.slice(1));
    // Can't go before the start, or above key 127
    expect(moveNotes(notes, new Set([b]), -1000, 100).notes[1]).toEqual([0, 240, 127, 90]);
  });

  it('copies notes, selecting the copies', () => {
    const { a, notes } = sample();
    const copied = copyNotes(notes, new Set([a]), 1920, 0);
    expect(copied.notes).toHaveLength(4);
    expect(copied.notes[0]).toBe(a);
    expect([...copied.selected]).toEqual([[1920, 480, 60, 100]]);
  });

  it('resizes ends and starts, never below the minimum', () => {
    const { a, b, notes } = sample();
    expect(resizeNotes(notes, new Set([a]), 'end', 240, 120).notes[0]).toEqual([0, 720, 60, 100]);
    expect(resizeNotes(notes, new Set([a]), 'end', -1000, 120).notes[0]).toEqual([0, 120, 60, 100]);
    // Moving the start keeps the end
    expect(resizeNotes(notes, new Set([b]), 'start', -240, 120).notes[1]).toEqual([240, 480, 64, 90]);
    expect(resizeNotes(notes, new Set([b]), 'start', 1000, 120).notes[1]).toEqual([600, 120, 64, 90]);
  });

  it('deletes notes and sets velocities, keeping the selection on the new tuples', () => {
    const { a, b, c, notes } = sample();
    expect(deleteNotes(notes, new Set([b])).notes).toEqual([a, c]);
    const result = setVelocities(notes, new Set([a]), new Map([[a, 140], [c, 40.4]]));
    expect(result.notes.map(n => n[3])).toEqual([127, 90, 40]);
    expect(result.notes[1]).toBe(b);
    expect([...result.selected]).toEqual([result.notes[0]]);
  });

  it('quantises starts, ends and part of the way', () => {
    const notes: Note[] = [
      [130, 300, 60, 100],
      [470, 20, 62, 100],
    ];
    const grid = (t: number, how: 'round' | 'floor' | 'ceil' = 'round') => snap(t, '1/8', PPQ, four, 1, how);
    const all = targets(notes, new Set());
    expect(quantizeNotes(notes, all, grid).notes).toEqual([
      [240, 300, 60, 100],
      [480, 20, 62, 100],
    ]);
    // Ends too: a note never shrinks to nothing
    expect(quantizeNotes(notes, all, grid, { ends: true }).notes).toEqual([
      [240, 240, 60, 100],
      [480, 240, 62, 100],
    ]);
    expect(quantizeNotes(notes, all, grid, { strength: 0.5 }).notes[0][0]).toBe(185);
  });

  it('makes a line legato, treating a chord as one start', () => {
    const notes: Note[] = [
      [0, 100, 60, 100],
      [0, 100, 64, 100],
      [480, 100, 62, 100],
      [960, 100, 60, 100],
    ];
    expect(legatoNotes(notes, new Set(notes)).notes.map(n => n[1])).toEqual([480, 480, 480, 100]);
  });

  it('copies to a clip and pastes it anywhere', () => {
    const { b, c, notes } = sample();
    const clip = copyClip(notes, new Set([b, c]))!;
    expect(clip.length).toBe(960);
    const pasted = pasteClip(notes, clip, 3840);
    expect([...pasted.selected]).toEqual([
      [3840, 240, 64, 90],
      [4320, 480, 67, 80],
    ]);
    expect(copyClip(notes, new Set())).toBeNull();
  });
});

describe('snap', () => {
  it('snaps to note values, bars and triplets, counting from meter changes', () => {
    expect(snap(130, '1/8', PPQ, four, 1)).toBe(240);
    expect(snap(130, '1/8', PPQ, four, 1, 'floor')).toBe(0);
    expect(snap(900, 'bar', PPQ, four, 1)).toBe(0);
    expect(snap(1000, 'bar', PPQ, four, 1, 'ceil')).toBe(1920);
    expect(gridStep('1/8t', PPQ, four, 0, 1)).toBe(160);
    expect(snap(130, 'off', PPQ, four, 1)).toBe(130);
    // A bar of 3/8 from tick 1920: bars there are 720 long
    const meter: [number, number, number][] = [
      [0, 4, 4],
      [1920, 3, 8],
    ];
    expect(snap(2500, 'bar', PPQ, meter, 1)).toBe(2640);
  });

  it('picks an Auto step from the zoom', () => {
    expect(gridStep('auto', PPQ, four, 0, 0.1)).toBe(240);
    expect(gridStep('auto', PPQ, four, 0, 0.001)).toBe(1920);
  });
});

describe('note selection and undo', () => {
  it('brings back the selection that went with each step', () => {
    const song = setTrackNotes(newSong(), 't1', sample().notes);
    const store = new Store(song, { selected: 't1' });
    const [a] = store.song.tracks[0].notes;
    store.setView({ notes: new Set([a]) });
    store.editNotes('Move notes', 't1', (notes, selected) => moveNotes(notes, selected, 480, 0));
    const moved = [...store.view.notes][0];
    expect(moved).toEqual([480, 480, 60, 100]);
    store.undo();
    expect([...store.view.notes]).toEqual([a]);
    expect(store.song.tracks[0].notes).toContain(a);
    store.redo();
    expect([...store.view.notes]).toEqual([moved]);
  });

  it('keeps a drag as one step however long it takes, and clears the selection with another track', () => {
    const song = setTrackNotes(newSong(), 't1', sample().notes);
    const store = new Store(song, { selected: 't1' });
    const start = store.song.tracks[0].notes;
    const all = new Set(start);
    store.setView({ notes: all });
    for (const dt of [10, 20, 30]) store.editNotes('Move notes', 't1', () => moveNotes(start, all, dt, 0), { merge: 'drag', gesture: true });
    store.seal();
    expect(store.song.tracks[0].notes[0][0]).toBe(30);
    store.undo();
    expect(store.song.tracks[0].notes).toEqual(start);
    expect(store.undoLabel).toBeNull();
    store.setView({ selected: 'other' });
    expect(store.view.notes.size).toBe(0);
  });
});
