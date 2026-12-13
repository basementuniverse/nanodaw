import { describe, expect, it } from 'vitest';
import { parseSong, SongError } from '@basementuniverse/song-runtime';
import { exportForGame, gameFileName } from '../src/export';
import { STARTER_PATCHES } from '../src/starter-patches';

const song = {
  version: 1,
  title: 'Brandenburg Concerto No. 6, first movement',
  ppq: 96,
  tempo: [[0, 120]],
  meter: [[0, 4, 4]],
  markers: [{ tick: 0, name: 'Start' }],
  patches: { lead: STARTER_PATCHES.lead, spare: STARTER_PATCHES.pad },
  tracks: [{ id: 'a', name: 'A', patch: 'lead', layer: 'melody', mute: true, notes: [[0, 96, 60, 100]] }],
  nodes: {},
  edges: [['a', 'master']],
  ui: { positions: { a: [0, 0] } },
};

describe('exportForGame', () => {
  it('takes out the editor state and unused patches, and keeps what plays', () => {
    const { song: out, text, removed } = exportForGame(song);
    expect(removed).toEqual(['editor state', 'patch ‘spare’']);
    expect(out.ui).toBeUndefined();
    expect(Object.keys(out.patches)).toEqual(['lead']);
    // Markers, layers and mutes are the game's to use
    expect(out.markers).toEqual(song.markers);
    expect(out.tracks[0]).toMatchObject({ layer: 'melody', mute: true });
    // Compact, and it reads back as the same song
    expect(text).not.toContain('\n');
    expect(parseSong(JSON.parse(text))).toEqual(out);
  });

  it('keeps the patches a stack plays', () => {
    const stacked = {
      ...song,
      patches: { ...song.patches, pad: STARTER_PATCHES.pad, both: { type: 'stack', zones: [{ id: 'lead', patch: 'lead' }, { id: 'pad', patch: 'pad' }] } },
      tracks: [{ ...song.tracks[0], patch: 'both' }],
    };
    const { song: out, removed } = exportForGame(stacked);
    expect(Object.keys(out.patches).sort()).toEqual(['both', 'lead', 'pad']);
    expect(removed).toEqual(['editor state', 'patch ‘spare’']);
  });

  it('refuses a broken song, before anything is written', () => {
    expect(() => exportForGame({ ...song, tracks: [{ ...song.tracks[0], patch: 'missing' }] })).toThrow(SongError);
  });

  it('names the file after the title', () => {
    expect(gameFileName(parseSong(song))).toBe('brandenburg-concerto-no-6-first-movement.song.json');
    expect(gameFileName(parseSong({ ...song, title: 'Café Größe!' }))).toBe('cafe-gro-e.song.json');
  });
});
