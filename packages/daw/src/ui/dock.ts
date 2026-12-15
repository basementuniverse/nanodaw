import type { Engine } from '../audio/engine';
import type { LiveInput } from '../audio/live-input';
import type { MidiLearn } from '../audio/midi-learn';
import type { Store, View } from '../state/store';
import { trackColour } from '../view/time-view';
import { drag, el } from './dom';
import { icon } from './icons';
import { keyName } from '../view/grid';
import { showError } from './dialogs';
import { createPatchEditor } from './patch-editor';
import { createPianoRoll } from './piano-roll';
import { createAutomation } from './automation';
import { createMacroStrip } from './macro-strip';
import { arpOf, createArpStrip, toggleArp } from './arp-strip';
import { createRouting } from './routing';
import { showMidiMappings } from './midi-mappings';

/** The bottom panel: piano roll, patch and routing, as tabs, with a draggable top edge */
export function createDock(store: Store, engine: Engine, live: LiveInput, learn: MidiLearn) {
  const piano = createPianoRoll(store, engine, e => showError('Couldn’t do that', e));
  const patch = createPatchEditor(store);
  const routing = createRouting(store, e => showError('Couldn’t do that', e));
  const automation = createAutomation(store, engine, e => showError('Couldn’t do that', e));
  const macros = createMacroStrip(store);
  const arpStrip = createArpStrip(store);

  const tab = (id: View['dock'], label: string) =>
    el('button', { class: 'tab', text: label, data: { tab: id }, on: { click: () => store.setView({ dock: id }) } });
  const tabs = [tab('piano', 'Piano roll'), tab('patch', 'Patch'), tab('routing', 'Routing'), tab('automation', 'Automation')];
  const trackLabel = el('span', { class: 'dock-track' });
  const ghosts = el(
    'button',
    { class: 'tool small', title: 'Show other tracks’ notes (G)', on: { click: () => store.setView({ ghosts: !store.view.ghosts }) } },
    icon('ghosts'),
  );
  // Live input: the computer keyboard and MIDI devices play the selected track
  const keyboard = el('button', {
    class: 'tool text live',
    title: 'Play the selected track from the computer keyboard (`): A–’ are the keys, Z X change octave, C V velocity',
    on: { click: () => live.setKeyboard(!live.keyboard) },
  });
  const midi = el('button', { class: 'tool text live', on: { click: () => void live.connectMidi(true) } });
  const mappingCount = el('span', { class: 'mapping-count' });
  const mappings = el(
    'button',
    { class: 'tool small mappings-button', on: { click: () => showMidiMappings(store, learn, live) } },
    icon('mappings'),
    mappingCount,
  );
  const arp = el('button', {
    class: 'tool text live',
    text: 'Arp',
    title: 'Arpeggiator: the selected track plays the keys held as a pattern, or as repeated chords (live, and as the song plays)',
    on: { click: () => toggleArp(store) },
  });
  function renderLive() {
    keyboard.classList.toggle('on', live.keyboard);
    keyboard.textContent = live.keyboard ? `Keys ${keyName(live.base)} · vel ${live.velocity}` : 'Keys';
    const names = live.devices.join(', ');
    midi.textContent =
      live.midi === 'on' ? (live.devices.length ? `MIDI · ${live.devices.length === 1 ? names : `${live.devices.length} inputs`}` : 'MIDI · no inputs') : live.midi === 'asking' ? 'MIDI…' : 'MIDI';
    midi.title =
      live.midi === 'on'
        ? names
          ? `Playing the selected track from ${names}`
          : 'No MIDI inputs: plug one in'
        : live.midi === 'denied'
          ? 'Chrome was not allowed to use MIDI devices: allow it in the site settings, then click again'
          : live.midi === 'unsupported'
            ? 'This browser has no Web MIDI'
            : 'Connect to MIDI keyboards (Chrome will ask)';
    midi.classList.toggle('on', live.midi === 'on' && live.devices.length > 0);
    midi.classList.toggle('error', live.midi === 'denied' || live.midi === 'unsupported');
    const count = learn.mappings.length;
    mappingCount.textContent = count ? String(count) : '';
    mappings.title = count ? `MIDI mappings: ${count} control${count === 1 ? '' : 's'} mapped` : 'MIDI mappings: none yet';
    mappings.setAttribute('aria-label', mappings.title);
    mappings.classList.toggle('learning', !!learn.learning);
  }
  live.onChange(renderLive);
  learn.onChange(renderLive);
  renderLive();

  const handle = el('div', { class: 'dock-handle', title: 'Drag to resize' });
  handle.addEventListener('pointerdown', e => {
    const start = e.clientY;
    const from = store.view.dockHeight;
    drag(e, m => store.setView({ dockHeight: Math.max(160, Math.min(window.innerHeight - 220, from + start - m.clientY)) }));
  });

  const pianoPane = el('div', { class: 'dock-pane' }, piano.element);
  const patchPane = el('div', { class: 'dock-pane' }, patch.element);
  const routingPane = el('div', { class: 'dock-pane' }, routing.element);
  const automationPane = el('div', { class: 'dock-pane' }, automation.element);
  const element = el(
    'section',
    { class: 'dock' },
    handle,
    el('div', { class: 'dock-head' }, ...tabs, trackLabel, el('div', { class: 'spacer' }), piano.tools, ghosts, arp, keyboard, midi, mappings),
    macros.element,
    arpStrip.element,
    pianoPane,
    patchPane,
    routingPane,
    automationPane,
  );

  let shown: View['dock'] | null = null;
  function render() {
    const { view, song } = store;
    element.style.height = `${view.dockHeight}px`;
    for (const t of tabs) t.classList.toggle('on', t.dataset.tab === view.dock);
    pianoPane.hidden = view.dock !== 'piano';
    routingPane.hidden = view.dock !== 'routing';
    patchPane.hidden = view.dock !== 'patch';
    automationPane.hidden = view.dock !== 'automation';
    patch.element.hidden = view.dock !== 'patch';
    if (shown !== view.dock) {
      shown = view.dock;
      routing.setVisible(view.dock === 'routing');
      if (view.dock === 'patch') patch.show();
      if (view.dock === 'automation') automation.show();
    }
    const index = song.tracks.findIndex(t => t.id === view.selected);
    const track = song.tracks[index];
    trackLabel.textContent = track ? track.name : '';
    trackLabel.style.setProperty('--colour', track ? trackColour(index) : 'transparent');
    trackLabel.hidden = view.dock === 'routing' || view.dock === 'automation';
    ghosts.hidden = view.dock !== 'piano';
    piano.tools.hidden = view.dock !== 'piano';
    ghosts.classList.toggle('on', view.ghosts);
    const trackArp = arpOf(song, view.selected);
    arp.classList.toggle('on', !!trackArp && !trackArp.bypass);
    arp.disabled = !track;
  }
  store.subscribe(render);
  render();

  return { element, piano, patch, routing, automation };
}
