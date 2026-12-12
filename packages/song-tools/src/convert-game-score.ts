import { beatsToNoteValue, type Edge, type FxNode, type Note, type Song, type Track } from '@basementuniverse/song-runtime';
import { STARTER_PATCHES, type InstrumentName } from './starter-patches';

// Converts the Portal game's music (a score JSON from web/music plus its
// arrangement from web/src/audio/synth/score.ts) into a song. The result
// plays the same notes on the same kinds of instruments, through the same
// kind of effects:
//
// - Repeated sections are unfolded into plain notes.
// - The generated harmony pad is worked out with the game's own algorithm
//   and written out as a real "Pad" track.
// - The arrangement's BPM replaces the score's tempo.
// - Strings and the pad go through an ensemble chorus, which the game didn't have.

export interface GameScore {
  source: string;
  ppq: number;
  tempos: [number, number][];
  meter: [number, number];
  parts: { name: string; notes: [number, number, number, number][] }[];
}

export interface GamePart {
  instrument: InstrumentName;
  layer: string;
  gain?: number;
  pan?: number;
  transpose?: number;
  delay?: number;
}

export interface GameArrangement {
  id: string;
  title: string;
  composer: string;
  source: string;
  bpm: number;
  sections?: [number, number][];
  parts: (GamePart | null)[];
  pad?: { every: number; gain: number; low: number; high: number };
  reverb: number;
  delayBeats: number;
}

export interface ConvertOptions {
  /** Track names by part name, such as { v1: 'Viola 1' } */
  names?: Record<string, string>;
  /** Master gain; 1 by default */
  masterGain?: number;
  seed?: number;
}

/**
 * The game's reverb used Chrome's normalised convolver, which comes out
 * about 6 dB quieter than this runtime's unit-energy impulse; scale the
 * game's reverb level by this to keep the same balance.
 */
const REVERB_MATCH = 0.5;

/** Instruments that go through the ensemble chorus */
const ENSEMBLE: InstrumentName[] = ['string', 'pad'];

type RawNote = { tick: number; length: number; key: number; velocity: number; part: number };

/** The score's notes in playing order: each section in turn, or the whole score once */
function unfold(score: GameScore, arrangement: GameArrangement): { raw: RawNote[]; end: number } {
  const all: RawNote[] = [];
  score.parts.forEach((part, index) => {
    for (const [tick, length, key, velocity] of part.notes) all.push({ tick, length, key, velocity, part: index });
  });
  const scoreEnd = Math.max(...all.map(n => n.tick + n.length));
  const sections = arrangement.sections
    ? arrangement.sections.map(([from, to]) => [from * score.ppq, to * score.ppq])
    : [[0, scoreEnd]];
  const raw: RawNote[] = [];
  let offset = 0;
  for (const [from, to] of sections) {
    for (const n of all) {
      if (n.tick >= from && n.tick < to) raw.push({ ...n, tick: n.tick - from + offset, length: Math.min(n.length, to - n.tick) });
    }
    offset += to - from;
  }
  return { raw, end: offset };
}

/**
 * The game's pad: in each window, the three pitch classes sounding longest
 * (the lowest note counts double, as it's usually the root), voiced close
 * together in a middle register, and held across windows where they don't
 * change. Ported as-is from score.ts, in ticks.
 */
function padNotes(raw: RawNote[], end: number, ppq: number, pad: NonNullable<GameArrangement['pad']>): Note[] {
  const window = pad.every * ppq;
  const notes: Note[] = [];
  let held = new Map<number, Note>();
  for (let start = 0; start < end; start += window) {
    const counts = new Map<number, number>();
    let lowest = Infinity;
    for (const n of raw) if (n.tick < start + window && n.tick + n.length > start) lowest = Math.min(lowest, n.key);
    for (const n of raw) {
      const overlap = Math.min(n.tick + n.length, start + window) - Math.max(n.tick, start);
      if (overlap > 0) {
        const weight = n.key === lowest ? 2 : 1;
        counts.set(n.key % 12, (counts.get(n.key % 12) || 0) + overlap * weight);
      }
    }
    const classes = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([pc]) => pc);
    const next = new Map<number, Note>();
    if (classes.length >= 2) {
      for (const pc of classes) {
        let key = pad.low + ((((pc - pad.low) % 12) + 12) % 12);
        if (key > pad.high) key -= 12;
        const previous = held.get(key);
        if (previous) {
          previous[1] += window;
          next.set(key, previous);
        } else {
          const note: Note = [start, window, key, Math.round(0.6 * 127)];
          notes.push(note);
          next.set(key, note);
        }
      }
    }
    held = next;
  }
  return notes.sort((a, b) => a[0] - b[0] || a[2] - b[2]);
}

