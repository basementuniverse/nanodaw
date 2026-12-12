import { validateSong } from '@basementuniverse/song-runtime';
import { describe, expect, it } from 'vitest';
import { MidiError, parseMidi } from '../src/import/midi-file';
import { addParts, importSong, partsOf, suggestTitle, titleFromFileName, type ImportOptions } from '../src/import/midi-import';
import { newSong } from '../src/state/edits';

// MIDI files written by hand, so the tests don't depend on files from elsewhere

const vlq = (n: number) => {
  const bytes = [n & 0x7f];
  while ((n >>= 7)) bytes.unshift((n & 0x7f) | 0x80);
  return bytes;
};
const text = (s: string) => [...s].map(c => c.charCodeAt(0));
const u32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

/** Events as [delta, ...bytes] */
function track(events: number[][]): number[] {
  const body = events.flatMap(([delta, ...bytes]) => [...vlq(delta), ...bytes]);
  body.push(0, 0xff, 0x2f, 0);
  return [...text('MTrk'), ...u32(body.length), ...body];
}

function file(format: number, ppq: number, tracks: number[][]): Uint8Array {
  return new Uint8Array([...text('MThd'), ...u32(6), 0, format, 0, tracks.length, ppq >> 8, ppq & 255, ...tracks.flat()]);
}

const meta = (type: number, data: number[]) => [0xff, type, data.length, ...data];
const name = (s: string) => meta(0x03, text(s));
const tempo = (bpm: number) => {
  const us = Math.round(60_000_000 / bpm);
  return meta(0x51, [us >> 16, (us >> 8) & 255, us & 255]);
};

describe('MIDI file reader', () => {
  it('reads notes, tempo, meter, names and programs', () => {
    const midi = parseMidi(
      file(1, 96, [
        track([[0, ...name('Conductor')], [0, ...tempo(90)], [0, ...meta(0x58, [3, 2, 24, 8])], [288, ...tempo(120)]]),
        track([
          [0, ...name('Violin')],
          [0, 0xc0, 40],
          [0, 0xb0, 7, 100],
          [0, 0x90, 60, 80],
          // Running status, and a note-on with velocity 0 as a note-off
          [96, 62, 90],
          [0, 60, 0],
          [48, 0x80, 62, 0],
        ]),
      ]),
    );
    expect(midi.ppq).toBe(96);
    expect(midi.tempo).toEqual([
      [0, 90],
      [288, 120],
    ]);
    expect(midi.meter).toEqual([[0, 3, 4]]);
    const violin = midi.tracks[1];
    expect(violin.name).toBe('Violin');
    expect(violin.programs.get(0)).toBe(40);
    expect(violin.volumes.get(0)).toBe(100);
    expect(violin.notes.map(n => [n.tick, n.length, n.key, n.velocity])).toEqual([
      [0, 96, 60, 80],
      [96, 48, 62, 90],
    ]);
  });

  it('skips SysEx messages without losing its place', () => {
    // A GS reset, as many old files start with
    const gsReset = [0xf0, 10, 0x41, 0x10, 0x42, 0x12, 0x40, 0x00, 0x7f, 0x00, 0x41, 0xf7];
    const midi = parseMidi(file(0, 96, [track([[0, ...gsReset], [96, 0x90, 60, 80], [96, 0x80, 60, 0]])]));
    expect(midi.tracks[0].notes.map(n => [n.tick, n.length])).toEqual([[96, 96]]);
  });

  it('holds notes while the sustain pedal is down', () => {
    const midi = parseMidi(
      file(0, 96, [
        track([
          [0, 0xb0, 64, 127],
          [0, 0x90, 60, 80],
          [48, 0x80, 60, 0],
          [48, 0x90, 64, 80],
          [24, 0x80, 64, 0],
          // Pedal up: both end here
          [72, 0xb0, 64, 0],
        ]),
      ]),
    );
    expect(midi.tracks[0].notes.map(n => [n.tick, n.length, n.key])).toEqual([
      [0, 192, 60],
      [96, 96, 64],
    ]);
  });

  it('pairs repeated, overlapping notes on one key in order', () => {
    const midi = parseMidi(
      file(0, 96, [
        track([
          [0, 0x90, 60, 80],
          [10, 0x90, 60, 90],
          [10, 0x80, 60, 0],
          [10, 0x80, 60, 0],
        ]),
      ]),
    );
    expect(midi.tracks[0].notes.map(n => [n.tick, n.length, n.velocity])).toEqual([
      [0, 20, 80],
      [10, 20, 90],
    ]);
  });

  it('refuses files that aren’t MIDI', () => {
    expect(() => parseMidi(new Uint8Array([1, 2, 3, 4]))).toThrow(MidiError);
  });
});

