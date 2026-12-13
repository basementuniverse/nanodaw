import { validateSong, type Song, type StackPatch } from '@basementuniverse/song-runtime';
import { describe, expect, it } from 'vitest';
import { addPatch, addZone, deletePatch, deleteTrack, makeStack, newSong, patchUsers, removeUnusedPatches, removeZone, renamePatch, setZone, unusedPatches } from '../src/state/edits';
import { removeFx, setLane } from '../src/state/fx-edits';
import {
  addMacro,
  addTarget,
  driverOf,
  drivenValue,
  freeMacroId,
  freeMacroName,
  removeMacro,
  removeTarget,
  renameMacro,
  setMacroValue,
  setTarget,
} from '../src/state/macro-edits';
import { paramInfo, songParams } from '../src/view/params';

const stackOf = (song: Song, name: string) => song.patches[name] as StackPatch;

/** newSong with t1 played by a stack ("rack") of its old patch ("basic") and a second patch ("bell") */
function stacked() {
  let song = setLane(newSong(), 't1.filter.cutoff', [[0, 400], [1920, 4000, 'exp']]);
  song = setLane(song, 't1.gain', [[0, 0.5]]);
  const made = makeStack(song, 't1', 'rack');
  expect(made.zone).toBe('basic');
  song = addPatch(made.song, 'bell', structuredClone(newSong().patches.basic));
  const added = addZone(song, 'rack', 'bell', { keys: [60, 127] });
  expect(added.id).toBe('bell');
  return added.song;
}

describe('stacks', () => {
  it('makes a track’s patch into a stack, moving its patch automation onto the zone', () => {
    const song = stacked();
    expect(song.tracks[0].patch).toBe('rack');
    expect(stackOf(song, 'rack').zones).toEqual([
      { id: 'basic', patch: 'basic' },
      { id: 'bell', patch: 'bell', keys: [60, 127] },
    ]);
    // The patch's value moves to the zone; the track's own level stays the track's
    expect(Object.keys(song.automation!).sort()).toEqual(['t1.basic.filter.cutoff', 't1.gain']);
    expect(validateSong(song).errors).toEqual([]);
    // Making a stack of a stack does nothing
    expect(makeStack(song, 't1', 'rack2').zone).toBeNull();
  });

  it('lists each zone’s values under the track', () => {
    const paths = songParams(stacked()).map(p => p.path);
    expect(paths).toContain('t1.basic.gain');
    expect(paths).toContain('t1.bell.pan');
    expect(paths).toContain('t1.bell.filter.cutoff');
    expect(paths).not.toContain('t1.filter.cutoff');
    expect(paramInfo(stacked(), 't1.bell.gain')?.read(stacked())).toBe(1);
  });

  it('sets a zone’s values, dropping defaults and full ranges', () => {
    let song = setZone(stacked(), 'rack', 'bell', { gain: 0.5, pan: -0.3, transpose: 12, velocity: [0, 100] });
    expect(stackOf(song, 'rack').zones[1]).toEqual({ id: 'bell', patch: 'bell', keys: [60, 127], gain: 0.5, pan: -0.3, transpose: 12, velocity: [0, 100] });
    song = setZone(song, 'rack', 'bell', { gain: 1, pan: 0, transpose: 0, velocity: [0, 127], keys: [0, 127] });
    expect(stackOf(song, 'rack').zones[1]).toEqual({ id: 'bell', patch: 'bell' });
  });

  it('removes a zone with its automation and macro targets, but keeps the last one', () => {
    let song = setLane(stacked(), 't1.bell.pan', [[0, -1]]);
    song = addTarget(addMacro(song, 'm1', 'Tone'), 'm1', 't1.bell.filter.cutoff', 200, 2000, 'exp');
    song = removeZone(song, 'rack', 'bell');
    expect(stackOf(song, 'rack').zones.map(z => z.id)).toEqual(['basic']);
    expect(song.automation!['t1.bell.pan']).toBeUndefined();
    expect(song.macros![0].to).toEqual([]);
    expect(removeZone(song, 'rack', 'basic')).toBe(song);
  });

  it('keeps patches a stack plays: users, renames, deletes and unused', () => {
    let song = stacked();
    expect(patchUsers(song, 'bell').map(t => t.id)).toEqual(['t1']);
    expect(unusedPatches(song)).toEqual([]);
    expect(deletePatch(song, 'bell')).toBe(song);
    song = renamePatch(song, 'bell', 'chime');
    expect(stackOf(song, 'rack').zones[1].patch).toBe('chime');
    song = addPatch(song, 'spare', structuredClone(newSong().patches.basic));
    expect(unusedPatches(song)).toEqual(['spare']);
    expect(Object.keys(removeUnusedPatches(song).patches).sort()).toEqual(['basic', 'chime', 'rack']);
  });
});

describe('macros', () => {
  it('adds, names and sets macros', () => {
    let song = newSong();
    expect([freeMacroId(song), freeMacroName(song)]).toEqual(['m1', 'Macro 1']);
    song = addMacro(song, 'm1', 'Macro 1');
    expect([freeMacroId(song), freeMacroName(song)]).toEqual(['m2', 'Macro 2']);
    song = setMacroValue(renameMacro(song, 'm1', 'Brightness'), 'm1', 0.25);
    expect(song.macros).toEqual([{ id: 'm1', name: 'Brightness', value: 0.25, to: [] }]);
    expect(paramInfo(song, 'macro.m1')?.read(song)).toBe(0.25);
  });

  it('sets values between each target’s ends, and a value has one macro', () => {
    let song = addMacro(addMacro(newSong(), 'm1', 'A', 0.5), 'm2', 'B', 1);
    song = addTarget(song, 'm1', 't1.filter.cutoff', 200, 3200, 'exp');
    song = addTarget(song, 'm1', 'reverb.mix', 0.6, 0.2);
    expect(drivenValue(song, 't1.filter.cutoff')).toBeCloseTo(800);
    expect(drivenValue(song, 'reverb.mix')).toBeCloseTo(0.4);
    expect(drivenValue(song, 't1.gain')).toBeNull();
    expect(validateSong(song).errors).toEqual([]);

    // Giving a value to another macro takes it from the first
    song = addTarget(song, 'm2', 'reverb.mix', 0, 1);
    expect(driverOf(song, 'reverb.mix')?.macro.id).toBe('m2');
    expect(song.macros![0].to.map(t => t[0])).toEqual(['t1.filter.cutoff']);

    song = setTarget(song, 't1.filter.cutoff', { min: 400, curve: 'lin' });
    expect(song.macros![0].to[0]).toEqual(['t1.filter.cutoff', 400, 3200]);
    song = removeTarget(song, 't1.filter.cutoff');
    expect(song.macros![0].to).toEqual([]);
  });

  it('drops targets with the things they set, and a macro with its lane', () => {
    let song = addMacro(newSong(), 'm1', 'A');
    song = addTarget(song, 'm1', 'reverb.mix', 0, 1);
    song = addTarget(song, 'm1', 't1.pan', -1, 1);
    song = setLane(song, 'macro.m1', [[0, 0]]);
    expect(removeFx(song, 'reverb').macros![0].to.map(t => t[0])).toEqual(['t1.pan']);
    expect(deleteTrack(song, 't1').macros![0].to.map(t => t[0])).toEqual(['reverb.mix']);
    const removed = removeMacro(song, 'm1');
    expect(removed.macros).toBeUndefined();
    expect(removed.automation).toBeUndefined();
  });
});
