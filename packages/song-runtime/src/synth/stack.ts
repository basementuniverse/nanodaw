import type { AnyPatch, StackPatch, Zone } from '../format/types';
import type { ParamRegistry } from '../engine/params';
import { Instrument, type TrackSound } from './instrument';

// A stack: several synths played as one instrument, each over a zone of
// keys and velocities. Overlapping zones layer; zones side by side split
// the keyboard.
//
//   note ─┬─► zone 1's synth ─► level ─► pan ─┐
//         └─► zone 2's synth ─► level ─► pan ─┴─► output (the track's channel)
//
// Each zone's synth is an ordinary Instrument with the id
// `<track>.<zone>`, so its params are "lead.pad.filter.cutoff" and its
// seeded randomness differs from the other zones'. A note goes to every
// zone it falls in, transposed by the zone. Zone ranges, transposes,
// mutes, levels and pans change while it plays; adding or removing a zone,
// or changing a zone's patch type, rebuilds the song.

interface ZoneRuntime {
  zone: Zone;
  instrument: Instrument;
}

/** What `noteOn` returns: each zone's voice */
interface StackNote {
  notes: [Instrument, unknown][];
}

/** A stack's zones with the synth patches they play (zones whose patch is missing are left out) */
export function zonePatches(stack: StackPatch, patches: Record<string, AnyPatch>) {
  return stack.zones.flatMap(zone => {
    const patch = patches[zone.patch];
    return patch && patch.type !== 'stack' ? [{ zone, patch }] : [];
  });
}

/** Whether a zone plays a note */
export function zonePlays(zone: Zone, key: number, velocity: number): boolean {
  const [low, high] = zone.keys ?? [0, 127];
  const [soft, hard] = zone.velocity ?? [0, 127];
  return !zone.mute && key >= low && key <= high && velocity >= soft && velocity <= hard;
}

export class StackInstrument implements TrackSound {
  public readonly output: GainNode;
  private readonly zones: ZoneRuntime[] = [];
  private stack: StackPatch;

  public constructor(
    ctx: BaseAudioContext,
    stack: StackPatch,
    patches: Record<string, AnyPatch>,
    params: ParamRegistry,
    id: string,
    seed: number,
    start: number,
  ) {
    this.stack = stack;
    this.output = ctx.createGain();
    for (const { zone, patch } of zonePatches(stack, patches)) {
      const at = `${id}.${zone.id}`;
      const instrument = new Instrument(ctx, patch, params, at, seed, start);
      const level = ctx.createGain();
      params.add(`${at}.gain`, level.gain, zone.gain ?? 1);
      const pan = ctx.createStereoPanner();
      params.add(`${at}.pan`, pan.pan, zone.pan ?? 0);
      instrument.output.connect(level).connect(pan).connect(this.output);
      this.zones.push({ zone, instrument });
    }
  }

  public noteOn(time: number, key: number, velocity: number, end: number, noteSeed: number): StackNote {
    const notes: [Instrument, unknown][] = [];
    for (const { zone, instrument } of this.zones) {
      if (!zonePlays(zone, key, velocity)) continue;
      const played = key + (zone.transpose ?? 0);
      if (played < 0 || played > 127) continue;
      notes.push([instrument, instrument.noteOn(time, played, velocity, end, noteSeed)]);
    }
    return { notes };
  }

  public noteOff(note: unknown, time: number) {
    for (const [instrument, voice] of (note as StackNote).notes) instrument.noteOff(voice, time);
  }

  public releaseAll(time: number) {
    for (const z of this.zones) z.instrument.releaseAll(time);
  }

  public allOff(time: number) {
    for (const z of this.zones) z.instrument.allOff(time);
  }

  public dispose(time?: number) {
    for (const z of this.zones) z.instrument.dispose(time);
  }

  public follow(patch: AnyPatch, patches: Record<string, AnyPatch>, time: number): boolean {
    if (patch.type !== 'stack') return false;
    let changed = patch !== this.stack;
    this.stack = patch;
    // The same zones as before, or the song would have been rebuilt
    for (const { zone, patch: synth } of zonePatches(patch, patches)) {
      const z = this.zones.find(z => z.zone.id === zone.id);
      if (!z) continue;
      z.zone = zone;
      if (z.instrument.follow(synth, patches, time)) changed = true;
    }
    return changed;
  }
}
