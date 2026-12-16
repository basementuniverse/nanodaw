import { fmAlgorithm, fxValues, noteValues, type AnyPatch, type FmPatch, type FxNode, type LfoTarget, type Patch, type Song } from '@basementuniverse/song-runtime';
import { setMasterGain, setPatchValue, setZone, updateTrack, type Path } from '../state/edits';
import { macroName, macroPath, setMacroValue } from '../state/macro-edits';
import { setEdgeGain, setFxValue } from '../state/fx-edits';
import { bipolarScale, curveScale, faderGain, formatDb, formatPan, linear, logScale, type Scale } from '../ui/controls';
import { cents, decibels, hertz, level, millis, octaves, percent, quality, seconds, signed } from './format';

// Every value in a song that can move while it plays: what automation
// lanes, macros and MIDI learn can drive. Each has the param path the
// runtime knows it by ("lead.filter.cutoff", "reverb.mix", "lead>delay",
// "master.gain"), a range for knobs and lanes, and how to read and write
// it in the song. Some synth values (envelopes, velocity and key response,
// glide) are "note values": each note takes the value as it starts.
//
// Left out on purpose: choices and counts (waves, filter types and slopes,
// voices, unison voices, octave and semitone, LFO targets, algorithm, delay
// ping-pong, chorus voices, phaser stages), which aren't a continuous
// value; and a reverb's decay, size and damping, which shape its impulse
// response: changing one renders a new one, which can't be done smoothly
// while it plays.

export interface Range {
  scale: Scale;
  default: number;
  format: (v: number) => string;
  step?: number;
  bipolar?: boolean;
}

export interface ParamInfo extends Range {
  path: string;
  /** Who it belongs to: a track's name, an effect's id, "Master" */
  group: string;
  label: string;
  /** Read as each note starts, rather than moving notes already sounding */
  note?: boolean;
  /** The value in the song; NaN when it's tempo-synced (a note value) */
  read(song: Song): number;
  write(song: Song, value: number): Song;
}

const PERCENT: Range = { scale: linear(0, 1), default: 0.5, format: percent };
const MIX: Range = { ...PERCENT, default: 1 };
const GAIN: Range = { scale: faderGain, default: 1, format: formatDb };
const CUTOFF: Range = { scale: logScale(20, 20000), default: 1200, format: hertz };
const RESONANCE: Range = { scale: logScale(0.3, 24), default: 0.7071, format: quality };
const LFO_RATE: Range = { scale: logScale(0.02, 40), default: 2, format: hertz };
const LOW_CUT: Range = { scale: logScale(20, 2000), default: 20, format: hertz };
const TONE: Range = { scale: logScale(200, 20000), default: 20000, format: hertz };
/** Unison: the detune spread in cents, the stereo spread, and the outer copies' level */
export const UNISON_DETUNE: Range = { scale: curveScale(0, 100, 2), default: 20, format: v => `${Math.round(v)} ct` };
export const UNISON_STEREO: Range = { scale: linear(0, 1), default: 0.5, format: percent };
export const UNISON_BLEND: Range = { scale: linear(0, 1), default: 1, format: percent };
/** An EQ's cuts */
const CUT: Range = { scale: logScale(20, 20000), default: 30, format: hertz };
/** Envelope stage times, and sustain levels */
export const ENV_TIME: Range = { scale: curveScale(0, 10, 3), default: 0.01, format: seconds };
export const SUSTAIN: Range = { scale: linear(0, 1), default: 0.7, format: percent };

