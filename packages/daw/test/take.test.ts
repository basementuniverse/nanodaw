import { validateSong, valueAt, type AutoPoint } from '@basementuniverse/song-runtime';
import { describe, expect, it } from 'vitest';
import { newSong } from '../src/state/edits';
import { addPoint, addTrackNote, latchLane, recordGrid, takeNote, type Touch } from '../src/state/take';
import { beatsIn, countInBeats } from '../src/view/beats';

const PPQ = 480;
const meter44: [number, number, number][] = [[0, 4, 4]];

describe('beats and count-in', () => {
  it('lists beats, marking each bar’s first, through meter changes', () => {
    // A bar of 4/4, then 2/2 from tick 1920 (half-note beats)
    const beats = beatsIn(PPQ, [[0, 4, 4], [1920, 2, 2]], 0, 1920 + 1920);
    expect(beats.map(b => b.tick)).toEqual([0, 480, 960, 1440, 1920, 2880]);
    expect(beats.map(b => b.downbeat)).toEqual([true, false, false, false, true, false]);
    // A window that starts mid-bar
    expect(beatsIn(PPQ, meter44, 500, 1500).map(b => b.tick)).toEqual([960, 1440]);
  });

  it('counts in a bar before the start, with a downbeat where the bar line is', () => {
    expect(countInBeats(PPQ, meter44, 1920, 1)).toEqual([
      { before: 4, downbeat: true },
      { before: 3, downbeat: false },
      { before: 2, downbeat: false },
      { before: 1, downbeat: false },
    ]);
    // From beat 3 of a bar, the count-in's downbeat falls on its third click
    expect(countInBeats(PPQ, meter44, 960, 1).map(b => b.downbeat)).toEqual([false, false, true, false]);
    expect(countInBeats(PPQ, meter44, 0, 0)).toEqual([]);
  });
});

describe('recorded notes', () => {
  const options = { ppq: PPQ, meter: meter44, grid: 'off' as const, loopEnd: null };

  it('keeps where a note was played, or quantises its start to the grid', () => {
    expect(takeNote(60, 90, 1003.4, 1450, options)).toEqual([1003, 447, 60, 90]);
    expect(takeNote(60, 90, 1003, 1450, { ...options, grid: recordGrid('auto') })).toEqual([960, 447, 60, 90]);
    expect(takeNote(60, 90, 1003, 1450, { ...options, grid: '1/4' })).toEqual([960, 447, 60, 90]);
  });

  it('gives very short notes a minimum length, and ends a note held over the loop’s jump at the loop end', () => {
    expect(takeNote(60, 90, 1000, 1002, options)[1]).toBe(PPQ / 32);
    // Pressed at 3800 in a loop of 0–3840, let go at 100 on the next pass
    expect(takeNote(60, 90, 3800, 100, { ...options, loopEnd: 3840 })[1]).toBe(40);
  });

  it('adds a note to its track in order', () => {
    const song = newSong();
    const once = addTrackNote(song, 't1', [0, 240, 60, 100]);
    const twice = addTrackNote(once, 't1', [-0, 240, 55, 100]);
    expect(twice.tracks[0].notes.map(n => n[2])).toEqual([55, 60]);
    expect(addTrackNote(song, 'gone', [0, 1, 60, 1])).toBe(song);
    expect(validateSong(twice).errors).toEqual([]);
  });
});

describe('recorded knob moves', () => {
  it('thins points that come closer together than the gap', () => {
    let points: AutoPoint[] = [];
    for (const [tick, value] of [[0, 1], [10, 2], [20, 3], [30, 4], [100, 5]]) points = addPoint(points, tick, value, 30);
    // 10 moves along to 20; 30 is a gap after 0, so 20 stays and 30 is added
    expect(points).toEqual([[0, 1], [20, 3], [30, 4], [100, 5]]);
    // A move at the same tick (or earlier) only changes the newest value
    expect(addPoint([[0, 1], [50, 2]], 50, 7, 30)).toEqual([[0, 1], [50, 7]]);
  });

  it('latches: replaces the lane from the first move until it’s released, then goes back to it', () => {
    const original: AutoPoint[] = [[0, 100], [4000, 500]];
    const touch: Touch = { start: 1000, original, base: null, points: [[1000, 300], [1500, 350]] };
    const live = latchLane(touch, null, 60);
    // Before the move, the lane is as it was (held at the old value up to the move)
    expect(valueAt(live, 500)).toBeCloseTo(valueAt(original, 500));
    expect(valueAt(live, 1000)).toBeCloseTo(valueAt(original, 1000));
    // After it, the knob; still latched, so the old ramp to 500 is gone
    expect(valueAt(live, 1500)).toBe(350);
    expect(valueAt(live, 3000)).toBe(350);
    // Released at 2000 (recording stopped): the knob's last value holds to there, then back to the original 60 ticks later
    const done = latchLane(touch, 2000, 60);
    expect(valueAt(done, 1500)).toBe(350);
    expect(valueAt(done, 2000)).toBe(350);
    expect(valueAt(done, 2060)).toBeCloseTo(valueAt(original, 2060));
    expect(valueAt(done, 3000)).toBeCloseTo(valueAt(original, 3000));
    expect(done[done.length - 1]).toEqual([4000, 500]);
  });

  it('starts a new lane from the song’s value, so nothing before the first move changes', () => {
    const touch: Touch = { start: 960, original: null, base: 800, points: [[960, 2000], [1200, 3000]] };
    const lane = latchLane(touch, 1200, 60);
    expect(valueAt(lane, 0)).toBe(800);
    expect(valueAt(lane, 959)).toBe(800);
    expect(valueAt(lane, 1200)).toBe(3000);
    // No old lane to go back to: the last value holds
    expect(valueAt(lane, 5000)).toBe(3000);
  });
});
