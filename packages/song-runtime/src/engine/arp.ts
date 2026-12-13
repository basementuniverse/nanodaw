import { noteValueToBeats } from '../format/note-value';
import type { Arp, ArpMode, Note, Tick } from '../format/types';
import { hash } from '../util/random';

// The arpeggiator: a note effect that turns held keys into a pattern. Songs
// keep the keys as they were held; the pattern is made as the song plays
// (`arpeggiate`), so changing it changes every phrase. The DAW's live input
// uses the same step logic (`ArpPicker`, `arpRhythm`, `arpFirstStep`), so
// what you hear while playing is what plays back.

export const ARP_MODES: ArpMode[] = ['up', 'down', 'updown', 'downup', 'played', 'random', 'chord'];

/** Built-in rhythms for `Arp.steps`, by name; the first is the default */
export const ARP_RHYTHMS: { name: string; steps: string }[] = [
  { name: 'Every step', steps: 'x' },
  { name: 'Accent the beat', steps: 'Xxxx' },
  { name: 'Off-beats', steps: '-x' },
  { name: 'Pairs', steps: 'xx-x' },
  { name: 'Gallop', steps: 'x_xx' },
  { name: 'Reverse gallop', steps: 'xxx_' },
  { name: 'Tresillo (3+3+2)', steps: 'X__x__x_' },
  { name: 'Five in eight', steps: 'x-xx-xx-' },
  { name: 'Son clave', steps: 'X--x--x---x-x---' },
  { name: 'Pulse and rest', steps: 'xxxx----' },
];

export const DEFAULT_ARP: Arp = { mode: 'up', rate: '1/16' };

/** Ticks in one step */
export function arpStepTicks(arp: Arp, ppq: number): Tick {
  return Math.max(1, Math.round(noteValueToBeats(arp.rate) * ppq));
}

/** The rhythm's step at a grid index (`tick / step`): 'x', 'X', '-' or '_' */
export function arpRhythm(arp: Arp, index: number): string {
  const steps = arp.steps || 'x';
  return steps[((index % steps.length) + steps.length) % steps.length];
}

/** The grid index of a phrase's first step: the nearest step to where it starts */
export function arpFirstStep(start: Tick, step: Tick): number {
  return Math.round(start / step);
}

/** How long a step's note lasts, over `span` ticks (one step, or several tied) */
export function arpNoteLength(arp: Arp, span: number, step: number): number {
  const gate = Math.min(1, Math.max(0.05, arp.gate ?? 0.5));
  return Math.max(1, span - (1 - gate) * Math.min(step, span));
}

/** An accented step's velocity */
export function arpAccent(velocity: number): number {
  return Math.min(127, Math.round(velocity * 1.3));
}

/** A key held down, for the picker */
export interface ArpHeld {
  key: number;
  velocity: number;
  /** Press order: earlier is smaller */
  order: number;
}

export interface ArpPick<T extends ArpHeld> {
  /** The key to play, with any octave added */
  key: number;
  held: T;
}

/**
 * Picks each played step's keys from those held, for one phrase (from the
 * first key down until the last one up). It remembers the last key it
 * played, not a position in a list, so keys added or let go mid-phrase
 * carry the pattern on smoothly.
 */
export class ArpPicker {
  private last: number | null = null;
  private dir: 1 | -1 = 1;
  private count = 0;

  public constructor(private readonly arp: Arp) {}

  /** Steps played so far in this phrase */
  public get played(): number {
    return this.count;
  }

  /** The octave chord mode's next step plays at, in octaves up */
  public get chordOctave(): number {
    return this.count % octaves(this.arp);
  }