/** LFO amounts in a patch: range and units per target */
export function lfoAmountRange(target: LfoTarget): Range {
  switch (target) {
    case 'pitch':
      return { scale: bipolarScale(1200, 3), default: 0, format: cents, bipolar: true };
    case 'cutoff':
      return { scale: bipolarScale(4, 2), default: 0, format: octaves, bipolar: true };
    case 'resonance':
      return { scale: bipolarScale(12, 2), default: 0, format: v => signed(v, 1, ' Q'), bipolar: true };
    case 'amp':
    case 'pan':
    case 'position':
      return { scale: linear(0, 1), default: 0, format: percent };
    case 'op1.level':
    case 'op2.level':
    case 'op3.level':
    case 'op4.level':
      return { scale: curveScale(0, 4, 2), default: 0, format: v => v.toFixed(2) };
    default:
      return { scale: linear(0, target.endsWith('width') ? 0.5 : 1), default: 0, format: percent };
  }
}

/** Ranges for each effect's live values, by type and name */
export const FX_RANGES: Record<FxNode['type'], Record<string, Range & { label: string }>> = {
  bus: { gain: { ...GAIN, label: 'Level' } },
  delay: {
    time: { scale: curveScale(0.01, 2, 2), default: 0.375, format: seconds, label: 'Time' },
    feedback: { scale: linear(0, 0.95), default: 0.4, format: percent, label: 'Feedback' },
    tone: { ...TONE, label: 'Tone' },
    lowCut: { ...LOW_CUT, label: 'Low cut' },
    mix: { ...MIX, label: 'Mix' },
    'wow.rate': { scale: logScale(0.05, 10), default: 0.5, format: hertz, label: 'Wow rate' },
    'wow.depth': { scale: curveScale(0, 20, 2), default: 1, format: millis, label: 'Wow depth' },
  },
  reverb: {
    lowCut: { ...LOW_CUT, label: 'Low cut' },
    preDelay: { scale: curveScale(0, 0.25, 2), default: 0, format: seconds, label: 'Pre-delay' },
    mix: { ...MIX, label: 'Mix' },
  },
  chorus: {
    rate: { scale: logScale(0.02, 10), default: 0.6, format: hertz, label: 'Rate' },
    depth: { scale: curveScale(0, 30, 2), default: 3, format: millis, label: 'Depth' },
    delay: { scale: linear(1, 50), default: 12, format: millis, label: 'Delay' },
    mix: { ...PERCENT, label: 'Mix' },
  },
  filter: {
    cutoff: { ...CUTOFF, label: 'Cutoff' },
    resonance: { ...RESONANCE, label: 'Reso' },
    mix: { ...MIX, label: 'Mix' },
    'lfo.rate': { ...LFO_RATE, default: 0.25, label: 'LFO rate' },
    'lfo.depth': { scale: curveScale(0, 6, 2), default: 1, format: v => `±${v.toFixed(2)} oct`, label: 'LFO depth' },
  },
  eq: {
    lowCut: { ...CUT, label: 'Low cut' },
    highCut: { ...CUT, default: 16000, label: 'High cut' },
    low: { scale: bipolarScale(18, 1), default: 0, format: decibels, bipolar: true, label: 'Low' },
    lowFreq: { scale: logScale(20, 1000), default: 200, format: hertz, label: 'Low freq' },
    mid: { scale: bipolarScale(18, 1), default: 0, format: decibels, bipolar: true, label: 'Mid' },
    midFreq: { scale: logScale(100, 10000), default: 1000, format: hertz, label: 'Mid freq' },
    midQ: { scale: logScale(0.1, 10), default: 0.8, format: quality, label: 'Mid Q' },
    high: { scale: bipolarScale(18, 1), default: 0, format: decibels, bipolar: true, label: 'High' },
    highFreq: { scale: logScale(1000, 20000), default: 5000, format: hertz, label: 'High freq' },
  },
  drive: {
    drive: { scale: logScale(1, 50), default: 4, format: v => `×${v.toFixed(1)}`, label: 'Drive' },
    tone: { scale: logScale(500, 20000), default: 12000, format: hertz, label: 'Tone' },
    level: { scale: curveScale(0, 2, 2), default: 1, format: level, label: 'Level' },
    mix: { ...MIX, label: 'Mix' },
  },
  compressor: {
    threshold: { scale: linear(-60, 0), default: -24, format: v => `${v.toFixed(1).replace('-', '−')} dB`, label: 'Threshold' },
    ratio: { scale: logScale(1, 20), default: 4, format: v => `${v.toFixed(1)}:1`, label: 'Ratio' },
    attack: { scale: curveScale(0, 1, 3), default: 0.01, format: seconds, label: 'Attack' },
    release: { scale: curveScale(0.01, 1, 2), default: 0.25, format: seconds, label: 'Release' },
    knee: { scale: linear(0, 40), default: 6, format: v => `${Math.round(v)} dB`, label: 'Knee' },
    gain: { scale: curveScale(0, 4, 2), default: 1, format: level, label: 'Make-up' },
  },
  phaser: {
    rate: { scale: logScale(0.02, 10), default: 0.3, format: hertz, label: 'Rate' },
    depth: { scale: linear(0, 1), default: 0.6, format: percent, label: 'Depth' },
    frequency: { scale: logScale(100, 5000), default: 800, format: hertz, label: 'Centre' },
    feedback: { scale: linear(0, 0.9), default: 0.3, format: percent, label: 'Feedback' },
    mix: { ...PERCENT, label: 'Mix' },
  },
};

