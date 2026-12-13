import { describe, expect, it } from 'vitest';
import { validateSong } from '@basementuniverse/song-runtime';
import { newSong, setArp } from '../src/state/edits';

describe('setArp', () => {
  const song = newSong();
  const id = song.tracks[0].id;

  it('adds an arpeggiator with the defaults, leaving defaults out', () => {
    const next = setArp(song, id, {});
    expect(next.tracks[0].arp).toEqual({ mode: 'up', rate: '1/16' });
    expect(validateSong(next).errors).toEqual([]);
  });

  it('changes, bypasses and removes it', () => {
    let next = setArp(song, id, { mode: 'chord', gate: 0.8, steps: 'X__x__x_' });
    expect(next.tracks[0].arp).toEqual({ mode: 'chord', rate: '1/16', gate: 0.8, steps: 'X__x__x_' });
    next = setArp(next, id, { bypass: true });
    expect(next.tracks[0].arp?.bypass).toBe(true);
    next = setArp(next, id, { bypass: false, gate: 0.5 });
    expect(next.tracks[0].arp).toEqual({ mode: 'chord', rate: '1/16', steps: 'X__x__x_' });
    expect(setArp(next, id, { mode: 'chord' })).toBe(next);
    expect(setArp(next, id, null).tracks[0].arp).toBeUndefined();
  });
});
