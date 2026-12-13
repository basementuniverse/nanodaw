import { songEnd, type AnyPatch, type Edge, type Note, type Song, type TempoPoint, type Track } from '@basementuniverse/song-runtime';
import { STARTER_PATCHES } from '@basementuniverse/song-tools/starter-patches';
import { barStart } from '../view/grid';
import type { MidiFile, MidiNote } from './midi-file';

// Turning a parsed MIDI file into a song. Each track and channel with notes
// is a "part"; the import dialog picks which to keep, what to call them and
// which patch each plays. Ticks are rescaled to the song's resolution.

export const SONG_PPQ = 480;

export interface ImportPart {
  /** "track:channel" */
  id: string;
  name: string;
  notes: MidiNote[];
  channel: number;
  /** General MIDI program, if the file set one */
  program: number | null;
  /** The General MIDI instrument name, or "Drums" */
  instrument: string;
  low: number;
  high: number;
  /** The middle key, by note count */
  median: number;
  drums: boolean;
  /** 0 to 127, if the file set them */
  volume: number | null;
  pan: number | null;
  /** The starter patch that suits it best */
  patch: string;
  /** The game stem it most likely belongs to */
  layer: string;
}

export interface PartChoice {
  keep: boolean;
  name: string;
  patch: string;
}

export interface ImportOptions {
  title: string;
  /** The file's own tempo map, or one tempo for the whole song */
  tempo: 'file' | number;
  /** By part id */
  parts: Record<string, PartChoice>;
  /** Where the file came from, for `song.source` */
  fileName: string;
}

const GM_NAMES = (
  'Acoustic Grand Piano|Bright Piano|Electric Grand Piano|Honky-tonk Piano|Electric Piano 1|Electric Piano 2|Harpsichord|Clavinet|' +
  'Celesta|Glockenspiel|Music Box|Vibraphone|Marimba|Xylophone|Tubular Bells|Dulcimer|' +
  'Drawbar Organ|Percussive Organ|Rock Organ|Church Organ|Reed Organ|Accordion|Harmonica|Bandoneon|' +
  'Nylon Guitar|Steel Guitar|Jazz Guitar|Clean Guitar|Muted Guitar|Overdriven Guitar|Distortion Guitar|Guitar Harmonics|' +
  'Acoustic Bass|Fingered Bass|Picked Bass|Fretless Bass|Slap Bass 1|Slap Bass 2|Synth Bass 1|Synth Bass 2|' +
  'Violin|Viola|Cello|Contrabass|Tremolo Strings|Pizzicato Strings|Harp|Timpani|' +
  'Strings|Slow Strings|Synth Strings 1|Synth Strings 2|Choir Aahs|Voice Oohs|Synth Voice|Orchestra Hit|' +
  'Trumpet|Trombone|Tuba|Muted Trumpet|French Horn|Brass Section|Synth Brass 1|Synth Brass 2|' +
  'Soprano Sax|Alto Sax|Tenor Sax|Baritone Sax|Oboe|English Horn|Bassoon|Clarinet|' +
  'Piccolo|Flute|Recorder|Pan Flute|Blown Bottle|Shakuhachi|Whistle|Ocarina|' +
  'Square Lead|Saw Lead|Calliope Lead|Chiff Lead|Charang Lead|Voice Lead|Fifths Lead|Bass and Lead|' +
  'New Age Pad|Warm Pad|Polysynth Pad|Choir Pad|Bowed Pad|Metallic Pad|Halo Pad|Sweep Pad|' +
  'Rain|Soundtrack|Crystal|Atmosphere|Brightness|Goblins|Echoes|Sci-fi|' +
  'Sitar|Banjo|Shamisen|Koto|Kalimba|Bagpipe|Fiddle|Shanai|' +
  'Tinkle Bell|Agogo|Steel Drums|Woodblock|Taiko Drum|Melodic Tom|Synth Drum|Reverse Cymbal|' +
  'Fret Noise|Breath Noise|Seashore|Bird Tweet|Telephone|Helicopter|Applause|Gunshot'
).split('|');

