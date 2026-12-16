import { describe, expect, it } from 'vitest';
import { fxShape, fxValues } from '../src/fx';
import { validateSong } from '../src/format/validate';
import type { EqFx } from '../src/format/types';
import { unisonCopies } from '../src/synth/unison';
import { stream } from '../src/util/random';
import { smallSong } from './helpers';

const power = (copies: { gain: number }[]) => copies.reduce((sum, c) => sum + c.gain * c.gain, 0);

describe('unison copies', () => {
  it('is one plain copy without unison', () => {
    expect(unisonCopies(undefined)).toEqual([{ cents: 0, pan: 0, gain: 1 }]);
    expect(unisonCopies({ voices: 1, detune: 30, spread: 1 })).toEqual([{ cents: 0, pan: 0, gain: 1 }]);
  });

  it('spreads evenly by default, as it always has', () => {
    const copies = unisonCopies({ voices: 5, detune: 40, spread: 0.5 });
    expect(copies.map(c => c.cents)).toEqual([-20, -10, 0, 10, 20]);
    expect(copies.map(c => c.pan)).toEqual([-0.5, -0.25, 0, 0.25, 0.5]);
    for (const c of copies) expect(c.gain).toBeCloseTo(1 / Math.sqrt(5));
  });

  it('blends the outer copies against the centre, keeping the power', () => {
    const half = unisonCopies({ voices: 7, detune: 40, spread: 1, blend: 0.5 });
    expect(half[3].gain).toBeCloseTo(half[0].gain * 2);
    expect(power(half)).toBeCloseTo(1);
    // At 0 only the centre is heard: one copy for an odd count, two for an even one
    expect(unisonCopies({ voices: 5, detune: 40, spread: 1, blend: 0 }).map(c => c.gain)).toEqual([0, 0, 1, 0, 0]);
    const even = unisonCopies({ voices: 4, detune: 40, spread: 1, blend: 0 }).map(c => c.gain);
    expect(even[0]).toBe(0);
    expect(even[1]).toBeCloseTo(Math.SQRT1_2);
    expect(even[2]).toBeCloseTo(Math.SQRT1_2);
  });

  it('moves copies within their slots in random mode, differently each note, and never past the spread', () => {
    const unison = { voices: 7, detune: 60, spread: 1, mode: 'random' as const };
    const rand = stream(1, 'test');
    const a = unisonCopies(unison, rand).map(c => c.cents);
    const b = unisonCopies(unison, rand).map(c => c.cents);
    expect(a).not.toEqual(b);
    const gap = 60 / 6;
    a.forEach((cents, u) => {
      expect(Math.abs(cents - (u * gap - 30))).toBeLessThanOrEqual(0.4 * gap + 1e-9);
      expect(Math.abs(cents)).toBeLessThanOrEqual(30);
    });
    // Ascending, so copies never swap places
    for (let u = 1; u < a.length; u++) expect(a[u]).toBeGreaterThan(a[u - 1]);
  });

  it('draws nothing from the random stream outside random mode', () => {
    let draws = 0;
    unisonCopies({ voices: 5, detune: 20, spread: 1, mode: 'octaves' }, () => (draws++, 0.5));
    expect(draws).toBe(0);
  });

  it('stacks octaves and fifths from the centre outwards', () => {
    const semis = (mode: 'octaves' | 'fifths', voices: number) =>
      unisonCopies({ voices, detune: 0, spread: 1, mode }).map(c => Math.round(c.cents / 100));
    expect(semis('octaves', 3)).toEqual([-12, 0, 12]);
    expect(semis('octaves', 5)).toEqual([-24, -12, 0, 12, 24]);
    expect(semis('fifths', 3)).toEqual([12, 0, 7]);
    expect(semis('fifths', 5).sort((x, y) => x - y)).toEqual([-12, 0, 7, 12, 19]);
    // Past the list it starts again, so the extra copies double others, detuned apart by the spread
    const seven = unisonCopies({ voices: 7, detune: 30, spread: 1, mode: 'octaves' }).map(c => c.cents);
    expect(seven.map(c => Math.round(c / 100)).sort((x, y) => x - y)).toEqual([-24, -12, 0, 0, 12, 12, 24]);
    expect(new Set(seven).size).toBe(7);
  });

  it('is checked by the validator', () => {
    const song = smallSong();
    const lead = song.patches.lead as { osc1: object };
    lead.osc1 = { wave: 'saw', level: 1, unison: { voices: 7, detune: 30, spread: 1, mode: 'fifths', blend: 0.4 } };
    expect(validateSong(song).errors).toEqual([]);
    lead.osc1 = { wave: 'saw', level: 1, unison: { voices: 7, detune: 30, spread: 1, mode: 'thirds', blend: 2 } };
    expect(validateSong(song).errors.map(p => p.path)).toEqual(['patches.lead.osc1.unison.mode', 'patches.lead.osc1.unison.blend']);
  });
});

describe('EQ cuts', () => {
  const eq: EqFx = { type: 'eq', low: 2, mid: -1, high: 0 };

  it('are live values only when on', () => {
    expect(fxValues(eq).map(([n]) => n)).not.toContain('lowCut');
    const names = fxValues({ ...eq, lowCut: 30, highCut: 16000 }).map(([n]) => n);
    expect(names[0]).toBe('lowCut');
    expect(names.at(-1)).toBe('highCut');
  });

  it('rebuild the EQ when switched on or off, or when the slope changes, but not when they move', () => {
    const key = (def: EqFx) => JSON.stringify(fxShape(def));
    expect(key({ ...eq, lowCut: 30 })).not.toBe(key(eq));
    expect(key({ ...eq, highCut: 9000 })).not.toBe(key({ ...eq, lowCut: 30 }));
    expect(key({ ...eq, lowCut: 30 })).toBe(key({ ...eq, lowCut: 80, low: -3 }));
    expect(key({ ...eq, lowCut: 30, slope: 24 })).not.toBe(key({ ...eq, lowCut: 30 }));
  });
});
