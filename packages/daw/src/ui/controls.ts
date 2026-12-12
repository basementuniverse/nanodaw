import { drag, el } from './dom';

/** Maps a control's travel (0 to 1) to a value and back */
export interface Scale {
  toValue(pos: number): number;
  toPos(value: number): number;
}

export const linear = (min: number, max: number): Scale => ({
  toValue: pos => min + pos * (max - min),
  toPos: value => (value - min) / (max - min),
});

/** Equal ratios per step: frequencies, rates */
export const logScale = (min: number, max: number): Scale => ({
  toValue: pos => min * Math.pow(max / min, pos),
  toPos: value => Math.log(Math.max(min, value) / min) / Math.log(max / min),
});

/** Fine near `min`, coarse near `max`: times, small amounts */
export const curveScale = (min: number, max: number, power = 3): Scale => ({
  toValue: pos => min + Math.pow(Math.max(0, pos), power) * (max - min),
  toPos: value => Math.pow(Math.max(0, (value - min) / (max - min)), 1 / power),
});

/** Centred on 0, fine near the middle: −max to max */
export const bipolarScale = (max: number, power = 2): Scale => ({
  toValue: pos => Math.sign(pos - 0.5) * Math.pow(Math.abs(pos - 0.5) * 2, power) * max,
  toPos: value => 0.5 + (Math.sign(value) * Math.pow(Math.min(1, Math.abs(value) / max), 1 / power)) / 2,
});

/**
 * Gain as a fader moves: −∞ at the bottom, 0 dB about four fifths of the
 * way up, +6 dB at the top; most of the travel is near unity, where it
 * matters.
 */
export const faderGain: Scale = {
  toValue: pos => (pos <= 0 ? 0 : Math.pow(10, (-60 + 66 * Math.sqrt(pos)) / 20)),
  toPos: value => (value <= 0.001 ? 0 : Math.max(0, Math.min(1, Math.pow((20 * Math.log10(value) + 60) / 66, 2)))),
};

export function formatDb(gain: number): string {
  if (gain <= 0.001) return '−∞';
  const db = 20 * Math.log10(gain);
  const text = Math.abs(db) < 0.05 ? '0.0' : db.toFixed(1);
  return `${db > 0.05 ? '+' : ''}${text.replace('-', '−')} dB`;
}

export function formatPan(pan: number): string {
  const p = Math.round(pan * 100);
  return p === 0 ? 'C' : p < 0 ? `L${-p}` : `R${p}`;
}

export interface ControlOptions {
  value: number;
  /** Double-click returns here */
  default: number;
  scale: Scale;
  format: (value: number) => string;
  label?: string;
  /** Round values to this step */
  step?: number;
  /** While moving */
  onInput: (value: number) => void;
  /** When a drag or a wheel run ends */
  onCommit?: () => void;
}

/** Shared behaviour of knobs and faders: dragging, wheel, reset, readout */
abstract class Control {
  public readonly element: HTMLElement;
  protected pos = 0;
  private value: number;
  private active = false;
  private wheelTimer = 0;

  protected constructor(
    protected readonly options: ControlOptions,
    className: string,
  ) {
    this.value = options.value;
    this.element = el('div', { class: `control ${className}`, attrs: { tabindex: '0', role: 'slider' } });
    if (options.label) this.element.setAttribute('aria-label', options.label);
    this.element.addEventListener('dblclick', () => this.input(this.options.scale.toPos(this.options.default), true));
    this.element.addEventListener('wheel', e => this.wheel(e), { passive: false });
    this.element.addEventListener('keydown', e => this.key(e));
  }

  /** Set from outside (undo, another view); ignored mid-drag */
  public set(value: number) {
    if (this.active || value === this.value) return;
    this.value = value;
    this.pos = this.clampPos(this.options.scale.toPos(value));
    this.render();
  }

  protected clampPos(pos: number) {
    return Math.max(0, Math.min(1, pos));
  }

  protected input(pos: number, commit = false) {
    this.pos = this.clampPos(pos);
    let value = this.options.scale.toValue(this.pos);
    const step = this.options.step;
    if (step) value = Math.round(value / step) * step;
    this.value = value;
    this.render();
    this.options.onInput(value);
    if (commit) this.options.onCommit?.();
  }

  protected startDrag(e: PointerEvent, move: (e: PointerEvent) => void) {
    this.active = true;
    this.element.classList.add('active');
    drag(e, move, () => {
      this.active = false;
      this.element.classList.remove('active');
      this.options.onCommit?.();
    });
  }

