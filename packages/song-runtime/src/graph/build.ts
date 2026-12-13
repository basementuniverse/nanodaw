import type { Note, Song, Track } from '../format/types';
import { arpeggiate } from '../engine/arp';
import { Macros } from '../engine/macros';
import { ParamRegistry } from '../engine/params';
import { createFx } from '../fx';
import { collectSources } from '../synth/sources';
import { Instrument, type TrackSound } from '../synth/instrument';
import { StackInstrument } from '../synth/stack';
import { TempoMap } from '../time/tempo-map';

// Turns a song into a Web Audio graph:
//
//   instrument ─► track gain ─► pan ─► layer ─► mute ─┬─► edges ─► nodes ─► ... ─► master ─► limiter ─► out
//
// Edges are post-fader and post-layer, so fading a layer fades its reverb
// and delay too. A track's instrument is one synth, or a stack of them
// (see synth/stack.ts). Macros are wired last, into the params of
// everything else (see engine/macros.ts).

export interface TrackRuntime {
  track: Track;
  instrument: TrackSound;
  /** The track's notes in start order, transposed */
  notes: Note[];
  layer: GainNode;
  mute: GainNode;
}

export interface BuiltSong {
  /** The song as built; `SongPlayer.update` swaps in edits that don't need a rebuild */
  song: Song;
  tempo: TempoMap;
  params: ParamRegistry;
  tracks: TrackRuntime[];
  macros: Macros;
  /** Stop everything and disconnect from the destination */
  dispose(): void;
}

/**
 * A limiter: a fast, hard compressor, then a soft clipper that catches what
 * gets through its attack. Below the threshold it's transparent.
 */
function limiter(ctx: BaseAudioContext): AudioNode & { input: AudioNode } {
  const THRESHOLD = -2;
  const RATIO = 20;
  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = THRESHOLD;
  compressor.knee.value = 0;
  compressor.ratio.value = RATIO;
  compressor.attack.value = 0.001;
  compressor.release.value = 0.12;
  // Chrome adds make-up gain of 0.6 × the gain reduction at 0 dBFS; take it back out
  const makeUp = ctx.createGain();
  makeUp.gain.value = Math.pow(10, (-0.6 * -THRESHOLD * (1 - 1 / RATIO)) / 20);
  // Identity up to 0.8, then a tanh knee that never reaches 1
  const clip = ctx.createWaveShaper();
  const curve = new Float32Array(4097);
  for (let i = 0; i < curve.length; i++) {
    const x = (i / (curve.length - 1)) * 2 - 1;
    const a = Math.abs(x);
    curve[i] = a <= 0.8 ? x : Math.sign(x) * (0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2));
  }
  clip.curve = curve;
  clip.oversample = '2x';
  compressor.connect(makeUp).connect(clip);
  return Object.assign(clip, { input: compressor });
}

/** A track's notes as the scheduler plays them: through its arpeggiator, transposed, in start order */
export function trackNotes(track: Track, ppq: number): Note[] {
  const transpose = track.transpose ?? 0;
  const notes = track.arp && !track.arp.bypass ? arpeggiate(track.notes, track.arp, ppq) : track.notes;
  return notes
    .map(([tick, length, key, velocity]): Note => [tick, length, key + transpose, velocity])
    .sort((a, b) => a[0] - b[0] || a[2] - b[2]);
}

export function buildSong(ctx: BaseAudioContext, song: Song, destination: AudioNode, start = ctx.currentTime): BuiltSong {
  const tempo = new TempoMap(song.ppq, song.tempo);
  const params = new ParamRegistry(tempo);
  const seed = song.seed ?? 0;

  const { result, sources } = collectSources(() => {
    const outputs = new Map<string, AudioNode>();
    const inputs = new Map<string, AudioNode>();

    // Master: gain, then a limiter just under full scale
    const master = ctx.createGain();
    params.add('master.gain', master.gain, song.master?.gain ?? 1);
    let masterOut: AudioNode = master;
    if (song.master?.limiter ?? true) {
      const l = limiter(ctx);
      master.connect(l.input);
      masterOut = l;
    }
    masterOut.connect(destination);
    inputs.set('master', master);

    // Effects and buses
    for (const [id, def] of Object.entries(song.nodes)) {
      const unit = createFx(ctx, id, def, params, start, seed);
      inputs.set(id, unit.input);
      outputs.set(id, unit.output);
    }

    // Tracks
    const tracks: TrackRuntime[] = song.tracks.map(track => {
      const patch = song.patches[track.patch];
      const instrument: TrackSound =
        patch.type === 'stack'
          ? new StackInstrument(ctx, patch, song.patches, params, track.id, seed, start)
          : new Instrument(ctx, patch, params, track.id, seed, start);
      const fader = ctx.createGain();
      params.add(`${track.id}.gain`, fader.gain, track.gain ?? 1);
      const pan = ctx.createStereoPanner();
      params.add(`${track.id}.pan`, pan.pan, track.pan ?? 0);
      const layer = ctx.createGain();
      const mute = ctx.createGain();
      mute.gain.value = track.mute ? 0 : 1;
      instrument.output.connect(fader).connect(pan).connect(layer).connect(mute);
      outputs.set(track.id, mute);
      return { track, instrument, notes: trackNotes(track, song.ppq), layer, mute };
    });

    // Edges
    for (const [from, to, level] of song.edges) {
      const g = ctx.createGain();
      params.add(`${from}>${to}`, g.gain, level ?? 1);
      outputs.get(from)!.connect(g).connect(inputs.get(to)!);
    }

    const macros = new Macros(ctx, song.macros ?? [], params, start);

    return { tracks, masterOut, macros };
  });

  return {
    song,
    tempo,
    params,
    tracks: result.tracks,
    macros: result.macros,
    dispose() {
      for (const t of result.tracks) {
        t.instrument.allOff(ctx.currentTime);
        t.instrument.dispose();
      }
      for (const s of sources) {
        try {
          s.stop();
        } catch {
          // Never started, or already stopped
        }
      }
      result.masterOut.disconnect();
    },
  };
}
