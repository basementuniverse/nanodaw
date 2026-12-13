import { describe, expect, it } from 'vitest';
import { validateSong, wavetableCycle } from '@basementuniverse/song-runtime';
import { STARTER_PATCHES } from '@basementuniverse/song-tools/starter-patches';
import { BASIC_PATCHES, newSong } from '../src/state/edits';
import { algorithmLayout } from '../src/ui/fm-diagram';
import { tidyFrame } from '../src/ui/wavetable-editor';
import { paramInfo, songParams } from '../src/view/params';

describe('FM and wavetable patches in the DAW', () => {
  it('every basic and starter patch is valid', () => {
    const song = newSong();
    song.patches = { ...song.patches, ...BASIC_PATCHES, ...STARTER_PATCHES };
    expect(validateSong(song).errors).toEqual([]);
  });

  it('lists FM values for automation, with carriers as levels and modulators as indexes', () => {
    const song = newSong();
    song.patches.basic = structuredClone(STARTER_PATCHES.epiano);
    const labels = songParams(song)
      .filter(p => p.group === 'Track 1')
      .map(p => p.label);
    expect(labels).toEqual(expect.arrayContaining(['Op 1 level', 'Op 2 index', 'Op 3 level', 'Op 4 index', 'Op 4 ratio', 'Op 2 fine']));
    expect(labels).not.toContain('Cutoff');
    const ratio = paramInfo(song, 't1.op4.ratio')!;
    expect(ratio.read(song)).toBe(14);
    const written = ratio.write(song, 7);
    expect((written.patches.basic as { op4: { ratio: number } }).op4.ratio).toBe(7);
  });

  it('lists the wavetable position and the optional filter', () => {
    const song = newSong();
    song.patches.basic = structuredClone(STARTER_PATCHES.choir);
    const paths = songParams(song).map(p => p.path);
    expect(paths).toEqual(expect.arrayContaining(['t1.table.position', 't1.osc1.level', 't1.filter.cutoff', 't1.lfo1.position']));
    expect(paramInfo(song, 't1.table.position')!.read(song)).toBe(0.55);
  });

  it('lays out every algorithm without two operators in one place', () => {
    for (let a = 1; a <= 8; a++) {
      const spots = [...algorithmLayout(a).values()].map(p => `${p.x}:${p.row}`);
      expect(new Set(spots).size, `algorithm ${a}`).toBe(4);
    }
    // One stack: four rows, one above the other
    expect([...algorithmLayout(1).values()].map(p => p.row)).toEqual([0, 1, 2, 3]);
  });

  it('draws a cycle as the runtime plays it: frames at a peak of 1, blended between', () => {
    const sine = wavetableCycle([[1]], 0, 64);
    expect(Math.max(...sine)).toBeCloseTo(1, 2);
    expect(sine[16]).toBeCloseTo(1, 5);
    const blend = wavetableCycle([[1], [0, 0, 1]], 0.5, 64);
    // Half a sine plus half its third harmonic, at a quarter cycle: 0.5 · 1 + 0.5 · sin(3π/2)
    expect(blend[16]).toBeCloseTo(0, 5);
    expect(wavetableCycle([[]], 0, 8).every(v => v === 0)).toBe(true);
  });

  it('stores frames rounded, without trailing silence', () => {
    expect(tidyFrame([1, 0.333333, 0, 0.12345, 0, 0])).toEqual([1, 0.33, 0, 0.12]);
    expect(tidyFrame([0, 0])).toEqual([]);
    expect(tidyFrame([2, -1])).toEqual([1]);
  });
});
