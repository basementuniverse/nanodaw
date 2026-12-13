// How values read on knobs, lanes and readouts

export const seconds = (v: number) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`);
export const millis = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)} ms`;
export const hertz = (v: number) => (v < 1000 ? `${v < 10 ? v.toFixed(2) : v < 100 ? v.toFixed(1) : Math.round(v)} Hz` : `${(v / 1000).toFixed(2)} kHz`);
export const percent = (v: number) => `${Math.round(v * 100)}%`;
export const signed = (v: number, digits: number, unit: string) => `${v > 0 ? '+' : ''}${v.toFixed(digits).replace('-', '−')}${unit}`;
export const cents = (v: number) => signed(Math.round(v), 0, ' ct');
export const octaves = (v: number) => signed(v, 2, ' oct');
export const decibels = (v: number) => signed(v, 1, ' dB');
/** A linear gain, in dB */
export const level = (v: number) => (v <= 0.001 ? '−∞' : `${(20 * Math.log10(v)).toFixed(1).replace('-', '−')} dB`);
export const quality = (v: number) => `Q ${v.toFixed(2)}`;

/** Three significant figures: knobs don't need more, and files stay readable */
export const tidy = (v: number) => (v === 0 ? 0 : Number(v.toPrecision(3)));