const OSC_NAMES = { osc1: 'Osc 1', osc2: 'Osc 2', osc3: 'Osc 3' } as const;
const OPS = ['op1', 'op2', 'op3', 'op4'] as const;

/** Operator levels: a carrier's is a level, 0 to 1; a modulator's an index, 0 to 10 */
export const CARRIER_LEVEL: Range = { scale: curveScale(0, 1, 2), default: 1, format: level };
export const MOD_INDEX: Range = { scale: curveScale(0, 10, 2), default: 1, format: v => `×${v.toFixed(2)}` };
export const RATIO: Range = { scale: logScale(0.25, 16), default: 1, format: v => `${+v.toFixed(2)}:1` };
const FINE: Range = { scale: bipolarScale(100, 2), default: 0, format: cents, bipolar: true };
const OSC_LEVEL: Range = { scale: curveScale(0, 1, 2), default: 0.5, format: level };

/** Whether an operator is heard in an FM patch's algorithm (otherwise it modulates) */
export function isCarrier(patch: FmPatch, op: number): boolean {
  return fmAlgorithm(patch.algorithm).carriers.includes(op);
}

interface PatchParam {
  name: string;
  label: string;
  at: Path;
  range: Range;
  value: number | string;
  note?: boolean;
}

/** Envelopes in a patch, by where they are: label, and the editor's defaults for decay, sustain and release */
const ENVS: Record<string, [label: string, decay: number, sustain: number, release: number]> = {
  amp: ['Amp', 0.3, 0.7, 0.3],
  'filter.env': ['Filter env', 0.4, 0.2, 0.3],
  'table.env': ['Position env', 0.8, 0.2, 0.5],
  'op1.env': ['Op 1', 0.5, 0.3, 0.4],
  'op2.env': ['Op 2', 0.5, 0.3, 0.4],
  'op3.env': ['Op 3', 0.5, 0.3, 0.4],
  'op4.env': ['Op 4', 0.5, 0.3, 0.4],
};

const NOTE_PARAMS: Record<string, [label: string, range: Range]> = {
  'amp.velocity': ['Amp velocity', { scale: linear(0, 1), default: 0.5, format: percent }],
  'filter.keyTrack': ['Filter key tracking', { scale: linear(0, 1), default: 0, format: percent }],
  'filter.velocity': ['Filter velocity', { scale: curveScale(0, 4, 2), default: 0, format: v => `${v.toFixed(2)} oct` }],
  'filter.env.amount': ['Filter env amount', { scale: bipolarScale(8, 2), default: 0, format: octaves, bipolar: true }],
  'table.env.amount': ['Position env amount', { scale: bipolarScale(1, 1), default: 0, format: v => signed(v * 100, 0, '%'), bipolar: true }],
  glide: ['Glide', { scale: curveScale(0, 1, 2), default: 0, format: seconds }],
  drift: ['Drift', { scale: curveScale(0, 30, 2), default: 0, format: v => `${v.toFixed(1)} ct` }],
};

