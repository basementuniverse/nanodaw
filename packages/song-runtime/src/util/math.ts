export const midiToHz = (key: number) => 440 * Math.pow(2, (key - 69) / 12);

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export const dbToGain = (db: number) => Math.pow(10, db / 20);

export const gainToDb = (gain: number) => 20 * Math.log10(gain);