/** A starter patch for each General MIDI family (programs in eights) */
const FAMILY_PATCHES = ['pluck', 'bell', 'organ', 'pluck', 'bass', 'string', 'string', 'lead', 'soft', 'soft', 'lead', 'pad', 'pad', 'pluck', 'bell', 'pad'];

export function gmName(program: number | null, drums = false): string {
  if (drums) return 'Drums';
  return program === null ? 'Instrument' : (GM_NAMES[program] ?? 'Instrument');
}

/** Split a file into parts: one per track and channel that has notes */
export function partsOf(file: MidiFile): ImportPart[] {
  const parts: ImportPart[] = [];
  file.tracks.forEach((track, t) => {
    const channels = [...new Set(track.notes.map(n => n.channel))].sort((a, b) => a - b);
    for (const channel of channels) {
      const notes = track.notes.filter(n => n.channel === channel);
      const keys = notes.map(n => n.key).sort((a, b) => a - b);
      const drums = channel === 9;
      const program = track.programs.get(channel) ?? null;
      const median = keys[Math.floor(keys.length / 2)];
      const instrument = gmName(program, drums);
      // A format 0 file's one track is named after the piece, not an instrument
      const named = file.format === 0 ? track.instrument : track.name || track.instrument;
      parts.push({
        id: `${t}:${channel}`,
        name: named && channels.length === 1 ? named : named ? `${named} (${instrument})` : instrument,
        notes,
        channel,
        program,
        instrument,
        low: keys[0],
        high: keys[keys.length - 1],
        median,
        drums,
        volume: track.volumes.get(channel) ?? null,
        pan: track.pans.get(channel) ?? null,
        patch: suggestPatch(`${named} ${instrument}`, program, median, drums),
        layer: '',
      });
    }
  });
  // The same name twice (four "Recorder" parts): number them
  const counts = new Map<string, number>();
  for (const p of parts) counts.set(p.name, (counts.get(p.name) ?? 0) + 1);
  const seen = new Map<string, number>();
  for (const p of parts) {
    if (counts.get(p.name)! < 2) continue;
    const n = (seen.get(p.name) ?? 0) + 1;
    seen.set(p.name, n);
    p.name = `${p.name} ${n}`;
  }
  // Layers: the highest part (on average) is the melody, low parts are bass, the rest harmony
  const mean = (p: ImportPart) => p.notes.reduce((sum, n) => sum + n.key, 0) / p.notes.length;
  const tuned = parts.filter(p => !p.drums);
  const top = tuned.reduce<ImportPart | null>((a, p) => (!a || mean(p) > mean(a) ? p : a), null);
  for (const p of parts) p.layer = p.drums ? 'drums' : p === top ? 'melody' : p.patch === 'bass' ? 'bass' : 'harmony';
  return parts;
}

/** Instrument words in track names, which beat a file's program numbers */
const NAME_PATCHES: [RegExp, string][] = [
  [/\b(contra)?bass|violone|tuba|bassoon|basso\b/i, 'bass'],
  [/violin|viola|cello|gamba|string|fiddle/i, 'string'],
  [/flute|recorder|oboe|clarinet|piccolo|horn|voice|soprano|alto|tenor/i, 'soft'],
  [/electric (grand )?piano|e\.? ?piano|rhodes/i, 'epiano'],
  [/harpsichord|piano|guitar|harp|lute|cembalo|pizz/i, 'pluck'],
  [/organ|harmonium/i, 'organ'],
  [/choir|chorus|aahs|oohs/i, 'choir'],
  [/crystal|glass|halo/i, 'glass'],
  [/pad/i, 'pad'],
  [/bell|celesta|glock|chime|vibraphone|marimba|music box/i, 'bell'],
  [/lead|trumpet|synth/i, 'lead'],
];

