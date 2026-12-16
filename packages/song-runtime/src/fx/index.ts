import type { ParamRegistry } from '../engine/params';
import type { Duration, FxNode, FxType, Rate } from '../format/types';
import { createChorus } from './chorus';
import type { FxUnit } from './common';
import { createCompressor } from './compressor';
import { createDelay } from './delay';
import { createDrive } from './drive';
import { createEq } from './eq';
import { createFilter } from './filter';
import { createPhaser } from './phaser';
import { createReverb } from './reverb';

export const FX_TYPES: FxType[] = ['bus', 'delay', 'reverb', 'chorus', 'filter', 'eq', 'drive', 'compressor', 'phaser'];

export function createFx(ctx: BaseAudioContext, id: string, def: FxNode, params: ParamRegistry, start: number, seed: number): FxUnit {
  switch (def.type) {
    case 'delay':
      return createDelay(ctx, id, def, params, start);
    case 'reverb':
      return createReverb(ctx, id, def, params, seed);
    case 'chorus':
      return createChorus(ctx, id, def, params, start);
    case 'filter':
      return createFilter(ctx, id, def, params, start);
    case 'eq':
      return createEq(ctx, id, def, params);
    case 'drive':
      return createDrive(ctx, id, def, params);
    case 'compressor':
      return createCompressor(ctx, id, def, params);
    case 'phaser':
      return createPhaser(ctx, id, def, params, start);
    default: {
      const bus = ctx.createGain();
      params.add(`${id}.gain`, bus.gain, def.gain ?? 1);
      return { input: bus, output: bus };
    }
  }
}

/**
 * The values of an effect that change while it plays (each is an
 * automatable `${id}.${name}` path), with their defaults filled in. Edits to
 * anything else rebuild the effect.
 */
export function fxValues(def: FxNode): [name: string, value: number | Duration | Rate][] {
  switch (def.type) {
    case 'bus':
      return [['gain', def.gain ?? 1]];
    case 'delay':
      return [
        ['time', def.time],
        ['feedback', def.feedback],
        ['tone', def.tone ?? 20000],
        ['lowCut', def.lowCut ?? 20],
        ['mix', def.mix ?? 1],
        ...(def.wow ? ([['wow.rate', def.wow.rate], ['wow.depth', def.wow.depth]] as [string, number | Rate][]) : []),
      ];
    case 'reverb':
      return [
        ['lowCut', def.lowCut ?? 20],
        ['preDelay', def.preDelay ?? 0],
        ['mix', def.mix ?? 1],
      ];
    case 'chorus':
      return [
        ['rate', def.rate],
        ['depth', def.depth],
        ['delay', def.delay ?? 12],
        ['mix', def.mix ?? 0.5],
      ];
    case 'filter':
      return [
        ['cutoff', def.cutoff],
        ['resonance', def.resonance ?? 0.7071],
        ['mix', def.mix ?? 1],
        ...(def.lfo ? ([['lfo.rate', def.lfo.rate], ['lfo.depth', def.lfo.depth]] as [string, number | Rate][]) : []),
      ];
    case 'eq':
      return [
        ...(def.lowCut !== undefined ? ([['lowCut', def.lowCut]] as [string, number][]) : []),
        ['low', def.low ?? 0],
        ['lowFreq', def.lowFreq ?? 200],
        ['mid', def.mid ?? 0],
        ['midFreq', def.midFreq ?? 1000],
        ['midQ', def.midQ ?? 0.8],
        ['high', def.high ?? 0],
        ['highFreq', def.highFreq ?? 5000],
        ...(def.highCut !== undefined ? ([['highCut', def.highCut]] as [string, number][]) : []),
      ];
    case 'drive':
      return [
        ['drive', def.drive],
        ['tone', def.tone ?? 12000],
        ['level', def.level ?? 1],
        ['mix', def.mix ?? 1],
      ];
    case 'compressor':
      return [
        ['threshold', def.threshold],
        ['ratio', def.ratio],
        ['attack', def.attack ?? 0.01],
        ['release', def.release ?? 0.25],
        ['knee', def.knee ?? 6],
        ['gain', def.gain ?? 1],
      ];
    case 'phaser':
      return [
        ['rate', def.rate],
        ['depth', def.depth],
        ['frequency', def.frequency ?? 800],
        ['feedback', def.feedback ?? 0.3],
        ['mix', def.mix ?? 0.5],
      ];
  }
}

/** What has to be rebuilt when it changes: the effect without its live values */
export function fxShape(def: FxNode): unknown {
  const shape: Record<string, unknown> = { ...def };
  for (const [name] of fxValues(def)) {
    const [head, tail] = name.split('.');
    if (!tail) delete shape[head];
    else if (shape[head] && typeof shape[head] === 'object') {
      const inner = { ...(shape[head] as Record<string, unknown>) };
      delete inner[tail];
      shape[head] = inner;
    }
  }
  // An EQ's cuts are built only when they're on
  if (def.type === 'eq') shape.cuts = [def.lowCut !== undefined, def.highCut !== undefined];
  return shape;
}
