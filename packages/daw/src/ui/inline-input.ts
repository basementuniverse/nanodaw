import { el } from './dom';

/**
 * A text box floating over the page at a point (fixed position), for
 * renaming things drawn on a canvas. Enter or leaving it commits; Escape
 * cancels. Keys typed into it don't reach the DAW's shortcuts.
 */
export function inlineInput(options: { x: number; y: number; width?: number; value: string; onCommit: (value: string) => void }) {
  const input = el('input', {
    class: 'inline-input',
    style: `left:${Math.round(options.x)}px;top:${Math.round(options.y)}px;width:${options.width ?? 140}px`,
    attrs: { value: options.value, spellcheck: 'false' },
  });
  document.body.append(input);
  input.focus();
  input.select();
  let done = false;
  const finish = (save: boolean) => {
    if (done) return;
    done = true;
    const value = input.value.trim();
    input.remove();
    if (save && value && value !== options.value) options.onCommit(value);
  };
  input.addEventListener('keydown', e => {
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
    e.stopPropagation();
  });
  input.addEventListener('blur', () => finish(true));
}