/** Label and range for one of a patch's note values (see the runtime's `noteValues`) */
function noteParam(patch: Patch, name: string): [label: string, range: Range] | null {
  if (NOTE_PARAMS[name]) return NOTE_PARAMS[name];
  let m = /^(.+)\.(attack|decay|sustain|release)$/.exec(name);
  if (m && ENVS[m[1]]) {
    const [label, decay, sustain, release] = ENVS[m[1]];
    const stage = m[2];
    const range = stage === 'sustain' ? { ...SUSTAIN, default: sustain } : { ...ENV_TIME, default: stage === 'decay' ? decay : stage === 'release' ? release : ENV_TIME.default };
    return [`${label} ${stage}`, range];
  }
  if ((m = /^op(\d)\.(velocity|keyScale)$/.exec(name))) {
    return m[2] === 'velocity'
      ? [`Op ${m[1]} velocity`, { scale: linear(0, 1), default: 0, format: percent }]
      : [`Op ${m[1]} key scaling`, { scale: bipolarScale(2, 1), default: 0, format: v => `${signed(v, 2, '')}/oct`, bipolar: true }];
  }
  if ((m = /^(osc\d)\.unison\.(detune|spread|blend)$/.exec(name))) {
    const osc = patch.type === 'wavetable' ? 'Osc' : OSC_NAMES[m[1] as keyof typeof OSC_NAMES];
    if (m[2] === 'detune') return [`${osc} unison spread`, UNISON_DETUNE];
    return m[2] === 'spread' ? [`${osc} unison stereo`, UNISON_STEREO] : [`${osc} unison blend`, UNISON_BLEND];
  }
  if ((m = /^lfo(\d)\.(delay|fade)$/.exec(name))) {
    return [`LFO ${m[1]} ${m[2]}`, { scale: curveScale(0, 4, 2), default: 0, format: seconds }];
  }
  return null;
}

/** The patch values the runtime can change live, with where each lives in the patch */
function patchParams(patch: Patch): PatchParam[] {
  const list: PatchParam[] = [];
  if (patch.filter) {
    list.push(
      { name: 'filter.cutoff', label: 'Cutoff', at: ['filter', 'cutoff'], range: CUTOFF, value: patch.filter.cutoff },
      { name: 'filter.resonance', label: 'Resonance', at: ['filter', 'resonance'], range: RESONANCE, value: patch.filter.resonance ?? 0.7071 },
    );
  }
  list.push({ name: 'amp.level', label: 'Amp level', at: ['amp', 'level'], range: { scale: curveScale(0, 1, 2), default: 0.4, format: level }, value: patch.amp.level });
  if (patch.type === 'subtractive') {
    for (const name of ['osc1', 'osc2', 'osc3'] as const) {
      const osc = patch[name];
      if (!osc) continue;
      const label = OSC_NAMES[name];
      list.push({ name: `${name}.level`, label: `${label} level`, at: [name, 'level'], range: OSC_LEVEL, value: osc.level });
      if (osc.wave !== 'noise') list.push({ name: `${name}.detune`, label: `${label} fine`, at: [name, 'detune'], range: FINE, value: osc.detune ?? 0 });
      if (osc.wave === 'pulse') {
        list.push({ name: `${name}.width`, label: `${label} width`, at: [name, 'width'], range: { scale: linear(0.02, 0.98), default: 0.5, format: percent }, value: osc.width ?? 0.5 });
      }
    }
  } else if (patch.type === 'fm') {
    OPS.forEach((name, i) => {
      const op = patch[name];
      if (!op) return;
      const label = `Op ${i + 1}`;
      const carrier = isCarrier(patch, i + 1);
      list.push(
        { name: `${name}.level`, label: `${label} ${carrier ? 'level' : 'index'}`, at: [name, 'level'], range: carrier ? CARRIER_LEVEL : MOD_INDEX, value: op.level },
        { name: `${name}.ratio`, label: `${label} ratio`, at: [name, 'ratio'], range: RATIO, value: op.ratio },
        { name: `${name}.detune`, label: `${label} fine`, at: [name, 'detune'], range: FINE, value: op.detune ?? 0 },
      );
    });
  } else {
    list.push(
      { name: 'table.position', label: 'Position', at: ['table', 'position'], range: { scale: linear(0, 1), default: 0, format: percent }, value: patch.table.position },
      { name: 'osc1.level', label: 'Osc level', at: ['osc1', 'level'], range: OSC_LEVEL, value: patch.osc1.level },
      { name: 'osc1.detune', label: 'Osc fine', at: ['osc1', 'detune'], range: FINE, value: patch.osc1.detune ?? 0 },
    );
  }
  for (const name of ['lfo1', 'lfo2'] as const) {
    const lfo = patch[name];
    if (!lfo) continue;
    const label = name === 'lfo1' ? 'LFO 1' : 'LFO 2';
    list.push({ name: `${name}.rate`, label: `${label} rate`, at: [name, 'rate'], range: LFO_RATE, value: lfo.rate });
    lfo.to.forEach(([target, amount], i) => {
      list.push({ name: `${name}.${target}`, label: `${label} → ${target}`, at: [name, 'to', i, 1], range: lfoAmountRange(target), value: amount });
    });
  }
  // Values each note takes as it starts: the runtime decides which there are
  for (const [name, value] of noteValues(patch)) {
    const known = noteParam(patch, name);
    if (known) list.push({ name, label: known[0], at: name.split('.'), range: known[1], value, note: true });
  }
  return list;
}

