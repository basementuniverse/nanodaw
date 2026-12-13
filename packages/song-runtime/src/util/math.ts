export const midiToHz = (key: number) => 440 * Math.pow(2, (key - 69) / 12);

export const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));

export const dbToGain = (db: number) => Math.pow(10, db / 20);

export const gainToDb = (gain: number) => 20 * Math.log10(gain);

/**
 * Cancel a param's events from a time, holding the value it has then.
 * Firefox has no `cancelAndHoldAtTime`: there, events from the time on are
 * cancelled, and a ramp still running then jumps to its end value.
 */
export function holdAt(param: AudioParam, time: number) {
  if (typeof param.cancelAndHoldAtTime === 'function') param.cancelAndHoldAtTime(time);
  else param.cancelScheduledValues(time);
}
