import { el } from './dom';

export type MenuEntry =
  | { label: string; shortcut?: string; disabled?: boolean; title?: string; run: () => unknown }
  | { heading: string }
  | { note: string };

/**
 * A drop-down menu on a button. Its entries are built each time it opens,
 * so labels can say what they'll act on ("Delete bars 5–8").
 */
export function dropdown(button: HTMLButtonElement, entries: () => MenuEntry[], onError: (e: unknown) => void, align: 'left' | 'right' = 'left') {
  const menu = el('div', { class: `menu${align === 'right' ? ' right' : ''}`, attrs: { hidden: true, role: 'menu' } });
  const close = () => menu.setAttribute('hidden', '');
  function open() {
    menu.replaceChildren();
    for (const entry of entries()) {
      if ('heading' in entry) menu.append(el('div', { class: 'menu-heading', text: entry.heading }));
      else if ('note' in entry) menu.append(el('div', { class: 'menu-note', text: entry.note }));
      else {
        const item = el(
          'button',
          {
            class: 'menu-item',
            title: entry.title,
            attrs: { role: 'menuitem', ...(entry.disabled ? { disabled: true } : {}) },
            on: {
              click: async () => {
                close();
                try {
                  await entry.run();
                } catch (e) {
                  onError(e);
                }
              },
            },
          },
          el('span', { text: entry.label }),
          el('kbd', { text: entry.shortcut ?? '' }),
        );
        menu.append(item);
      }
    }
    menu.removeAttribute('hidden');
    // Fit the window: a long menu scrolls rather than running off the top or bottom
    menu.style.maxHeight = '';
    const rect = menu.getBoundingClientRect();
    const margin = 8;
    if (rect.top < margin) menu.style.maxHeight = `${rect.bottom - margin}px`;
    else if (rect.bottom > window.innerHeight - margin) menu.style.maxHeight = `${window.innerHeight - margin - rect.top}px`;
  }
  button.setAttribute('aria-haspopup', 'true');
  button.addEventListener('click', e => {
    e.stopPropagation();
    if (menu.hasAttribute('hidden')) open();
    else close();
  });
  document.addEventListener('click', e => {
    if (!menu.contains(e.target as Node)) close();
  });
  document.addEventListener('keydown', e => e.key === 'Escape' && close());
  return el('div', { class: 'menu-wrap' }, button, menu);
}
