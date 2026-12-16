import { livePaths } from '../engine/paths';
import { isNoteValue } from './note-value';
import { UNISON_MODES } from '../synth/unison';
import type { Song } from './types';

export interface Problem {
  /** Where in the song, such as "tracks[2].notes[14]" */
  path: string;
  message: string;
}

export interface Validation {
  errors: Problem[];
  /** Things that play, but probably aren't what you meant */
  warnings: Problem[];
}

const WAVES = ['saw', 'square', 'pulse', 'triangle', 'sine', 'noise'];
const LFO_WAVES = ['sine', 'triangle', 'saw', 'square', 'random'];
const LFO_TARGETS = [
  'pitch', 'cutoff', 'resonance', 'amp', 'pan',
  'osc1.width', 'osc2.width', 'osc3.width', 'osc1.level', 'osc2.level', 'osc3.level',
  'op1.level', 'op2.level', 'op3.level', 'op4.level', 'position',
];
const PATCH_TYPES = ['subtractive', 'fm', 'wavetable', 'stack'];
const OP_WAVES = ['sine', 'triangle', 'saw', 'square'];
const FILTERS = ['lowpass', 'highpass', 'bandpass'];
const ARP_MODES = ['up', 'down', 'updown', 'downup', 'played', 'random', 'chord'];
const FX = ['bus', 'delay', 'reverb', 'chorus', 'filter', 'eq', 'drive', 'compressor', 'phaser'];

const isObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
/** Ids of tracks, nodes, zones and macros: they're parts of param paths */
const isId = (v: unknown): v is string => typeof v === 'string' && v !== '' && !/[.>]/.test(v);

/**
 * Check a song's shape and references. It doesn't throw: it returns every
 * problem it finds, so the DAW can show them all at once.
 */
