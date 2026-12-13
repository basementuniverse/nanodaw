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
    fill(menu, entries(), close, onError);
    fit(menu);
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

function fill(menu: HTMLElement, entries: MenuEntry[], close: () => void, onError: (e: unknown) => void) {
  menu.replaceChildren();
  for (const entry of entries) {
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
}

/** Fit the window: a long menu scrolls rather than running off the top or bottom */
function fit(menu: HTMLElement) {
  menu.style.maxHeight = '';
  const rect = menu.getBoundingClientRect();
  const margin = 8;
  if (rect.top < margin) menu.style.maxHeight = `${rect.bottom - margin}px`;
  else if (rect.bottom > window.innerHeight - margin) menu.style.maxHeight = `${window.innerHeight - margin - rect.top}px`;
}

let popup: HTMLElement | null = null;

/** A menu at the pointer, for right-clicks */
export function contextMenu(x: number, y: number, entries: MenuEntry[], onError: (e: unknown) => void) {
  popup?.remove();
  const menu = el('div', { class: 'menu context', attrs: { role: 'menu' } });
  popup = menu;
  const close = () => {
    menu.remove();
    if (popup === menu) popup = null;
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', escape, true);
  };
  const outside = (e: Event) => {
    if (!menu.contains(e.target as Node)) close();
  };
  const escape = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    close();
  };
  document.body.append(menu);
  fill(menu, entries, close, onError);
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - menu.offsetWidth - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - menu.offsetHeight - 8))}px`;
  fit(menu);
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('keydown', escape, true);
}
