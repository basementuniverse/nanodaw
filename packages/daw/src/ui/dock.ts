import type { Engine } from '../audio/engine';
import type { Store, View } from '../state/store';
import { trackColour } from '../view/time-view';
import { drag, el } from './dom';
import { icon } from './icons';
import { createPianoRoll } from './piano-roll';
import { createRouting } from './routing';

/** The bottom panel: piano roll and routing, as tabs, with a draggable top edge */
export function createDock(store: Store, engine: Engine) {
  const piano = createPianoRoll(store, engine);
  const routing = createRouting(store);

  const tab = (id: View['dock'], label: string) =>
    el('button', { class: 'tab', text: label, data: { tab: id }, on: { click: () => store.setView({ dock: id }) } });
  const tabs = [tab('piano', 'Piano roll'), tab('routing', 'Routing')];
  const trackLabel = el('span', { class: 'dock-track' });
  const ghosts = el(
    'button',
    { class: 'tool small', title: 'Show other tracks’ notes (G)', on: { click: () => store.setView({ ghosts: !store.view.ghosts }) } },
    icon('ghosts'),
  );
  const handle = el('div', { class: 'dock-handle', title: 'Drag to resize' });
  handle.addEventListener('pointerdown', e => {
    const start = e.clientY;
    const from = store.view.dockHeight;
    drag(e, m => store.setView({ dockHeight: Math.max(160, Math.min(window.innerHeight - 220, from + start - m.clientY)) }));
  });

  const pianoPane = el('div', { class: 'dock-pane' }, piano.element);
  const routingPane = el('div', { class: 'dock-pane' }, routing.element);
  const element = el(
    'section',
    { class: 'dock' },
    handle,
    el('div', { class: 'dock-head' }, ...tabs, trackLabel, el('div', { class: 'spacer' }), ghosts),
    pianoPane,
    routingPane,
  );

  let shown: View['dock'] | null = null;
  function render() {
    const { view, song } = store;
    element.style.height = `${view.dockHeight}px`;
    for (const t of tabs) t.classList.toggle('on', t.dataset.tab === view.dock);
    pianoPane.hidden = view.dock !== 'piano';
    routingPane.hidden = view.dock !== 'routing';
    if (shown !== view.dock) {
      shown = view.dock;
      routing.setVisible(view.dock === 'routing');
    }
    const index = song.tracks.findIndex(t => t.id === view.selected);
    const track = song.tracks[index];
    trackLabel.textContent = track ? track.name : '';
    trackLabel.style.setProperty('--colour', track ? trackColour(index) : 'transparent');
    trackLabel.hidden = view.dock !== 'piano';
    ghosts.hidden = view.dock !== 'piano';
    ghosts.classList.toggle('on', view.ghosts);
  }
  store.subscribe(render);
  render();

  return { element, piano, routing };
}