export function validateSong(input: unknown): Validation {
  const errors: Problem[] = [];
  const warnings: Problem[] = [];
  const error = (path: string, message: string) => errors.push({ path, message });
  const warn = (path: string, message: string) => warnings.push({ path, message });

  if (!isObject(input)) {
    error('', 'A song must be an object');
    return { errors, warnings };
  }
  const song = input as Partial<Song> & Record<string, any>;

  if (song.version !== 1) error('version', `Unsupported version ${JSON.stringify(song.version)}`);
  if (typeof song.title !== 'string') error('title', 'Missing title');
  if (!isNumber(song.ppq) || song.ppq <= 0) error('ppq', 'ppq must be a positive number');

  const number = (path: string, v: unknown, min = -Infinity, max = Infinity) => {
    if (!isNumber(v)) error(path, 'Must be a number');
    else if (v < min || v > max) error(path, `Must be between ${min} and ${max}`);
  };
  const optionalNumber = (path: string, v: unknown, min?: number, max?: number) => {
    if (v !== undefined) number(path, v, min, max);
  };
  const timed = (path: string, v: unknown, positive = true) => {
    if (isNoteValue(v)) return;
    if (!isNumber(v) || (positive ? v <= 0 : v < 0)) error(path, 'Must be a positive number or a note value such as "1/8."');
  };
  const sortedTicks = (path: string, points: unknown) => {
    if (!Array.isArray(points)) return error(path, 'Must be a list');
    let last = -Infinity;
    points.forEach((p, i) => {
      if (!Array.isArray(p) || !isNumber(p[0]) || !isNumber(p[1])) return error(`${path}[${i}]`, 'Must be [tick, value, ...]');
      if (p[0] < last) error(`${path}[${i}]`, 'Points must be in tick order');
      last = p[0];
    });
  };

  // Tempo and meter
  sortedTicks('tempo', song.tempo);
  if (Array.isArray(song.tempo)) {
    if (song.tempo.length === 0) error('tempo', 'Needs at least one tempo');
    else if (song.tempo[0]?.[0] !== 0) error('tempo[0]', 'The first tempo must be at tick 0');
    song.tempo.forEach((p, i) => {
      if (isNumber(p?.[1]) && p[1] <= 0) error(`tempo[${i}]`, 'bpm must be positive');
      if (p?.[2] !== undefined && p[2] !== 'step' && p[2] !== 'lin') error(`tempo[${i}]`, 'Curve must be "step" or "lin"');
    });
  }
  sortedTicks('meter', song.meter);
  if (song.loop !== undefined) {
    const loop = song.loop;
    if (!Array.isArray(loop) || !isNumber(loop[0]) || !isNumber(loop[1]) || loop[1] <= loop[0]) {
      error('loop', 'Must be [start, end] with end after start');
    }
  }

  // Patches
  const patches: Record<string, any> = isObject(song.patches) ? song.patches : (error('patches', 'Must be an object'), {});
  for (const [name, patch] of Object.entries(patches)) {
    const at = `patches.${name}`;
    if (!isObject(patch)) {
      error(at, 'Must be an object');
      continue;
    }
    if (!PATCH_TYPES.includes(patch.type)) {
      error(`${at}.type`, `Unknown patch type ${JSON.stringify(patch.type)}`);
      continue;
    }
    if (patch.type === 'stack') {
      stack(at, patch);
      continue;
    }
    optionalNumber(`${at}.voices`, patch.voices, 1, 64);
    optionalNumber(`${at}.glide`, patch.glide, 0);
    optionalNumber(`${at}.drift`, patch.drift, 0);
    if (patch.type === 'subtractive') {
      if (!isObject(patch.osc1)) error(`${at}.osc1`, 'Every patch needs osc1');
      for (const osc of ['osc1', 'osc2', 'osc3']) {
        const o = patch[osc];
        if (o === undefined) continue;
        if (!isObject(o)) {
          error(`${at}.${osc}`, 'Must be an object');
          continue;
        }
        if (!WAVES.includes(o.wave)) error(`${at}.${osc}.wave`, `Must be one of ${WAVES.join(', ')}`);
        number(`${at}.${osc}.level`, o.level, 0);
        optionalNumber(`${at}.${osc}.width`, o.width, 0, 1);
        unison(`${at}.${osc}.unison`, o.unison);
      }
    } else if (patch.type === 'fm') {
      number(`${at}.algorithm`, patch.algorithm, 1, 8);
      if (!isObject(patch.op1)) error(`${at}.op1`, 'Every FM patch needs op1');
      for (const name of ['op1', 'op2', 'op3', 'op4']) {
        const op = patch[name];
        if (op === undefined) continue;
        if (!isObject(op)) {
          error(`${at}.${name}`, 'Must be an object');
          continue;
        }
        number(`${at}.${name}.ratio`, op.ratio, 0.01, 64);
        number(`${at}.${name}.level`, op.level, 0);
        optionalNumber(`${at}.${name}.detune`, op.detune);
        optionalNumber(`${at}.${name}.velocity`, op.velocity, 0, 1);
        optionalNumber(`${at}.${name}.keyScale`, op.keyScale, -4, 4);
        if (op.wave !== undefined && !OP_WAVES.includes(op.wave)) error(`${at}.${name}.wave`, `Must be one of ${OP_WAVES.join(', ')}`);
        if (!isObject(op.env)) error(`${at}.${name}.env`, 'Every operator needs an envelope');
        else envelope(`${at}.${name}.env`, op.env, false);
      }
    } else {
      const table = patch.table;
      if (!isObject(table)) error(`${at}.table`, 'Every wavetable patch needs a table');
      else {
        if (!Array.isArray(table.frames) || table.frames.length < 1 || table.frames.length > 8) {
          error(`${at}.table.frames`, 'Must be a list of 1 to 8 frames');
        } else
          table.frames.forEach((frame: unknown, i: number) => {
            if (!Array.isArray(frame) || frame.length > 64 || !frame.every(v => isNumber(v) && v >= 0 && v <= 1)) {
              error(`${at}.table.frames[${i}]`, 'Must be a list of up to 64 harmonic levels, 0 to 1');
            }
          });
        number(`${at}.table.position`, table.position, 0, 1);
        if (table.env !== undefined) {
          envelope(`${at}.table.env`, table.env, false);
          number(`${at}.table.env.amount`, table.env.amount, -1, 1);
        }
      }
      if (!isObject(patch.osc1)) error(`${at}.osc1`, 'Every wavetable patch needs osc1');
      else {
        number(`${at}.osc1.level`, patch.osc1.level, 0);
        unison(`${at}.osc1.unison`, patch.osc1.unison);
      }
    }
    const f = patch.filter;
    if (f === undefined && patch.type !== 'subtractive') {
      // Optional
    } else if (!isObject(f)) error(`${at}.filter`, 'Every subtractive patch needs a filter');
    else {
      if (!FILTERS.includes(f.type)) error(`${at}.filter.type`, `Must be one of ${FILTERS.join(', ')}`);
      if (f.slope !== undefined && f.slope !== 12 && f.slope !== 24) error(`${at}.filter.slope`, 'Must be 12 or 24');
      number(`${at}.filter.cutoff`, f.cutoff, 1, 24000);
      optionalNumber(`${at}.filter.resonance`, f.resonance, 0.0001, 40);
      if (f.env !== undefined) envelope(`${at}.filter.env`, f.env, true);
    }
    if (!isObject(patch.amp)) error(`${at}.amp`, 'Every patch needs an amp');
    else {
      if (patch.type !== 'fm') envelope(`${at}.amp`, patch.amp, false);
      number(`${at}.amp.level`, patch.amp.level, 0);
    }
    for (const lfo of ['lfo1', 'lfo2']) {
      const l = patch[lfo];
      if (l === undefined) continue;
      if (!isObject(l)) {
        error(`${at}.${lfo}`, 'Must be an object');
        continue;
      }
      if (!LFO_WAVES.includes(l.wave)) error(`${at}.${lfo}.wave`, `Must be one of ${LFO_WAVES.join(', ')}`);
      timed(`${at}.${lfo}.rate`, l.rate);
      if (l.mode !== undefined && l.mode !== 'free' && l.mode !== 'note') error(`${at}.${lfo}.mode`, 'Must be "free" or "note"');
      if (!Array.isArray(l.to)) error(`${at}.${lfo}.to`, 'Must be a list of [target, amount]');
      else
        l.to.forEach((t: unknown, i: number) => {
          if (!Array.isArray(t) || !LFO_TARGETS.includes(t[0]) || !isNumber(t[1])) {
            error(`${at}.${lfo}.to[${i}]`, `Must be [target, amount], with a target of ${LFO_TARGETS.join(', ')}`);
          }
        });
    }
  }

  function stack(at: string, patch: Record<string, any>) {
    if (!Array.isArray(patch.zones) || !patch.zones.length) return error(`${at}.zones`, 'A stack needs at least one zone');
    const zoneIds = new Set<string>();
    patch.zones.forEach((zone: any, i: number) => {
      const z = `${at}.zones[${i}]`;
      if (!isObject(zone)) return error(z, 'Must be an object');
      if (!isId(zone.id)) error(`${z}.id`, 'Zone ids must be non-empty, without "." or ">"');
      else if (zoneIds.has(zone.id)) error(`${z}.id`, `Duplicate zone "${zone.id}"`);
      else zoneIds.add(zone.id);
      const target = typeof zone.patch === 'string' ? patches[zone.patch] : undefined;
      if (!isObject(target)) error(`${z}.patch`, `No patch called ${JSON.stringify(zone.patch)}`);
      else if (target.type === 'stack') error(`${z}.patch`, 'A stack can’t play another stack');
      range(`${z}.keys`, zone.keys);
      range(`${z}.velocity`, zone.velocity);
      optionalNumber(`${z}.transpose`, zone.transpose, -48, 48);
      optionalNumber(`${z}.gain`, zone.gain, 0);
      optionalNumber(`${z}.pan`, zone.pan, -1, 1);
    });
  }

  function range(path: string, r: unknown) {
    if (r === undefined) return;
    if (!Array.isArray(r) || !isNumber(r[0]) || !isNumber(r[1]) || r[0] < 0 || r[1] > 127 || r[0] > r[1]) {
      error(path, 'Must be [low, high], 0 to 127, low ≤ high');
    }
  }

  function unison(path: string, u: any) {
    if (u === undefined) return;
    number(`${path}.voices`, u?.voices, 1, 16);
    number(`${path}.detune`, u?.detune, 0);
    number(`${path}.spread`, u?.spread, 0, 1);
    if (u?.mode !== undefined && !UNISON_MODES.includes(u.mode)) error(`${path}.mode`, `Must be one of ${UNISON_MODES.join(', ')}`);
    optionalNumber(`${path}.blend`, u?.blend, 0, 1);
  }

  function envelope(path: string, e: Record<string, any>, withAmount: boolean) {
    number(`${path}.attack`, e.attack, 0);
    number(`${path}.decay`, e.decay, 0);
    number(`${path}.sustain`, e.sustain, 0, 1);
    number(`${path}.release`, e.release, 0);
    if (withAmount) number(`${path}.amount`, e.amount);
  }

  // Tracks and nodes share one namespace
  const ids = new Set<string>();
  const claim = (path: string, id: unknown) => {
    if (!isId(id)) return error(path, 'Ids must be non-empty, without "." or ">"');
    if (id === 'master' || id === 'macro') return error(path, `"${id}" is reserved`);
    if (ids.has(id)) return error(path, `Duplicate id "${id}"`);
    ids.add(id);
  };

  const tracks = Array.isArray(song.tracks) ? song.tracks : (error('tracks', 'Must be a list'), []);
  tracks.forEach((track: any, t: number) => {
    const at = `tracks[${t}]`;
    if (!isObject(track)) return error(at, 'Must be an object');
    claim(`${at}.id`, track.id);
    if (typeof track.patch !== 'string' || !(track.patch in patches)) error(`${at}.patch`, `No patch called ${JSON.stringify(track.patch)}`);
    optionalNumber(`${at}.gain`, track.gain, 0);
    optionalNumber(`${at}.pan`, track.pan, -1, 1);
    if (track.arp !== undefined) {
      const arp = track.arp;
      if (!isObject(arp)) error(`${at}.arp`, 'Must be an object');
      else {
        if (!ARP_MODES.includes(arp.mode)) error(`${at}.arp.mode`, `Must be one of ${ARP_MODES.join(', ')}`);
        if (!isNoteValue(arp.rate)) error(`${at}.arp.rate`, 'Must be a note value such as "1/16"');
        if (arp.steps !== undefined && (typeof arp.steps !== 'string' || !/^[xX_-]{1,64}$/.test(arp.steps))) {
          error(`${at}.arp.steps`, 'Must be 1 to 64 of x, X, - and _');
        }
        optionalNumber(`${at}.arp.gate`, arp.gate, 0.05, 1);
        if (arp.octaves !== undefined && (!Number.isInteger(arp.octaves) || arp.octaves < 1 || arp.octaves > 4)) {
          error(`${at}.arp.octaves`, 'Must be a whole number from 1 to 4');
        }
        if (arp.bypass !== undefined && typeof arp.bypass !== 'boolean') error(`${at}.arp.bypass`, 'Must be true or false');
      }
    }
    if (!Array.isArray(track.notes)) return error(`${at}.notes`, 'Must be a list');
    track.notes.forEach((n: unknown, i: number) => {
      if (
        !Array.isArray(n) || n.length < 4 || !n.slice(0, 4).every(isNumber) ||
        n[0] < 0 || n[1] <= 0 || n[2] < 0 || n[2] > 127 || n[3] < 0 || n[3] > 127
      ) {
        error(`${at}.notes[${i}]`, 'Must be [tick ≥ 0, length > 0, key 0–127, velocity 0–127]');
      }
    });
  });

  const nodes: Record<string, any> = isObject(song.nodes) ? song.nodes : (error('nodes', 'Must be an object'), {});
  for (const [id, node] of Object.entries(nodes)) {
    const at = `nodes.${id}`;
    claim(at, id);
    if (!isObject(node) || !FX.includes(node.type)) {
      error(`${at}.type`, `Must be one of ${FX.join(', ')}`);
      continue;
    }
    optionalNumber(`${at}.mix`, node.mix, 0, 1);
    if (node.type === 'delay') {
      timed(`${at}.time`, node.time);
      number(`${at}.feedback`, node.feedback, 0, 0.98);
      if (node.wow !== undefined) {
        timed(`${at}.wow.rate`, node.wow?.rate);
        number(`${at}.wow.depth`, node.wow?.depth, 0, 50);
      }
    } else if (node.type === 'reverb') {
      number(`${at}.decay`, node.decay, 0.05, 30);
      optionalNumber(`${at}.size`, node.size, 0, 1);
      optionalNumber(`${at}.damping`, node.damping, 0, 1);
      if (node.preDelay !== undefined) timed(`${at}.preDelay`, node.preDelay, false);
    } else if (node.type === 'chorus') {
      timed(`${at}.rate`, node.rate);
      number(`${at}.depth`, node.depth, 0, 30);
      optionalNumber(`${at}.delay`, node.delay, 1, 50);
      optionalNumber(`${at}.voices`, node.voices, 1, 6);
    } else if (node.type === 'filter') {
      if (!['lowpass', 'highpass', 'bandpass'].includes(node.mode)) error(`${at}.mode`, 'Must be lowpass, highpass or bandpass');
      if (node.slope !== undefined && node.slope !== 12 && node.slope !== 24) error(`${at}.slope`, 'Must be 12 or 24');
      number(`${at}.cutoff`, node.cutoff, 10, 22050);
      optionalNumber(`${at}.resonance`, node.resonance, 0.0001, 30);
      if (node.lfo !== undefined) {
        timed(`${at}.lfo.rate`, node.lfo?.rate);
        number(`${at}.lfo.depth`, node.lfo?.depth, 0, 6);
        if (node.lfo?.wave !== undefined && !['sine', 'triangle'].includes(node.lfo.wave)) error(`${at}.lfo.wave`, 'Must be sine or triangle');
      }
    } else if (node.type === 'eq') {
      for (const band of ['low', 'mid', 'high']) optionalNumber(`${at}.${band}`, node[band], -30, 30);
      for (const band of ['lowFreq', 'midFreq', 'highFreq']) optionalNumber(`${at}.${band}`, node[band], 10, 22050);
      optionalNumber(`${at}.midQ`, node.midQ, 0.05, 30);
      for (const cut of ['lowCut', 'highCut']) optionalNumber(`${at}.${cut}`, node[cut], 10, 22050);
      if (node.slope !== undefined && node.slope !== 12 && node.slope !== 24) error(`${at}.slope`, 'Must be 12 or 24');
    } else if (node.type === 'drive') {
      number(`${at}.drive`, node.drive, 1, 50);
      optionalNumber(`${at}.tone`, node.tone, 100, 22050);
      optionalNumber(`${at}.level`, node.level, 0, 4);
    } else if (node.type === 'compressor') {
      number(`${at}.threshold`, node.threshold, -100, 0);
      number(`${at}.ratio`, node.ratio, 1, 20);
      optionalNumber(`${at}.attack`, node.attack, 0, 1);
      optionalNumber(`${at}.release`, node.release, 0, 1);
      optionalNumber(`${at}.knee`, node.knee, 0, 40);
      optionalNumber(`${at}.gain`, node.gain, 0, 8);
    } else if (node.type === 'phaser') {
      timed(`${at}.rate`, node.rate);
      number(`${at}.depth`, node.depth, 0, 1);
      optionalNumber(`${at}.frequency`, node.frequency, 20, 20000);
      optionalNumber(`${at}.stages`, node.stages, 2, 8);
      optionalNumber(`${at}.feedback`, node.feedback, 0, 0.9);
    }
  }

  // Edges: known ends, and no cycles
  const edges = Array.isArray(song.edges) ? song.edges : (error('edges', 'Must be a list'), []);
  const outgoing = new Map<string, string[]>();
  edges.forEach((edge: unknown, i: number) => {
    if (!Array.isArray(edge) || typeof edge[0] !== 'string' || typeof edge[1] !== 'string') {
      return error(`edges[${i}]`, 'Must be [from, to, gain?]');
    }
    const [from, to, gain] = edge;
    if (!ids.has(from)) error(`edges[${i}]`, `Unknown source "${from}"`);
    if (to !== 'master' && !(to in nodes)) error(`edges[${i}]`, `Unknown destination "${to}" (edges can only end at nodes or master)`);
    if (gain !== undefined) number(`edges[${i}][2]`, gain, 0);
    outgoing.set(from, [...(outgoing.get(from) || []), to]);
  });
  const state = new Map<string, 'visiting' | 'done'>();
  const visit = (id: string, trail: string[]): void => {
    if (state.get(id) === 'done') return;
    if (state.get(id) === 'visiting') {
      error('edges', `Routing loop: ${[...trail, id].join(' → ')}`);
      return;
    }
    state.set(id, 'visiting');
    for (const next of outgoing.get(id) || []) visit(next, [...trail, id]);
    state.set(id, 'done');
  };
  for (const id of outgoing.keys()) visit(id, []);
  tracks.forEach((track: any, t: number) => {
    if (isObject(track) && !outgoing.has(track.id)) warn(`tracks[${t}]`, `Track "${track.id}" isn't connected to anything`);
  });

  // Macros: each value is set by one macro at most, and a macro can't set another
  const macroIds = new Set<string>();
  const targeted = new Map<string, string>();
  if (song.macros !== undefined) {
    if (!Array.isArray(song.macros)) error('macros', 'Must be a list');
    else
      song.macros.forEach((macro: any, m: number) => {
        const at = `macros[${m}]`;
        if (!isObject(macro)) return error(at, 'Must be an object');
        if (!isId(macro.id)) error(`${at}.id`, 'Macro ids must be non-empty, without "." or ">"');
        else if (macroIds.has(macro.id)) error(`${at}.id`, `Duplicate macro "${macro.id}"`);
        else macroIds.add(macro.id);
        if (macro.name !== undefined && typeof macro.name !== 'string') error(`${at}.name`, 'Must be a string');
        number(`${at}.value`, macro.value, 0, 1);
        if (!Array.isArray(macro.to)) return error(`${at}.to`, 'Must be a list of [path, min, max, curve?]');
        macro.to.forEach((target: unknown, i: number) => {
          const t = `${at}.to[${i}]`;
          if (!Array.isArray(target) || typeof target[0] !== 'string' || !isNumber(target[1]) || !isNumber(target[2])) {
            return error(t, 'Must be [path, min, max, curve?]');
          }
          const [path, min, max, curve] = target;
          if (curve !== undefined && curve !== 'lin' && curve !== 'exp') error(t, 'Curve must be lin or exp');
          if (curve === 'exp' && (min <= 0 || max <= 0)) error(t, 'An exp range must be above 0 at both ends');
          if (path.startsWith('macro.')) error(t, 'A macro can’t set another macro');
          else if (targeted.has(path)) error(t, `"${path}" is already set by macro "${targeted.get(path)}"`);
          else targeted.set(path, macro.id);
        });
      });
  }

  // Automation targets name a track, node, edge, master or macro
  if (song.automation !== undefined) {
    if (!isObject(song.automation)) error('automation', 'Must be an object');
    else
      for (const [target, points] of Object.entries(song.automation)) {
        const at = `automation["${target}"]`;
        sortedTicks(at, points);
        const edge = /^([^>]+)>([^>]+)$/.exec(target);
        if (edge) {
          if (!edges.some((e: any) => Array.isArray(e) && e[0] === edge[1] && e[1] === edge[2])) error(at, 'No such edge');
        } else {
          const id = target.split('.')[0];
          if (id === 'macro') {
            if (!macroIds.has(target.slice('macro.'.length))) error(at, 'No such macro');
          } else if (id !== 'master' && !ids.has(id)) error(at, `Unknown target "${id}"`);
          if (targeted.has(target)) warn(at, `Macro "${targeted.get(target)}" sets this value, so the lane is ignored`);
        }
        if (Array.isArray(points))
          points.forEach((p: any, i: number) => {
            if (p?.[2] !== undefined && !['lin', 'exp', 'step'].includes(p[2])) error(`${at}[${i}]`, 'Curve must be lin, exp or step');
          });
      }
  }

  // Macro targets that name no value (a deleted track, an oscillator turned off) do nothing
  if (!errors.length && targeted.size) {
    const paths = livePaths(song as Song);
    for (const [path, id] of targeted) if (!paths.has(path)) warn(`macros`, `Macro "${id}" sets "${path}", which isn’t in the song`);
  }

  return { errors, warnings };
}
