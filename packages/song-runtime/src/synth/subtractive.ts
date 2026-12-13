import type { OscName, SubtractivePatch } from '../format/types';
import { gain, noiseBuffer } from './sources';
import { kRate, unisonCopies, type Source } from './voice';

// The subtractive oscillators: up to three, each a saw, square, pulse,
// triangle, sine or noise, with unison. The instrument puts them through
// the filter and the amp.

export const OSCS: OscName[] = ['osc1', 'osc2', 'osc3'];

export const subtractive: Source<SubtractivePatch> = {
  values(patch) {
    const values: [string, number][] = [];
    for (const name of OSCS) {
      const osc = patch[name];
      if (osc) values.push([`${name}.level`, osc.level], [`${name}.detune`, osc.detune ?? 0], [`${name}.width`, osc.width ?? 0.5]);
    }
    return values;
  },

  build(b, patch) {
    const { ctx, voice, time, rand } = b;
    for (const name of OSCS) {
      const osc = patch[name];
      if (!osc) continue;
      const level = ctx.createGain();
      kRate(level.gain);
      level.gain.value = 0;
      voice.link(b.ctl(`${name}.level`), level.gain);
      b.modulate(`${name}.level`, level.gain);
      level.connect(b.dest);

      if (osc.wave === 'noise') {
        const noise = ctx.createBufferSource();
        noise.buffer = noiseBuffer(ctx);
        noise.loop = true;
        noise.start(time, rand() * noise.buffer.duration);
        noise.connect(level);
        voice.sources.push(noise);
        continue;
      }

      const ratio = Math.pow(2, (osc.octave ?? 0) + (osc.semi ?? 0) / 12);
      const copies = unisonCopies(osc.unison);
      const sum = copies.length > 1 ? gain(ctx, 1 / Math.sqrt(copies.length)) : level;
      if (sum !== level) sum.connect(level);

      // Pulse width: a control in 0–1, scaled by the period into a delay time
      let width: GainNode | null = null;
      if (osc.wave === 'pulse') {
        width = gain(ctx, 1 / (b.freq * ratio));
        kRate(width.gain);
        voice.link(b.ctl(`${name}.width`), width);
        b.modulate(`${name}.width`, width.gain);
        voice.scaled.push({ param: width.gain, value: hz => 1 / (hz * ratio) });
      }

      for (const copy of copies) {
        const o = ctx.createOscillator();
        o.type = osc.wave === 'saw' || osc.wave === 'pulse' ? 'sawtooth' : osc.wave;
        b.pitch(o, ratio, `${name}.detune`, copy.cents);
        // A random start phase: start the oscillator part of a cycle early, while the VCA is closed
        o.start(Math.max(0, time - rand() / (b.freq * ratio)));
        voice.sources.push(o);

        let out: AudioNode = o;
        if (width) {
          // A band-limited pulse: a saw minus the same saw delayed by width × period
          const pulse = gain(ctx, 0.5);
          const delay = ctx.createDelay(0.1);
          kRate(delay.delayTime);
          delay.delayTime.value = 0;
          width.connect(delay.delayTime);
          o.connect(pulse);
          o.connect(delay).connect(gain(ctx, -1)).connect(pulse);
          out = pulse;
        }
        // Every copy is panned, the middle one too, so a spread doesn't change the balance
        if (copies.length > 1 && osc.unison!.spread > 0) {
          const pan = ctx.createStereoPanner();
          pan.pan.value = copy.pan;
          out.connect(pan);
          out = pan;
        }
        out.connect(sum);
      }
    }
  },
};
