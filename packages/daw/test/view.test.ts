import type { Note } from '@basementuniverse/song-runtime';
import { describe, expect, it } from 'vitest';
import { newSong } from '../src/state/edits';
import { formatPosition, formatTime, gridLines, keyName, snapTick } from '../src/view/grid';
import { autoLayout } from '../src/view/layout';
import { noteAt, noteIndex, visibleRange } from '../src/view/notes';
import { TimeView } from '../src/view/time-view';

const PPQ = 480;

describe('gridLines', () => {
  it('draws bars, beats and subdivisions when there is room', () => {
    // 4/4, 0.1 px per tick: a beat is 48 px
    const lines = gridLines(PPQ, [[0, 4, 4]], 0, PPQ * 4, 0.1);
    expect(lines.filter(l => l.level === 0).map(l => l.bar)).toEqual([1]);
    expect(lines.filter(l => l.level === 1).map(l => l.tick)).toEqual([480, 960, 1440]);
    expect(lines.some(l => l.level === 2)).toBe(true);
  });

  it('thins bar lines when zoomed far out', () => {
    const lines = gridLines(PPQ, [[0, 4, 4]], 0, PPQ * 4 * 64, 0.001);
    const bars = lines.map(l => l.bar);
    expect(lines.every(l => l.level === 0)).toBe(true);
    expect(bars[1]! - bars[0]!).toBeGreaterThan(1);
  });

  it('follows meter changes', () => {
    // A bar of 4/4, then 3/4
    const lines = gridLines(PPQ, [[0, 4, 4], [1920, 3, 4]], 0, 1920 + 1440 * 2, 0.05).filter(l => l.level === 0);
    expect(lines.map(l => [l.tick, l.bar])).toEqual([
      [0, 1],
      [1920, 2],
      [3360, 3],
    ]);
  });
});

describe('positions and names', () => {
  it('formats bar.beat.sixteenth from 1, and times', () => {
    expect(formatPosition(0, PPQ, [[0, 4, 4]])).toBe('1.1.1');
    expect(formatPosition(1920 + 480 + 120, PPQ, [[0, 4, 4]])).toBe('2.2.2');
    expect(formatTime(62.3456)).toBe('1:02.346');
    expect(keyName(60)).toBe('C4');
    expect(keyName(70)).toBe('A♯4');
  });

  it('snaps to the beat or bar lines that are drawn', () => {
    expect(snapTick(500, PPQ, [[0, 4, 4]], 0.1)).toBe(480);
    // 0.02 px per tick: beats are too close to show, and every 2nd bar line is drawn
    expect(snapTick(3000, PPQ, [[0, 4, 4]], 0.02)).toBe(3840);
    // A whole long song in view: lines are many bars apart, and it still lands on one
    const tick = snapTick(37673, 384, [[0, 2, 2]], 0.003);
    expect(tick % 1536).toBe(0);
    expect(Math.abs(tick - 37673)).toBeLessThan(200 / 0.003);
  });
});

describe('note index', () => {
  const notes: Note[] = [
    [960, 240, 64, 100],
    [0, 1920, 48, 80],
    [480, 240, 62, 90],
  ];

  it('sorts, finds the range, and caches per array', () => {
    const index = noteIndex(notes);
    expect(index.notes.map(n => n[0])).toEqual([0, 480, 960]);
    expect([index.lowKey, index.highKey, index.longest]).toEqual([48, 64, 1920]);
    expect(noteIndex(notes)).toBe(index);
  });

  it('includes long notes that started before the view', () => {
    const index = noteIndex(notes);
    const [first, last] = visibleRange(index, 1000, 1100);
    expect(index.notes.slice(first, last).some(n => n[2] === 48)).toBe(true);
  });

  it('finds the note under a point', () => {
    const index = noteIndex(notes);
    expect(noteAt(index, 500, 62)?.[0]).toBe(480);
    expect(noteAt(index, 800, 62)).toBeNull();
  });
});

describe('TimeView', () => {
  it('zooms around the pointer and fits a range', () => {
    const view = new TimeView();
    view.width = 1000;
    view.fit(0, 10000, 0);
    expect(view.pxPerTick).toBeCloseTo(0.1);
    const under = view.tick(500);
    view.zoom(2, 500);
    expect(view.tick(500)).toBeCloseTo(under);
  });

  it('pages to follow the playhead', () => {
    const view = new TimeView();
    view.width = 1000;
    view.pxPerTick = 0.1;
    expect(view.follow(5000)).toBe(false);
    expect(view.follow(9500)).toBe(true);
    expect(view.x(9500)).toBeLessThan(200);
  });
});

describe('autoLayout', () => {
  it('puts tracks left, effects by depth, master on the right', () => {
    const song = newSong();
    const at = autoLayout(song);
    expect(at.t1[0]).toBe(0);
    expect(at.delay[0]).toBeGreaterThan(0);
    expect(at.master[0]).toBeGreaterThan(at.reverb[0]);
  });
});