function trackId(name: string, index: number, taken: Set<string>): string {
  let id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (!id || /^new$/.test(id) || taken.has(id)) id = `part${index + 1}`;
  taken.add(id);
  return id;
}

function trackName(name: string, index: number): string {
  const clean = name.replace(/[\\:]/g, '').trim();
  return !clean || clean === 'new' ? `Part ${index + 1}` : clean[0].toUpperCase() + clean.slice(1);
}

export function convertGameScore(score: GameScore, arrangement: GameArrangement, options: ConvertOptions = {}): Song {
  const { raw, end } = unfold(score, arrangement);
  const tracks: Track[] = [];
  const edges: Edge[] = [];
  const used = new Set<InstrumentName>();
  const taken = new Set<string>();
  let ensemble = false;

  const route = (id: string, instrument: InstrumentName, delay: number) => {
    if (ENSEMBLE.includes(instrument)) {
      edges.push([id, 'ensemble']);
      ensemble = true;
    } else {
      edges.push([id, 'master']);
      edges.push([id, 'reverb', round(arrangement.reverb * REVERB_MATCH)]);
    }
    if (delay > 0) edges.push([id, 'delay', delay]);
  };

  arrangement.parts.forEach((part, index) => {
    if (!part) return;
    const scorePart = score.parts[index];
    const id = trackId(scorePart.name, index, taken);
    used.add(part.instrument);
    const notes: Note[] = raw.filter(n => n.part === index).map(n => [n.tick, n.length, n.key, n.velocity]);
    tracks.push({
      id,
      name: options.names?.[scorePart.name] ?? trackName(scorePart.name, index),
      patch: part.instrument,
      layer: part.layer,
      gain: part.gain ?? 1,
      pan: part.pan ?? 0,
      ...(part.transpose ? { transpose: part.transpose } : {}),
      notes,
    });
    route(id, part.instrument, part.delay ?? 0);
  });

  if (arrangement.pad) {
    used.add('pad');
    tracks.push({
      id: taken.has('pad') ? 'pad-generated' : 'pad',
      name: 'Pad',
      patch: 'pad',
      layer: 'pad',
      gain: arrangement.pad.gain,
      pan: 0,
      notes: padNotes(raw, end, score.ppq, arrangement.pad),
    });
    route(tracks[tracks.length - 1].id, 'pad', 0);
  }

  const nodes: Record<string, FxNode> = {
    delay: {
      type: 'delay',
      time: beatsToNoteValue(arrangement.delayBeats),
      feedback: 0.35,
      pingPong: true,
      tone: 2600,
      lowCut: 150,
      wow: { rate: 0.3, depth: 1.2 },
    },
    reverb: { type: 'reverb', decay: 3.4, size: 0.8, damping: 0.6, preDelay: 0.02, lowCut: 120 },
  };
  if (ensemble) {
    nodes.ensemble = { type: 'chorus', rate: 0.45, depth: 2.5, delay: 9, voices: 3, mix: 0.5 };
    edges.push(['ensemble', 'master'], ['ensemble', 'reverb', round(arrangement.reverb * REVERB_MATCH)]);
  }
  edges.push(['delay', 'master', 0.5], ['reverb', 'master']);

  const patches = Object.fromEntries([...used].map(name => [name, structuredClone(STARTER_PATCHES[name])]));

  return {
    version: 1,
    title: arrangement.title,
    composer: arrangement.composer,
    source: arrangement.source,
    seed: options.seed ?? 1,
    ppq: score.ppq,
    tempo: [[0, arrangement.bpm]],
    meter: [[0, score.meter[0], score.meter[1]]],
    end,
    markers: [{ tick: 0, name: 'Start' }],
    patches,
    tracks,
    nodes,
    edges,
    master: { gain: options.masterGain ?? 1, limiter: true },
  };
}

const round = (v: number) => Math.round(v * 1000) / 1000;
