import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { noteValueToBeats, validateSong } from '../../song-runtime/src/index';
import { convertGameScore, type GameArrangement, type GameScore } from '../src/convert-game-score';
import { formatSong } from '../src/format-song';
import { encodeWav, measure } from '../src/wav';

const fixtures = join(import.meta.dirname, '../fixtures');
const arrangements: GameArrangement[] = JSON.parse(readFileSync(join(fixtures, 'portal-arrangements.json'), 'utf8'));
const minuet = arrangements.find(a => a.id === 'minuet-in-g')!;
const score: GameScore = JSON.parse(readFileSync(join(fixtures, 'minuet-in-g.score.json'), 'utf8'));

describe('convertGameScore', () => {
  const song = convertGameScore(score, minuet);

  it('makes a valid song', () => {
    const { errors, warnings } = validateSong(song);
    expect(errors).toEqual([]);
    expect(warnings).toEqual([]);
  });

  it('unfolds repeated sections (A A B B) into plain notes', () => {
    // 96 quarter notes of score, played as 48 + 48 + 48 + 48
    expect(song.end).toBe(192 * score.ppq);
    const melody = song.tracks[0];
    const source = score.parts[0].notes.filter(n => n[0] < 48 * score.ppq).length;
    // The A section appears twice, the second time 48 quarters later
    const firstA = melody.notes.filter(n => n[0] < 48 * score.ppq);
    const secondA = melody.notes.filter(n => n[0] >= 48 * score.ppq && n[0] < 96 * score.ppq);
    expect(firstA.length).toBe(source);
    expect(secondA.map(n => [n[0] - 48 * score.ppq, ...n.slice(1)])).toEqual(firstA);
  });

  it('carries over the arrangement: tempo, patches, levels and sends', () => {
    expect(song.tempo).toEqual([[0, 96]]);
    expect(song.meter).toEqual([[0, 3, 4]]);
    expect(song.tracks.map(t => t.patch)).toEqual(['pluck', 'bass', 'pad']);
    expect(song.tracks[0]).toMatchObject({ gain: 1.6, pan: 0.15, layer: 'melody' });
    expect(song.edges).toContainEqual([song.tracks[0].id, 'delay', 0.35]);
    const delay = song.nodes.delay;
    expect(delay.type === 'delay' && noteValueToBeats(delay.time as never)).toBe(0.75);
  });

  it("bakes the game's harmony pad into a track, held across unchanged windows", () => {
    const pad = song.tracks.find(t => t.id === 'pad')!;
    expect(pad.gain).toBe(0.9);
    expect(pad.notes.length).toBeGreaterThan(10);
    for (const [, length, key] of pad.notes) {
      expect(key).toBeGreaterThanOrEqual(52 - 12);
      expect(key).toBeLessThanOrEqual(67);
      expect(length % (3 * score.ppq)).toBe(0);
    }
    expect(song.edges).toContainEqual(['pad', 'ensemble']);
  });

  it('formats JSON with one note per line, and reads back the same', () => {
    const json = formatSong(song);
    expect(json).toContain(`\n        [${song.tracks[0].notes[0].join(', ')}],\n`);
    expect(JSON.parse(json)).toEqual(song);
  });
});

describe('wav', () => {
  it('writes a valid 24-bit header and data', () => {
    const left = new Float32Array([0, 0.5, -0.5, 1]);
    const right = new Float32Array([0, -1, 0.25, 0]);
    const view = new DataView(encodeWav([left, right], 48000, 24));
    const text = (o: number) => String.fromCharCode(...[0, 1, 2, 3].map(i => view.getUint8(o + i)));
    expect(text(0)).toBe('RIFF');
    expect(text(8)).toBe('WAVE');
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getUint16(34, true)).toBe(24);
    expect(view.getUint32(40, true)).toBe(4 * 2 * 3);
    const sample = (frame: number, channel: number) => {
      const o = 44 + (frame * 2 + channel) * 3;
      const v = view.getUint8(o) | (view.getUint8(o + 1) << 8) | (view.getInt8(o + 2) << 16);
      return v / 8388607;
    };
    expect(sample(1, 0)).toBeCloseTo(0.5, 5);
    expect(sample(1, 1)).toBeCloseTo(-1, 5);
    expect(sample(3, 0)).toBeCloseTo(1, 5);
  });

  it('measures peak, clipping and invalid samples', () => {
    const stats = measure([new Float32Array([0, 0.5, -1, NaN])], 4);
    expect(stats.peakDb).toBe(0);
    expect(stats.clipped).toBe(1);
    expect(stats.invalid).toBe(1);
  });
});
