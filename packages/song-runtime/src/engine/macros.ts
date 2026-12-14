import type { Macro, MacroTarget } from '../format/types';
import { constant, gain } from '../synth/sources';
import type { ParamEntry, ParamRegistry } from './params';

// Macros: one control (0 to 1) setting several values, each over its own
// range. A macro is a control signal (a ConstantSourceNode, registered as
// `macro.<id>`, so automation and `setMacro` move it), wired into each of
// its targets' AudioParams:
//
//   lin:  macro ─► × (max − min) ─► param, whose own value is min
//   exp:  macro ─► × log2(max/min)/R ─┬─► 2^(R·x) (a wave shaper) ─► param, whose own value is 0
//         log2(min)/R ────────────────┘
//
// So automating a macro moves its targets smoothly, at audio rate, and
// notes that are already sounding follow. Note values (envelope times and
// the like) aren't wired: each note reads where the macro is as it starts. The ranges are gains and
// offsets, so editing them doesn't rebuild anything; adding or removing a
// target, or changing its curve, does (it's part of the song's shape).

/** Octaves either side of 1 the exponential curve covers: 2^±64 is plenty */
const RANGE = 64;
const CURVE_POINTS = 8193;

let exp2: Float32Array<ArrayBuffer> | null = null;

/** The wave shaper's curve: input u in −1…1 → 2^(RANGE·u) */
function exp2Curve(): Float32Array<ArrayBuffer> {
  if (!exp2) {
    exp2 = new Float32Array(CURVE_POINTS);
    for (let i = 0; i < CURVE_POINTS; i++) exp2[i] = Math.pow(2, RANGE * ((i / (CURVE_POINTS - 1)) * 2 - 1));
  }
  return exp2;
}

interface Wire {
  curve: 'lin' | 'exp';
  entry: ParamEntry;
  /** lin: max − min; exp: log2(max/min)/RANGE */
  scale: GainNode;
  /** exp only: log2(min)/RANGE */
  offset?: ConstantSourceNode;
}

/** Where the gains and offsets of a target's wiring should be */
function settings(target: MacroTarget): { scale: number; base: number } {
  const [, min, max, curve] = target;
  if (curve === 'exp') return { scale: Math.log2(max / min) / RANGE, base: Math.log2(min) / RANGE };
  return { scale: max - min, base: min };
}

/** The value a target takes with its macro at `x` (0 to 1) */
export function macroValue(target: MacroTarget, x: number): number {
  const [, min, max, curve] = target;
  return curve === 'exp' ? min * Math.pow(max / min, x) : min + (max - min) * x;
}

/** Set a param smoothly from now, as `SongPlayer.update` does */
function glide(param: AudioParam, value: number, time: number) {
  param.cancelScheduledValues(time);
  param.setTargetAtTime(value, time, 0.015);
}

export class Macros {
  private readonly wires = new Map<string, Wire>();

  /**
   * Wire every macro to its targets. Call it after everything else in the
   * song is built and registered. Targets with no param are skipped (the
   * validator warns about them).
   */
  public constructor(
    private readonly ctx: BaseAudioContext,
    macros: Macro[],
    private readonly params: ParamRegistry,
    start: number,
  ) {
    for (const macro of macros) {
      const control = constant(ctx, 0, start);
      params.add(`macro.${macro.id}`, control.offset, macro.value);
      for (const target of macro.to) {
        const [path, , , curve = 'lin'] = target;
        const entry = params.get(path);
        if (!entry || entry.driven || path.startsWith('macro.')) continue;
        entry.driven = macro.id;
        delete entry.synced;
        if (entry.note) {
          // Read as each note starts (see `ParamRegistry.noteValue`): nothing to wire
          entry.target = target;
          continue;
        }
        const { scale, base } = settings(target);
        const wire: Wire = { curve, entry, scale: gain(ctx, scale) };
        control.connect(wire.scale);
        if (curve === 'exp') {
          const shaper = ctx.createWaveShaper();
          shaper.curve = exp2Curve();
          wire.offset = constant(ctx, base, start);
          wire.offset.connect(shaper);
          wire.scale.connect(shaper);
          for (const p of entry.params) {
            p.value = 0;
            shaper.connect(p);
          }
        } else {
          for (const p of entry.params) {
            p.value = base;
            wire.scale.connect(p);
          }
        }
        this.wires.set(path, wire);
      }
    }
  }

  /** Apply edited ranges (the same targets and curves: anything else rebuilds) */
  public update(macros: Macro[], time = this.ctx.currentTime) {
    for (const macro of macros) {
      for (const target of macro.to) {
        const entry = this.params.get(target[0]);
        if (entry?.note && entry.driven === macro.id) entry.target = target;
        const wire = this.wires.get(target[0]);
        if (!wire || wire.entry.driven !== macro.id) continue;
        const { scale, base } = settings(target);
        glide(wire.scale.gain, scale, time);
        if (wire.offset) glide(wire.offset.offset, base, time);
        else for (const p of wire.entry.params) glide(p, base, time);
      }
    }
  }
}

/** What about a song's macros can't change while it plays: which values each drives, and how */
export function macroShape(macros: Macro[] | undefined, paths: Set<string>): unknown {
  return (macros ?? []).map(m => [m.id, m.to.map(([path, , , curve]) => [path, curve ?? 'lin', paths.has(path)])]);
}
