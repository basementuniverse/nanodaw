import { describe, expect, it } from 'vitest';
import { addMarker, deleteMarker, moveMarker, nextMarkerName, renameMarker } from '../src/state/marker-edits';
import { newSong } from '../src/state/edits';

describe('marker edits', () => {
  it('adds markers in time order, with unique names', () => {
    let song = newSong();
    expect(song.markers).toBeUndefined();
    song = addMarker(song, 768).song;
    expect(song.markers).toEqual([{ tick: 768, name: 'Section A' }]);
    const added = addMarker(song, 0, 'Section A');
    expect(added.index).toBe(0);
    expect(added.song.markers!.map(m => m.name)).toEqual(['Section A 2', 'Section A']);
    expect(nextMarkerName(added.song)).toBe('Section B');
  });

  it('renames, moves and deletes, keeping the order and the names unique', () => {
    let song = addMarker(addMarker(newSong(), 0, 'Intro').song, 384, 'Verse').song;
    song = renameMarker(song, 1, 'Intro');
    expect(song.markers!.map(m => m.name)).toEqual(['Intro', 'Intro 2']);
    expect(renameMarker(song, 0, '  ')).toBe(song);
    const moved = moveMarker(song, 0, 1000);
    expect(moved.index).toBe(1);
    expect(moved.song.markers).toEqual([{ tick: 384, name: 'Intro 2' }, { tick: 1000, name: 'Intro' }]);
    song = deleteMarker(deleteMarker(moved.song, 0), 0);
    // No markers left: the field goes, rather than an empty list
    expect('markers' in song).toBe(false);
  });
});
