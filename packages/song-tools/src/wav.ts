// WAV encoding and level measurement, shared by the render page (in Chrome) and tests.

/** Interleaved PCM WAV, 16 or 24 bits, with TPDF dither for 16 */
export function encodeWav(channels: Float32Array[], sampleRate: number, bits: 16 | 24 = 24): ArrayBuffer {
  const frames = channels[0].length;
  const bytes = bits / 8;
  const dataSize = frames * channels.length * bytes;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);
  const text = (offset: number, s: string) => {
    for (let i = 0; i < s.length; i++) view.setUint8(offset + i, s.charCodeAt(i));
  };
  text(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); // PCM
  view.setUint16(22, channels.length, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * channels.length * bytes, true);
  view.setUint16(32, channels.length * bytes, true);
  view.setUint16(34, bits, true);
  text(36, 'data');
  view.setUint32(40, dataSize, true);

  const max = 2 ** (bits - 1) - 1;
  let seed = 1;
  const rand = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
  let offset = 44;
  for (let i = 0; i < frames; i++) {
    for (const data of channels) {
      const dither = bits === 16 ? (rand() - rand()) / max : 0;
      const v = Math.round(Math.max(-1, Math.min(1, data[i] + dither)) * max);
      if (bits === 16) view.setInt16(offset, v, true);
      else {
        view.setUint8(offset, v & 0xff);
        view.setUint8(offset + 1, (v >> 8) & 0xff);
        view.setUint8(offset + 2, (v >> 16) & 0xff);
      }
      offset += bytes;
    }
  }
  return buffer;
}

export interface Levels {
  seconds: number;
  peakDb: number;
  rmsDb: number;
  /** The loudest 400 ms window, as RMS */
  loudestDb: number;
  /** Samples at or above 0.999 */
  clipped: number;
  /** Samples that aren't finite numbers */
  invalid: number;
  /** The largest sample-to-sample jump, a rough click detector */
  maxStep: number;
}

export function measure(channels: Float32Array[], sampleRate: number): Levels {
  const frames = channels[0].length;
  let peak = 0;
  let sum = 0;
  let clipped = 0;
  let invalid = 0;
  let maxStep = 0;
  const window = Math.floor(sampleRate * 0.4);
  let loudest = 0;
  for (const data of channels) {
    let windowSum = 0;
    for (let i = 0; i < frames; i++) {
      const v = data[i];
      if (!Number.isFinite(v)) {
        invalid++;
        continue;
      }
      const a = Math.abs(v);
      if (a > peak) peak = a;
      if (a >= 0.999) clipped++;
      sum += v * v;
      windowSum += v * v;
      if (i >= window) windowSum -= data[i - window] * data[i - window];
      if (i >= window) loudest = Math.max(loudest, windowSum / window);
      if (i > 0) maxStep = Math.max(maxStep, Math.abs(v - data[i - 1]));
    }
  }
  const db = (x: number) => Math.round(20 * Math.log10(Math.max(x, 1e-10)) * 10) / 10;
  return {
    seconds: frames / sampleRate,
    peakDb: db(peak),
    rmsDb: db(Math.sqrt(sum / (frames * channels.length))),
    loudestDb: db(Math.sqrt(loudest)),
    clipped,
    invalid,
    maxStep: Math.round(maxStep * 1000) / 1000,
  };
}