function suggestPatch(name: string, program: number | null, median: number, drums: boolean): string {
  if (drums) return 'pluck';
  // Low parts get the bass, whatever plays them
  if (median < 48) return 'bass';
  const byName = NAME_PATCHES.find(([pattern]) => pattern.test(name))?.[1];
  if (byName === 'bass') return median < 55 ? 'bass' : 'string';
  if (byName) return byName;
  if (program === null) return median >= 67 ? 'lead' : 'string';
  return FAMILY_PATCHES[program >> 3] ?? 'lead';
}

/** A title from a file name: "bach-js_brandenburg_concert_6_1.mid" → "Bach js brandenburg concert 6 1" */
export function titleFromFileName(name: string): string {
  const base = name.replace(/\.(mid|midi|rmi|kar)$/i, '').replace(/\(c\).*$/i, '');
  const words = base.replace(/[_\-.]+/g, ' ').replace(/\s+/g, ' ').trim();
  return words ? words[0].toUpperCase() + words.slice(1) : 'Imported';
}

/** A good title: a format 0 file's track name, a conductor track's name, or the file name */
export function suggestTitle(file: MidiFile, fileName: string): string {
  const first = file.tracks[0];
  if (first?.name && (file.format === 0 || first.notes.length === 0)) {
    const name = first.name;
    // "AVE MARIA" → "Ave Maria"
    return name === name.toUpperCase() ? name.toLowerCase().replace(/\b\w/g, c => c.toUpperCase()) : name;
  }
  return titleFromFileName(fileName);
}

/** The MIDI file's tempo as song tempo points, at song resolution */
function tempoPoints(file: MidiFile, scale: number): TempoPoint[] {
  return file.tempo.map(([tick, bpm]) => [Math.round(tick * scale), Math.round(bpm * 100) / 100]);
}

/** Pans spread across the stereo field, low parts in the middle, when the file gives none */
function spreadPans(parts: ImportPart[]): Map<string, number> {
  const pans = new Map<string, number>();
  const placed = parts.filter(p => p.pan === null && p.patch !== 'bass' && !p.drums);
  placed.forEach((p, i) => {
    const n = placed.length;
    pans.set(p.id, n < 2 ? 0 : Math.round((-0.4 + (0.8 * i) / (n - 1)) * 100) / 100);
  });
  for (const p of parts) if (p.pan !== null) pans.set(p.id, Math.round(((p.pan - 64) / 63) * 100) / 100);
  return pans;
}

function convertNotes(notes: MidiNote[], scale: number, offset = 0): Note[] {
  return notes.map(n => [Math.round(n.tick * scale) + offset, Math.max(1, Math.round(n.length * scale)), n.key, n.velocity]);
}

function trackId(name: string, taken: Set<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 16) || 'track';
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  taken.add(id);
  return id;
}

/** The patch to use for a choice: one already in the song, else a starter patch */
function resolvePatch(name: string, song: Song | null): AnyPatch {
  return song?.patches[name] ?? structuredClone(STARTER_PATCHES[name as keyof typeof STARTER_PATCHES]) ?? structuredClone(STARTER_PATCHES.lead);
}

/** Sends in the house style: strings through the ensemble chorus, the melody into the delay, everything into the reverb */
function routeTrack(track: Track, layer: string): Edge[] {
  if (track.patch === 'string' || track.patch === 'pad') return [[track.id, 'ensemble']];
  const edges: Edge[] = [
    [track.id, 'master'],
    [track.id, 'reverb', 0.2],
  ];
  if (layer === 'melody') edges.push([track.id, 'delay', 0.2]);
  return edges;
}

