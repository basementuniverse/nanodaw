import { validateSong, type StackPatch } from '@basementuniverse/song-runtime';
import { describe, expect, it } from 'vitest';
import { addPatch, BASIC_FM, makeStack, newSong } from '../src/state/edits';
import { loadPatchFile, patchFile, readPatchFile, stringifyPatchFile } from '../src/state/patch-files';

describe('patch files', () => {
  it('round-trips a patch through its file text', () => {
    const file = patchFile(newSong(), 'basic')!;
    const read = readPatchFile(JSON.parse(stringifyPatchFile(file)));
    expect(read.name).toBe('basic');
    expect(read.patch).toEqual(newSong().patches.basic);
  });

  it('rejects files that are not patches, or have problems', () => {
    expect(() => readPatchFile({ title: 'a song' })).toThrow('isn’t a patch file');
    expect(() => readPatchFile({ format: 'minidaw-patch', version: 1, name: 'x', patch: { type: 'subtractive' } })).toThrow('problems');
    expect(() => readPatchFile({ format: 'minidaw-patch', version: 2, name: 'x', patch: {} })).toThrow('version 2');
  });

  it('uses a patch the song already has rather than copying it', () => {
    const song = newSong();
    const next = loadPatchFile(song, patchFile(song, 'basic')!, 't1');
    expect(Object.keys(next.patches)).toEqual(['basic']);
  });

  it('adds a changed patch of a taken name under a new name, for the track', () => {
    const file = { ...patchFile(newSong(), 'basic')!, patch: BASIC_FM };
    const next = loadPatchFile(newSong(), file, 't1');
    expect(next.tracks[0].patch).toBe('basic 2');
    expect(next.patches['basic 2']).toEqual(BASIC_FM);
  });

  it('carries a stack’s zone patches, renaming them when the names are taken', () => {
    let song = addPatch(newSong(), 'bell', BASIC_FM);
    song = makeStack(song, 't1', 'rack').song;
    const file = patchFile(song, 'rack')!;
    expect(Object.keys(file.zones!)).toEqual(['basic']);

    // Into a song whose "basic" is something else
    const other = addPatch(newSong(), 'basic', BASIC_FM);
    const next = loadPatchFile(other, readPatchFile(JSON.parse(stringifyPatchFile(file))), 't1');
    const stack = next.patches.rack as StackPatch;
    expect(next.tracks[0].patch).toBe('rack');
    expect(stack.zones[0].patch).toBe('basic 2');
    expect(next.patches['basic 2']).toEqual(song.patches.basic);
    expect(validateSong(next).errors).toEqual([]);
  });
});