  private wheel(e: WheelEvent) {
    e.preventDefault();
    const delta = -Math.sign(e.deltaY || e.deltaX) * (e.shiftKey ? 0.002 : 0.02);
    this.input(this.pos + delta);
    clearTimeout(this.wheelTimer);
    this.wheelTimer = window.setTimeout(() => this.options.onCommit?.(), 400);
  }

  private key(e: KeyboardEvent) {
    const fine = e.shiftKey ? 0.002 : 0.02;
    const delta = { ArrowUp: fine, ArrowRight: fine, ArrowDown: -fine, ArrowLeft: -fine } as Record<string, number>;
    if (!(e.key in delta)) return;
    e.preventDefault();
    e.stopPropagation();
    this.input(this.pos + delta[e.key], true);
  }

  protected get text(): string {
    return this.options.format(this.value);
  }

  protected render() {
    this.element.title = `${this.options.label ? `${this.options.label}: ` : ''}${this.text}`;
    this.element.setAttribute('aria-valuetext', this.text);
  }
}

/** A rotary knob: drag up and down (Shift for fine), wheel, double-click to reset */
export class Knob extends Control {
  private readonly arc: SVGPathElement;
  private readonly pointer: SVGLineElement;

  public constructor(options: ControlOptions & { bipolar?: boolean }) {
    super(options, 'knob');
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 32 32');
    svg.innerHTML = `<circle class="knob-track" cx="16" cy="16" r="12"/><path class="knob-arc"/><circle class="knob-cap" cx="16" cy="16" r="8.5"/><line class="knob-pointer" x1="16" y1="16" x2="16" y2="9"/>`;
    this.arc = svg.querySelector('.knob-arc')!;
    this.pointer = svg.querySelector('.knob-pointer')!;
    this.element.append(svg);
    this.element.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const start = e.clientY;
      const from = this.pos;
      this.startDrag(e, m => this.input(from + (start - m.clientY) / (m.shiftKey ? 600 : 150)));
    });
    this.pos = this.clampPos(options.scale.toPos(options.value));
    this.bipolar = options.bipolar ?? false;
    this.render();
  }

  private bipolar = false;

  protected override render() {
    super.render();
    if (!this.arc) return;
    // 270° of travel, from 7:30 to 4:30
    const angle = (p: number) => ((-135 + p * 270) * Math.PI) / 180;
    const at = (p: number) => [16 + 12 * Math.sin(angle(p)), 16 - 12 * Math.cos(angle(p))];
    const from = this.bipolar ? 0.5 : 0;
    const [a, b] = [Math.min(from, this.pos), Math.max(from, this.pos)];
    const [x1, y1] = at(a);
    const [x2, y2] = at(b);
    const large = (b - a) * 270 > 180 ? 1 : 0;
    this.arc.setAttribute('d', b - a < 0.001 ? '' : `M${x1},${y1} A12,12 0 ${large} 1 ${x2},${y2}`);
    const [px, py] = [16 + 7 * Math.sin(angle(this.pos)), 16 - 7 * Math.cos(angle(this.pos))];
    this.pointer.setAttribute('x2', String(px));
    this.pointer.setAttribute('y2', String(py));
  }
}

/** A horizontal fader with a value readout: click or drag to set, wheel, double-click to reset */
export class Fader extends Control {
  private readonly fill: HTMLElement;
  private readonly thumb: HTMLElement;
  private readonly readout: HTMLElement;

  public constructor(options: ControlOptions) {
    super(options, 'fader');
    const track = el('div', { class: 'fader-track' });
    this.fill = el('div', { class: 'fader-fill' });
    this.thumb = el('div', { class: 'fader-thumb' });
    this.readout = el('div', { class: 'fader-readout' });
    track.append(this.fill, this.thumb);
    this.element.append(track, this.readout);
    track.addEventListener('pointerdown', e => {
      if (e.button !== 0) return;
      const rect = track.getBoundingClientRect();
      const at = (x: number) => (x - rect.left) / rect.width;
      // Fine moves with Shift are relative, so they don't jump
      const start = e.clientX;
      const from = this.pos;
      this.input(e.shiftKey ? from : at(e.clientX));
      this.startDrag(e, m => this.input(m.shiftKey ? from + (m.clientX - start) / (rect.width * 4) : at(m.clientX)));
    });
    this.pos = this.clampPos(options.scale.toPos(options.value));
    this.render();
  }

  protected override render() {
    super.render();
    if (!this.fill) return;
    this.fill.style.width = `${this.pos * 100}%`;
    this.thumb.style.left = `${this.pos * 100}%`;
    this.readout.textContent = this.text;
  }
}
