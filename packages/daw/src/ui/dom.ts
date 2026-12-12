type Child = Node | string | null | undefined | false;

export interface Props {
  class?: string;
  text?: string;
  title?: string;
  style?: string;
  /** Event handlers: { click: e => ... } */
  on?: Partial<{ [K in keyof HTMLElementEventMap]: (event: HTMLElementEventMap[K]) => void }>;
  /** data-* attributes */
  data?: Record<string, string>;
  /** Any other attributes */
  attrs?: Record<string, string | boolean>;
}

/** Make an element: el('button', { class: 'x', on: { click } }, 'Label') */
export function el<K extends keyof HTMLElementTagNameMap>(tag: K, props: Props = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (props.class) e.className = props.class;
  if (props.text !== undefined) e.textContent = props.text;
  if (props.title) e.title = props.title;
  if (props.style) e.style.cssText = props.style;
  for (const [k, v] of Object.entries(props.data ?? {})) e.dataset[k] = v;
  for (const [k, v] of Object.entries(props.attrs ?? {})) {
    if (v === false) continue;
    e.setAttribute(k, v === true ? '' : v);
  }
  for (const [type, handler] of Object.entries(props.on ?? {})) e.addEventListener(type, handler as EventListener);
  for (const c of children) if (c) e.append(c);
  return e;
}

/**
 * A canvas that keeps its backing store matched to its CSS size and the
 * screen's pixel ratio, and redraws (once per frame at most) when asked.
 */
export class Canvas {
  public readonly element: HTMLCanvasElement;
  public readonly ctx: CanvasRenderingContext2D;
  public width = 0;
  public height = 0;
  private frame = 0;

  public constructor(className: string, private readonly draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => void) {
    this.element = el('canvas', { class: className });
    this.ctx = this.element.getContext('2d')!;
    new ResizeObserver(() => this.resize()).observe(this.element);
  }

  private resize() {
    const rect = this.element.getBoundingClientRect();
    const ratio = window.devicePixelRatio || 1;
    this.width = rect.width;
    this.height = rect.height;
    this.element.width = Math.round(rect.width * ratio);
    this.element.height = Math.round(rect.height * ratio);
    this.paint();
  }

  /** Ask for a redraw on the next frame */
  public invalidate() {
    if (!this.frame) this.frame = requestAnimationFrame(() => this.paint());
  }

  private paint() {
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    if (!this.width || !this.height) return;
    const ratio = this.element.width / this.width;
    this.ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    this.draw(this.ctx, this.width, this.height);
  }

  /** Pointer position in CSS pixels, relative to the canvas */
  public point(e: MouseEvent): { x: number; y: number } {
    const rect = this.element.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }
}

/** Track a pointer drag from pointerdown to pointerup, even outside the element */
export function drag(e: PointerEvent, move: (e: PointerEvent) => void, up?: (e: PointerEvent) => void) {
  const target = e.target as Element;
  target.setPointerCapture(e.pointerId);
  const onMove = (m: PointerEvent) => move(m);
  const onUp = (u: PointerEvent) => {
    target.removeEventListener('pointermove', onMove as EventListener);
    target.removeEventListener('pointerup', onUp as EventListener);
    target.removeEventListener('pointercancel', onUp as EventListener);
    up?.(u);
  };
  target.addEventListener('pointermove', onMove as EventListener);
  target.addEventListener('pointerup', onUp as EventListener);
  target.addEventListener('pointercancel', onUp as EventListener);
}

/** Is the user typing into a field (so shortcuts should leave keys alone)? */
export function typing(e: KeyboardEvent): boolean {
  const t = e.target as HTMLElement | null;
  if (!t) return false;
  return t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName);
}
