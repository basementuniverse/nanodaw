import { validateSong, type Song } from '@basementuniverse/song-runtime';
import { describe, expect, it } from 'vitest';
import { newSong } from '../src/state/edits';
import { clearNotes, deleteTime, duplicateTime, insertTime, keepTime, setSongEnd, setSongLoop } from '../src/state/time-edits';

const BAR = 1920;

/** Four bars of 4/4: one note per bar, a tempo change in bar 3, and a cutoff lane */
function song(): Song {
  const s = newSong();
  return {
    ...s,
    tempo: [
      [0, 100],
      [BAR * 2, 120],
    ],
    meter: [[0, 4, 4]],
    end: BAR * 4,
    loop: [0, BAR * 4],
    markers: [
      { tick: 0, name: 'A' },
      { tick: BAR * 2, name: 'B' },
    ],
    tracks: [{ ...s.tracks[0], notes: [0, 1, 2, 3].map(bar => [bar * BAR, 960, 60 + bar, 100]) }],
    automation: {
      't1.filter.cutoff': [
        [0, 400],
        [BAR * 4, 2000, 'lin'],
      ],
    },
  };
}

const keys = (s: Song) => s.tracks[0].notes.map(n => [n[0] / BAR, n[2]]);

describe('time edits', () => {
  it('deletes a range and closes the gap', () => {
    const s = deleteTime(song(), BAR, BAR * 2);
    expect(keys(s)).toEqual([
      [0, 60],
      [1, 62],
      [2, 63],
    ]);
    expect(s.tempo).toEqual([
      [0, 100],
      [BAR, 120],
    ]);
    expect(s.end).toBe(BAR * 3);
    expect(s.loop).toEqual([0, BAR * 3]);
    expect(s.markers!.map(m => m.tick)).toEqual([0, BAR]);
    // The cutoff ramp keeps its shape on either side: the value at bar 2 now starts at bar 1
    expect(s.automation!['t1.filter.cutoff']).toEqual([
      [0, 400],
      [BAR, 1200],
      [BAR * 3, 2000, 'lin'],
    ]);
    expect(validateSong(s).errors).toEqual([]);
  });

  it('carries the tempo of a deleted change on', () => {
    // Delete bars 2 and 3, which hold the change to 120: bar 4 must stay at 120
    const s = deleteTime(song(), BAR, BAR * 3);
    expect(s.tempo).toEqual([
      [0, 100],
      [BAR, 120],
    ]);
  });

  it('shortens notes that sound into a deleted range', () => {
    const base = song();
    base.tracks[0].notes = [[0, BAR * 2, 60, 100]];
    expect(deleteTime(base, BAR, BAR + 480).tracks[0].notes).toEqual([[0, BAR * 2 - 480, 60, 100]]);
    expect(deleteTime(base, 480, BAR * 3).tracks[0].notes).toEqual([[0, 480, 60, 100]]);
  });

  it('inserts empty time, holding the tempo in force before it', () => {
    const s = insertTime(song(), BAR * 2, BAR);
    expect(keys(s)).toEqual([
      [0, 60],
      [1, 61],
      [3, 62],
      [4, 63],
    ]);
    // The change to 120 was at bar 3; it now comes after the new bar
    expect(s.tempo).toEqual([
      [0, 100],
      [BAR * 3, 120],
    ]);
    expect(s.end).toBe(BAR * 5);
    expect(s.markers!.map(m => m.tick)).toEqual([0, BAR * 3]);
    expect(validateSong(s).errors).toEqual([]);
  });

  it('duplicates a range, with the tempo it had', () => {
    // Bars 2–3 (100 then 120) repeat; the original bar 4 is at 120 again
    const s = duplicateTime(song(), BAR, BAR * 3);
    expect(keys(s)).toEqual([
      [0, 60],
      [1, 61],
      [2, 62],
      [3, 61],
      [4, 62],
      [5, 63],
    ]);
    expect(s.tempo).toEqual([
      [0, 100],
      [BAR * 2, 120],
      [BAR * 3, 100],
      [BAR * 4, 120],
    ]);
    expect(s.end).toBe(BAR * 6);
    expect(s.markers!.map(m => [m.tick / BAR, m.name])).toEqual([
      [0, 'A'],
      [2, 'B'],
      [4, 'B'],
    ]);
    expect(validateSong(s).errors).toEqual([]);
  });

  it('keeps only a range, which then starts at 0', () => {
    const s = keepTime(song(), BAR, BAR * 3);
    expect(keys(s)).toEqual([
      [0, 61],
      [1, 62],
    ]);
    expect(s.tempo).toEqual([
      [0, 100],
      [BAR, 120],
    ]);
    expect(s.end).toBe(BAR * 2);
    expect(s.loop).toEqual([0, BAR * 2]);
    expect(s.markers!.map(m => m.name)).toEqual(['B']);
    expect(validateSong(s).errors).toEqual([]);
  });

  it('clears notes in a range without moving time', () => {
    const s = clearNotes(song(), BAR, BAR * 3);
    expect(keys(s)).toEqual([
      [0, 60],
      [3, 63],
    ]);
    expect(s.tempo).toEqual(song().tempo);
    expect(clearNotes(song(), BAR, BAR * 3, ['other']).tracks[0].notes.length).toBe(4);
  });

  it('sets and clears the song loop and end', () => {
    const base = song();
    expect(setSongLoop(base, [BAR, BAR * 2]).loop).toEqual([BAR, BAR * 2]);
    expect('loop' in setSongLoop(base, null)).toBe(false);
    expect(setSongEnd(base, BAR * 8).end).toBe(BAR * 8);
    expect('end' in setSongEnd(base, null)).toBe(false);
    expect(setSongEnd(base, BAR * 4)).toBe(base);
  });
});