describe('MIDI import', () => {
  // A format 0 file: one track named after the piece, with a part per channel
  const midi = parseMidi(
    file(0, 240, [
      track([
        [0, ...name('AVE MARIA')],
        [0, ...tempo(60)],
        [0, 0xc0, 73],
        [0, 0xc1, 42],
        [0, 0xc9, 0],
        [0, 0x90, 72, 100],
        [0, 0x91, 36, 70],
        [0, 0x99, 38, 100],
        [240, 0x80, 72, 0],
        [0, 0x81, 36, 0],
        [0, 0x89, 38, 0],
      ]),
    ]),
  );

  it('splits a file into parts, named by instrument, with suggestions', () => {
    const parts = partsOf(midi);
    expect(parts.map(p => [p.name, p.patch, p.layer, p.drums])).toEqual([
      ['Flute', 'soft', 'melody', false],
      ['Cello', 'bass', 'bass', false],
      ['Drums', 'pluck', 'drums', true],
    ]);
    expect(suggestTitle(midi, 'avemaria.mid')).toBe('Ave Maria');
    expect(titleFromFileName('bach-js_brandenburg_concert_6_1_(c)icking-archive.mid')).toBe('Bach js brandenburg concert 6 1');
  });

  it('makes a valid song from the parts kept, at 480 ticks a beat', () => {
    const parts = partsOf(midi);
    const options: ImportOptions = {
      title: 'Ave Maria',
      tempo: 'file',
      fileName: 'avemaria.mid',
      parts: Object.fromEntries(parts.map(p => [p.id, { keep: !p.drums, name: p.name, patch: p.patch }])),
    };
    const song = importSong(midi, parts, options);
    expect(validateSong(song).errors).toEqual([]);
    expect(song.tracks.map(t => [t.id, t.patch])).toEqual([
      ['flute', 'soft'],
      ['cello', 'bass'],
    ]);
    expect(song.tracks[0].notes).toEqual([[0, 480, 72, 100]]);
    expect(song.tempo).toEqual([[0, 60]]);
    // Ends on the bar line after the last note
    expect(song.end).toBe(1920);
    expect(Object.keys(song.patches)).toEqual(['soft', 'bass']);
    expect(importSong(midi, parts, { ...options, tempo: 72 }).tempo).toEqual([[0, 72]]);
  });

  it('adds parts to an existing song at a position, reusing its patches', () => {
    const base = newSong();
    const parts = partsOf(midi);
    const choices = Object.fromEntries(parts.map(p => [p.id, { keep: !p.drums, name: p.name, patch: p.drums ? 'basic' : p.patch }]));
    choices['0:0'].patch = 'basic';
    const song = addParts(base, midi, parts, choices, 1920);
    expect(validateSong(song).errors).toEqual([]);
    expect(song.tracks.map(t => t.id)).toEqual(['t1', 'flute', 'cello']);
    expect(song.tracks[1].notes[0][0]).toBe(1920);
    expect(song.patches.basic).toBe(base.patches.basic);
    expect(song.edges.filter(e => e[0] === 'flute').map(e => e[1])).toEqual(['master', 'delay', 'reverb']);
  });
});
