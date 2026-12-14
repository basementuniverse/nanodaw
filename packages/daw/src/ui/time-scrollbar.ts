import type { Tick } from '@basementuniverse/song-runtime';
import type { TimeView } from '../view/time-view';
import { drag, el } from './dom';

/**
 * A horizontal scroll bar under a timeline. It covers the song (plus
 * `length`'s room past the end), or as far as the view has gone if that's
 * further. Drag the thumb to scroll; click either side of it to jump there.
 * Call `update` after the view changes (its width is set when the timeline
 * draws, so at the end of that is a good place).
 */
export function createTimeScrollbar(view: TimeView, length: () => Tick, onScroll: () => void) {
  const thumb = el('div', { class: 'time-scroll-thumb' });
  const element = el('div', { class: 'time-scroll', title: 'Drag to scroll; Shift+drag the view to pan' }, thumb);
  const total = () => Math.max(1, length(), view.end);

  function update() {
    const t = total();
    const span = view.end - view.start;
    thumb.style.left = `${(view.start / t) * 100}%`;
    thumb.style.width = `${Math.min(1, span / t) * 100}%`;
  }

  element.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    e.preventDefault();
    const rect = element.getBoundingClientRect();
    // Hold the range still for the drag, so the thumb stays under the pointer
    const t = total();
    const span = view.end - view.start;
    const ticksPerPx = t / rect.width;
    const set = (start: Tick) => {
      view.start = Math.max(0, Math.min(t - span, start));
      onScroll();
      update();
    };
    // A click beside the thumb centres it there, and the drag carries on from it
    if (e.target !== thumb) set((e.clientX - rect.left) * ticksPerPx - span / 2);
    const start0 = view.start;
    const x0 = e.clientX;
    element.classList.add('dragging');
    drag(
      e,
      m => set(start0 + (m.clientX - x0) * ticksPerPx),
      () => element.classList.remove('dragging'),
    );
  });

  return { element, update };
}