/** The param name ("filter.cutoff", "lfo1.pitch") of a value at a path in a patch, if it can move live */
export function patchParamName(patch: Patch, at: Path): string | null {
  const key = at.join('.');
  return patchParams(patch).find(p => p.at.join('.') === key)?.name ?? null;
}

const numeric = (v: unknown) => (typeof v === 'number' ? v : NaN);

/** Every automatable value in the song, grouped: tracks (mix, then patch), effects, sends, master */
export function songParams(song: Song): ParamInfo[] {
  const params: ParamInfo[] = [];
  for (const track of song.tracks) {
    const id = track.id;
    const group = track.name;
    const trackOf = (s: Song) => s.tracks.find(t => t.id === id);
    params.push({
      ...GAIN,
      path: `${id}.gain`,
      group,
      label: 'Level',
      read: s => trackOf(s)?.gain ?? 1,
      write: (s, v) => updateTrack(s, id, { gain: v }),
    });
    params.push({
      scale: linear(-1, 1),
      default: 0,
      format: formatPan,
      bipolar: true,
      path: `${id}.pan`,
      group,
      label: 'Pan',
      read: s => trackOf(s)?.pan ?? 0,
      write: (s, v) => updateTrack(s, id, { pan: v }),
    });
    const patch = song.patches[track.patch];
    if (!patch) continue;
    if (patch.type !== 'stack') {
      synthParams(params, patch, `${id}.`, group, '', s => {
        const name = trackOf(s)?.patch;
        return name ? { name, patch: s.patches[name] } : null;
      });
      continue;
    }
    // A stack: each zone's level and pan, then its synth's values
    for (const zone of patch.zones) {
      const synth = song.patches[zone.patch];
      if (!synth || synth.type === 'stack') continue;
      const zoneId = zone.id;
      const at = `${id}.${zoneId}`;
      const zoneOf = (s: Song) => {
        const stack = trackOf(s) && s.patches[trackOf(s)!.patch];
        const z = stack?.type === 'stack' ? stack.zones.find(z => z.id === zoneId) : undefined;
        return z && stack ? { zone: z, stack: trackOf(s)!.patch } : null;
      };
      params.push({
        ...GAIN,
        path: `${at}.gain`,
        group,
        label: `${zoneId} level`,
        read: s => zoneOf(s)?.zone.gain ?? 1,
        write: (s, v) => {
          const z = zoneOf(s);
          return z ? setZone(s, z.stack, zoneId, { gain: v }) : s;
        },
      });
      params.push({
        scale: linear(-1, 1),
        default: 0,
        format: formatPan,
        bipolar: true,
        path: `${at}.pan`,
        group,
        label: `${zoneId} pan`,
        read: s => zoneOf(s)?.zone.pan ?? 0,
        write: (s, v) => {
          const z = zoneOf(s);
          return z ? setZone(s, z.stack, zoneId, { pan: v }) : s;
        },
      });
      synthParams(params, synth, `${at}.`, group, `${zoneId} · `, s => {
        const name = zoneOf(s)?.zone.patch;
        return name ? { name, patch: s.patches[name] } : null;
      });
    }
  }
  for (const [id, node] of Object.entries(song.nodes)) {
    const ranges = FX_RANGES[node.type];
    for (const [name] of fxValues(node)) {
      const range = ranges[name];
      if (!range) continue;
      params.push({
        ...range,
        path: `${id}.${name}`,
        group: id,
        read: s => {
          const n = s.nodes[id];
          return numeric(n && fxValues(n).find(([key]) => key === name)?.[1]);
        },
        write: (s, v) => setFxValue(s, id, name, v),
      });
    }
  }
  for (const [from, to] of song.edges) {
    params.push({
      ...GAIN,
      path: `${from}>${to}`,
      group: 'Sends',
      label: `${nameOf(song, from)} → ${nameOf(song, to)}`,
      read: s => s.edges.find(([a, b]) => a === from && b === to)?.[2] ?? 1,
      write: (s, v) => setEdgeGain(s, from, to, v),
    });
  }
  params.push({
    ...GAIN,
    path: 'master.gain',
    group: 'Master',
    label: 'Level',
    read: s => s.master?.gain ?? 1,
    write: (s, v) => setMasterGain(s, v),
  });
  for (const macro of song.macros ?? []) {
    const id = macro.id;
    params.push({
      ...MACRO,
      path: macroPath(id),
      group: 'Macros',
      label: macroName(macro),
      read: s => s.macros?.find(m => m.id === id)?.value ?? NaN,
      write: (s, v) => setMacroValue(s, id, v),
    });
  }
  return params;
}