/** A new song from a MIDI file */
export function importSong(file: MidiFile, parts: ImportPart[], options: ImportOptions): Song {
  const scale = SONG_PPQ / file.ppq;
  const pans = spreadPans(parts);
  const kept = parts.filter(p => options.parts[p.id]?.keep);
  const taken = new Set(['master', 'delay', 'reverb', 'ensemble']);
  const patches: Record<string, AnyPatch> = {};
  const tracks: Track[] = [];
  const edges: Edge[] = [];
  for (const part of kept) {
    const choice = options.parts[part.id];
    patches[choice.patch] ??= resolvePatch(choice.patch, null);
    const track: Track = { id: trackId(choice.name, taken), name: choice.name, patch: choice.patch, layer: part.layer, notes: convertNotes(part.notes, scale) };
    if (part.volume !== null && part.volume !== 127) track.gain = Math.round((part.volume / 127) ** 2 * 100) / 100;
    const pan = pans.get(part.id) ?? 0;
    if (pan) track.pan = pan;
    tracks.push(track);
    edges.push(...routeTrack(track, part.layer));
  }
  edges.push(['ensemble', 'master'], ['ensemble', 'reverb', 0.2], ['delay', 'master', 0.5], ['reverb', 'master']);

  const meter = file.meter.map(([tick, beats, unit]) => [Math.round(tick * scale), beats, unit] as [number, number, number]);
  const song: Song = {
    version: 1,
    title: options.title || 'Imported',
    source: [`Imported from ${options.fileName}`, ...file.text].join('; '),
    seed: Math.floor(Math.random() * 1e6),
    ppq: SONG_PPQ,
    tempo: options.tempo === 'file' ? tempoPoints(file, scale) : [[0, options.tempo]],
    meter,
    patches,
    tracks,
    nodes: {
      delay: { type: 'delay', time: '1/8.', feedback: 0.3, pingPong: true, tone: 2600, lowCut: 150 },
      reverb: { type: 'reverb', decay: 3.2, size: 0.8, damping: 0.6, preDelay: 0.02, lowCut: 120 },
      ensemble: { type: 'chorus', rate: 0.45, depth: 2.5, delay: 9, voices: 3, mix: 0.5 },
    },
    edges,
  };
  // End on the bar line after the last note; meter changes from there on (some files end with one) go
  song.end = barStart(song.ppq, song.meter, songEnd(song), 'after');
  song.meter = song.meter.filter(([tick], i) => i === 0 || tick < song.end!);
  return song;
}

/**
 * Add a file's parts to an existing song, starting at a tick. The song's
 * own tempo and meter stay; the parts' notes keep their beats.
 */
export function addParts(song: Song, file: MidiFile, parts: ImportPart[], choices: Record<string, PartChoice>, at: number): Song {
  const scale = song.ppq / file.ppq;
  const pans = spreadPans(parts);
  const taken = new Set([...song.tracks.map(t => t.id), ...Object.keys(song.nodes), 'master']);
  const patches = { ...song.patches };
  const tracks = [...song.tracks];
  const edges = [...song.edges];
  // Route like the song's first track, if it has one; otherwise straight to master
  const model = song.tracks[0] ? song.edges.filter(e => e[0] === song.tracks[0].id) : [];
  for (const part of parts) {
    const choice = choices[part.id];
    if (!choice?.keep) continue;
    patches[choice.patch] ??= resolvePatch(choice.patch, song);
    const track: Track = { id: trackId(choice.name, taken), name: choice.name, patch: choice.patch, layer: part.layer, notes: convertNotes(part.notes, scale, at) };
    const pan = pans.get(part.id) ?? 0;
    if (pan) track.pan = pan;
    tracks.push(track);
    edges.push(...(model.length ? model.map(([, to, gain]): Edge => (gain === undefined ? [track.id, to] : [track.id, to, gain])) : [[track.id, 'master'] as Edge]));
  }
  const next = { ...song, patches, tracks, edges };
  // Grow the song if the new notes run past its end
  if (song.end !== undefined) {
    const { end: _, ...open } = next;
    const needed = songEnd(open);
    if (needed > song.end) next.end = barStart(next.ppq, next.meter, needed, 'after');
  }
  return next;
}

/** The starter patches, for the dialog's patch lists */
export const STARTER_NAMES = Object.keys(STARTER_PATCHES);