  /** The keys of the next played step. `tick` seeds random mode */
  public pick<T extends ArpHeld>(held: T[], tick: Tick): ArpPick<T>[] {
    if (!held.length) return [];
    const { mode } = this.arp;
    if (mode === 'chord') {
      const shift = 12 * this.chordOctave;
      this.count++;
      return held.filter(h => h.key + shift <= 127).map(h => ({ key: h.key + shift, held: h }));
    }

    // Every held key in every octave; one entry per pitch (the earliest held)
    const pool: ArpPick<T>[] = [];
    const seen = new Set<number>();
    const byOrder = [...held].sort((a, b) => a.order - b.order);
    for (let o = 0; o < octaves(this.arp); o++) {
      for (const h of byOrder) {
        const key = h.key + 12 * o;
        if (key > 127 || seen.has(key)) continue;
        seen.add(key);
        pool.push({ key, held: h });
      }
    }
    // Played keeps press order (octave by octave); the rest go low to high
    if (mode !== 'played') pool.sort((a, b) => a.key - b.key);
    const first = this.last === null;
    const last = this.last ?? 0;
    const above = () => pool.find(p => p.key > last);
    const below = () => [...pool].reverse().find(p => p.key < last);
    let pick: ArpPick<T>;
    switch (mode) {
      case 'up':
        pick = (!first && above()) || pool[0];
        break;
      case 'down':
        pick = (!first && below()) || pool[pool.length - 1];
        break;
      case 'updown':
      case 'downup': {
        if (first) {
          this.dir = mode === 'updown' ? 1 : -1;
          pick = this.dir > 0 ? pool[0] : pool[pool.length - 1];
          break;
        }
        const next = () => (this.dir > 0 ? above() : below());
        let found = next();
        if (!found) {
          this.dir = this.dir > 0 ? -1 : 1;
          found = next();
        }
        pick = found ?? pool.find(p => p.key === last) ?? pool[0];
        break;
      }
      case 'played':
        pick = pool[this.count % pool.length];
        break;
      case 'random':
        pick = pool[hash('arp', tick) % pool.length];
        break;
    }
    this.last = pick.key;
    this.count++;
    return [pick];
  }
}

function octaves(arp: Arp): number {
  return Math.max(1, Math.min(4, Math.round(arp.octaves ?? 1)));
}

interface Source extends ArpHeld {
  start: Tick;
  end: Tick;
}

/**
 * A track's notes through its arpeggiator, as it plays them. Notes that
 * overlap make a phrase (as keys held together do); a phrase plays from its
 * first note's start until its last note ends, and each note it makes ends
 * by the time the key it came from is let go. Returns notes in start order.
 */
export function arpeggiate(notes: Note[], arp: Arp, ppq: number): Note[] {
  if (arp.bypass) return notes;
  const step = arpStepTicks(arp, ppq);
  const sorted = notes.filter(n => n[1] > 0).sort((a, b) => a[0] - b[0] || a[2] - b[2]);
  const out: Note[] = [];
  for (let i = 0; i < sorted.length; ) {
    // A phrase: notes that each overlap the ones before
    let end = sorted[i][0] + sorted[i][1];
    let j = i + 1;
    while (j < sorted.length && sorted[j][0] < end) end = Math.max(end, sorted[j][0] + sorted[j++][1]);
    const sources = sorted.slice(i, j).map(([start, length, key, velocity], order): Source => ({ start, end: start + length, key, velocity, order }));
    phrase(sources, arp, step, out);
    i = j;
  }
  return out.sort((a, b) => a[0] - b[0] || a[2] - b[2]);
}

/** A played step and the steps tied to it */
interface Group {
  start: Tick;
  /** Where its last step ends */
  end: Tick;
  picks: ArpPick<Source>[];
  accent: boolean;
  /** Chord mode: what's added to keys that join it */
  shift: number;
}

function phrase(sources: Source[], arp: Arp, step: Tick, out: Note[]) {
  const start = sources[0].start;
  const end = Math.max(...sources.map(s => s.end));
  const first = arpFirstStep(start, step);
  const picker = new ArpPicker(arp);
  let group: Group | null = null;

  const close = () => {
    if (!group) return;
    const g = group;
    group = null;
    const length = arpNoteLength(arp, g.end - g.start, step);
    const velocity = (v: number) => (g.accent ? arpAccent(v) : v);
    for (const { key, held } of g.picks) {
      const until = Math.min(g.start + length, held.end);
      out.push([g.start, Math.max(1, Math.round(until - g.start)), key, velocity(held.velocity)]);
    }
    if (arp.mode !== 'chord' || !g.picks.length) return;
    // Keys that go down while a chord sounds join it straight away
    for (const s of sources) {
      if (s.start <= g.start || s.start >= g.start + length || s.key + g.shift > 127) continue;
      const until = Math.min(g.start + length, s.end);
      out.push([s.start, Math.max(1, Math.round(until - s.start)), s.key + g.shift, velocity(s.velocity)]);
    }
  };

  for (let k = first; ; k++) {
    const at = k === first ? start : k * step;
    if (at >= end) break;
    const stepEnd = (k + 1) * step;
    let kind = arpRhythm(arp, k);
    if (k === first && kind === '_') kind = 'x';
    if (kind === '_') {
      if (group) (group as Group).end = stepEnd;
      continue;
    }
    close();
    if (kind === '-') continue;
    const held = sources.filter(s => s.start <= at && s.end > at);
    const shift = 12 * picker.chordOctave;
    group = { start: at, end: stepEnd, picks: picker.pick(held, at), accent: kind === 'X', shift };
  }
  close();
}