/** A macro's own value: 0 to 1 */
export const MACRO: Range = { scale: linear(0, 1), default: 0.5, format: percent };

/**
 * A synth patch's values, with paths under `prefix` ("lead." or
 * "lead.pad."). `source` finds the patch in a song, by name, so reads and
 * writes follow whatever patch the track (or zone) plays then.
 */
function synthParams(
  params: ParamInfo[],
  patch: Patch,
  prefix: string,
  group: string,
  labelPrefix: string,
  source: (song: Song) => { name: string; patch: AnyPatch | undefined } | null,
) {
  for (const p of patchParams(patch)) {
    params.push({
      ...p.range,
      path: `${prefix}${p.name}`,
      group,
      label: `${labelPrefix}${p.label}`,
      note: p.note,
      read: s => {
        const current = source(s)?.patch;
        return numeric(current && current.type !== 'stack' ? patchParams(current).find(q => q.name === p.name)?.value : undefined);
      },
      write: (s, v) => {
        const found = source(s);
        return found ? setPatchValue(s, found.name, p.at, v) : s;
      },
    });
  }
}

/** One param by path, or null if the song has no such value */
export function paramInfo(song: Song, path: string): ParamInfo | null {
  return songParams(song).find(p => p.path === path) ?? null;
}

/** A track's name, an effect's id, or "Master" */
export function nameOf(song: Song, id: string): string {
  if (id === 'master') return 'Master';
  return song.tracks.find(t => t.id === id)?.name ?? id;
}
