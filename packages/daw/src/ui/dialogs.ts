import { SongError } from '@basementuniverse/song-runtime';
import { el } from './dom';

/** A modal message, closed with its button or Escape */
export function showDialog(title: string, body: Node | string) {
  const dialog = el(
    'dialog',
    { class: 'dialog' },
    el('h2', { text: title }),
    typeof body === 'string' ? el('p', { text: body }) : body,
    el('form', { attrs: { method: 'dialog' } }, el('button', { text: 'OK', attrs: { autofocus: true } })),
  );
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}

/** Explain an error; a song that doesn't validate lists every problem */
export function showError(title: string, error: unknown) {
  if (error instanceof SongError) {
    const list = el('ul', { class: 'problems' });
    for (const p of error.problems) list.append(el('li', {}, el('code', { text: p.path || '(song)' }), ` ${p.message}`));
    showDialog(title, el('div', {}, el('p', { text: 'This song file has problems:' }), list));
  } else {
    showDialog(title, error instanceof Error ? error.message : String(error));
  }
}

/** A short message at the bottom of the window that fades away */
export function toast(message: string) {
  const t = el('div', { class: 'toast', text: message });
  document.body.append(t);
  setTimeout(() => t.classList.add('gone'), 2200);
  setTimeout(() => t.remove(), 2800);
}

/** Open a dialog as a modal: keys stay inside it, a click outside closes it */
export function modal(dialog: HTMLDialogElement) {
  dialog.addEventListener('keydown', e => e.stopPropagation());
  dialog.addEventListener('click', e => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
  });
  dialog.addEventListener('close', () => dialog.remove());
  document.body.append(dialog);
  dialog.showModal();
}
