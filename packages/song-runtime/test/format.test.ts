import { describe, expect, it } from 'vitest';
import { beatsToNoteValue, noteValueToBeats } from '../src/format/note-value';
import { parseSong, SongError } from '../src/format/migrate';
import { validateSong } from '../src/format/validate';
import { smallSong } from './helpers';

describe('note values', () => {
  it('reads plain, dotted and triplet values in beats', () => {
    expect(noteValueToBeats('1/4')).toBe(1);
    expect(noteValueToBeats('1/8.')).toBe(0.75);
    expect(noteValueToBeats('1/8t')).toBeCloseTo(1 / 3);
    expect(noteValueToBeats('2/1')).toBe(8);
    expect(noteValueToBeats('3/16')).toBe(0.75);
  });

  it('writes the simplest value back', () => {
    expect(beatsToNoteValue(1)).toBe('1/4');
    expect(beatsToNoteValue(0.75)).toBe('1/8.');
    expect(beatsToNoteValue(1.5)).toBe('1/4.');
    expect(beatsToNoteValue(1 / 3)).toBe('1/8t');
    expect(beatsToNoteValue(4)).toBe('1/1');
    expect(beatsToNoteValue(8)).toBe('2/1');
    for (const beats of [0.25, 0.75, 1.5, 2 / 3, 3, 6]) expect(noteValueToBeats(beatsToNoteValue(beats))).toBeCloseTo(beats);
  });
});

describe('validateSong', () => {
  it('accepts a good song', () => {
    const { errors, warnings } = validateSong(smallSong());
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('survives a JSON round trip unchanged', () => {
    const song = smallSong();
    expect(parseSong(JSON.stringify(song))).toEqual(song);
  });

  it('reports broken references, bad notes and routing loops', () => {
    const song = smallSong({
      edges: [
        ['lead', 'delay'],
        ['delay', 'reverb'],
        ['reverb', 'delay'],
        ['nobody', 'master'],
        ['lead', 'lead'],
      ],
    });
    song.tracks[0].patch = 'missing';
    song.tracks[0].notes.push([0, 0, 200, 100]);
    const messages = validateSong(song).errors.map(e => `${e.path}: ${e.message}`);
    expect(messages).toContainEqual(expect.stringContaining('No patch called "missing"'));
    expect(messages).toContainEqual(expect.stringContaining('tracks[0].notes[4]'));
    expect(messages).toContainEqual(expect.stringContaining('Routing loop'));
    expect(messages).toContainEqual(expect.stringContaining('Unknown source "nobody"'));
    expect(messages).toContainEqual(expect.stringContaining('Unknown destination "lead"'));
  });

  it('checks the new effect types', () => {
    const good = smallSong();
    good.nodes = {
      ...good.nodes,
      f: { type: 'filter', mode: 'highpass', cutoff: 200, lfo: { rate: '1/2', depth: 0.5 } },
      e: { type: 'eq', low: 2, high: -3 },
      d: { type: 'drive', drive: 4 },
      c: { type: 'compressor', threshold: -20, ratio: 3 },
      p: { type: 'phaser', rate: 0.3, depth: 0.6 },
    };
    expect(validateSong(good).errors).toEqual([]);
    const bad = smallSong();
    bad.nodes = {
      ...bad.nodes,
      f: { type: 'filter', mode: 'notch' as never, cutoff: 0 },
      e: { type: 'eq', low: 50 },
      d: { type: 'drive', drive: 0 },
      c: { type: 'compressor', threshold: 5, ratio: 3 },
      p: { type: 'phaser', rate: -1, depth: 2 },
    };
    const paths = validateSong(bad).errors.map(e => e.path).sort();
    expect(paths).toEqual(['nodes.c.threshold', 'nodes.d.drive', 'nodes.e.low', 'nodes.f.cutoff', 'nodes.f.mode', 'nodes.p.depth', 'nodes.p.rate']);
  });

  it('checks automation targets and duplicate ids', () => {
    const song = smallSong({ automation: { 'ghost.gain': [[0, 1]], 'lead>reverb': [[0, 0.2]], 'lead>nowhere': [[0, 1]] } });
    song.nodes.lead = { type: 'bus' };
    const messages = validateSong(song).errors.map(e => e.message);
    expect(messages).toContain('Unknown target "ghost"');
    expect(messages).toContain('No such edge');
    expect(messages).toContain('Duplicate id "lead"');
  });

  it('warns about unconnected tracks', () => {
    const song = smallSong({ edges: [] });
    expect(validateSong(song).warnings[0].message).toMatch(/isn't connected/);
  });

  it('refuses newer versions and lists every error when parsing', () => {
    expect(() => parseSong({ ...smallSong(), version: 99 })).toThrow(/version 99/);
    expect(() => parseSong({ ...smallSong(), ppq: -1, title: 3 })).toThrow(SongError);
  });
});
