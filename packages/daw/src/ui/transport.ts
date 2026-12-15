import { TempoMap } from '@basementuniverse/song-runtime';
import type { Engine } from '../audio/engine';
import type { Recorder } from '../audio/recorder';
import { newSong, setBpm, setMasterGain, setTitle } from '../state/edits';
import { DEMO_SONGS, downloadSong, openDemo, openSong, pickFile, saveSong } from '../state/files';
import type { Store } from '../state/store';
import { formatPosition, formatTime } from '../view/grid';
import { Fader, faderGain, formatDb } from './controls';
import { bindParam } from './param-menu';
import { el } from './dom';
import { icon } from './icons';
import { dropdown, type MenuEntry } from './menu';
import { showError, toast } from './dialogs';
import { exportSongForGame, exportWav } from '../state/export';
import { showShortcuts } from './shortcuts';
import { importMidi } from './import-dialog';

/** Ask before throwing away unsaved changes */
export function confirmDiscard(store: Store): boolean {
  return !store.dirty || confirm('Discard the unsaved changes to this song?');
}

export function createTransport(store: Store, engine: Engine, recorder: Recorder) {
  const button = (name: string, title: string, onClick: () => void) =>
    el('button', { class: `tool ${name}`, title, on: { click: onClick } }, icon(name));

  // ---- song menu -------------------------------------------------------------
  const menu = el('div', { class: 'menu', attrs: { hidden: true } });
  const menuButton = el('button', { class: 'menu-button', text: 'Song', title: 'Song menu', attrs: { 'aria-haspopup': 'true' } });
  const closeMenu = () => menu.setAttribute('hidden', '');
  const item = (label: string, shortcut: string, run: () => unknown) =>
    el(
      'button',
      {
        class: 'menu-item',
        on: {
          click: async () => {
            closeMenu();
            try {
              await run();
            } catch (e) {
              showError('Couldn’t do that', e);
            }
          },
        },
      },
      el('span', { text: label }),
      el('kbd', { text: shortcut }),
    );
  menu.append(
    item('New song', '', () => confirmDiscard(store) && store.load(newSong(), null)),
    item('Open…', 'Ctrl+O', () => confirmDiscard(store) && openSong(store)),
    item('Save', 'Ctrl+S', () => saveSong(store)),
    item('Save as…', 'Ctrl+Shift+S', () => saveSong(store, { as: true })),
    item('Download a copy', '', () => downloadSong(store)),
    item('Export for the game…', '', async () => {
      const done = await exportSongForGame(store);
      if (done) toast(done);
    }),
    item('Export WAV…', '', async () => {
      const done = await exportWav(store, () => toast('Rendering…'));
      if (done) toast(done);
    }),
    item('Import MIDI…', '', async () => {
      const file = await pickFile('.mid,.midi,.kar,.rmi,audio/midi');
      if (file) await importMidi(store, file, () => confirmDiscard(store));
    }),
  );
  const demos = Object.keys(DEMO_SONGS);
  if (demos.length) {
    menu.append(el('div', { class: 'menu-heading', text: 'Demo songs' }));
    for (const name of demos) menu.append(item(name, '', () => confirmDiscard(store) && openDemo(store, name)));
  }
  menuButton.addEventListener('click', e => {
    e.stopPropagation();
    if (menu.hasAttribute('hidden')) menu.removeAttribute('hidden');
    else closeMenu();
  });
  document.addEventListener('click', e => {
    if (!menu.contains(e.target as Node)) closeMenu();
  });
  document.addEventListener('keydown', e => e.key === 'Escape' && closeMenu());

  // ---- title ---------------------------------------------------------------
  const title = el('input', { class: 'song-title', title: 'Song title', attrs: { spellcheck: 'false' } });
  title.addEventListener('change', () => store.edit('Rename song', s => setTitle(s, title.value.trim() || 'Untitled')));
  title.addEventListener('keydown', e => e.key === 'Enter' && title.blur());

  // ---- undo -------------------------------------------------------------------
  const undo = button('undo', 'Undo', () => store.undo());
  const redo = button('redo', 'Redo', () => store.redo());

  // ---- transport ----------------------------------------------------------
  const home = button('home', 'Go to start (Enter)', () => engine.seek(store.view.looping && store.view.loop ? store.view.loop[0] : 0));
  const stop = button('stop', 'Stop (Space); twice to go back', () => engine.stop());
  const play = button('play', 'Play (Space)', () => (engine.playing ? engine.stop() : engine.play()));
  const loop = button('loop', 'Loop (L); drag in the ruler to set the range', () => toggleLoop(store));
  const follow = button('follow', 'Follow the playhead (F)', () => store.setView({ follow: !store.view.follow }));

  // ---- recording ------------------------------------------------------------------
  const record = button('record', 'Record (R): into the selected track, from the cursor after a count-in; while playing, starts now', () => {
    try {
      recorder.toggle();
    } catch (e) {
      showError('Can’t record', e);
    }
  });
  const click = button('click', 'Metronome', () => recorder.setPref('click', !recorder.prefs.click));
  const recordOptions = el('button', { class: 'tool small options', title: 'Recording options' }, icon('caret'));
  const checked = (on: boolean, label: string) => `${on ? '✓' : '\u2003'} ${label}`;
  const recordMenu = dropdown(
    recordOptions,
    (): MenuEntry[] => {
      const { countIn, quantise, offset, click: clicking } = recorder.prefs;
      return [
        { heading: 'Count-in' },
        ...[0, 1, 2].map(bars => ({ label: checked(countIn === bars, bars ? `${bars} bar${bars > 1 ? 's' : ''}` : 'None'), run: () => recorder.setPref('countIn', bars) })),
        { heading: 'Recording' },
        {
          label: checked(quantise, 'Quantise note starts'),
          title: 'To the piano roll’s grid (sixteenths when it’s Auto)',
          run: () => recorder.setPref('quantise', !quantise),
        },
        {
          label: `\u2003 Timing offset: ${offset} ms…`,
          title: 'If recorded notes land late, a positive offset moves them earlier',
          run: () => {
            const answer = prompt('Move recorded notes earlier by this many milliseconds (negative: later)', String(offset));
            const ms = Number(answer);
            if (answer !== null && Number.isFinite(ms)) recorder.setPref('offset', Math.max(-500, Math.min(500, Math.round(ms))));
          },
        },
        { heading: 'Metronome' },
        { label: checked(clicking, 'Click while playing'), run: () => recorder.setPref('click', !clicking) },
      ];
    },
    e => showError('Couldn’t do that', e),
  );

  // ---- displays -------------------------------------------------------------
  const position = el('div', { class: 'lcd-main' });
  const time = el('div', { class: 'lcd-sub' });
  const lcd = el('div', { class: 'lcd', title: 'Position: bar.beat.sixteenth' }, position, time);

  const bpm = el('input', { class: 'bpm', title: 'Tempo (scales the whole tempo map)', attrs: { type: 'number', min: '20', max: '400', step: '0.1' } });
  bpm.addEventListener('change', () => {
    const value = Number(bpm.value);
    if (value >= 20 && value <= 400) store.edit('Change tempo', s => setBpm(s, value));
    else bpm.value = String(store.song.tempo[0]?.[1] ?? 120);
  });
  const meter = el('div', { class: 'lcd-sub' });
  const tempoMap = el('div', { class: 'lcd-sub tempo-map' });
  const tempo = el('div', { class: 'lcd tempo' }, el('div', { class: 'lcd-row' }, bpm, el('span', { class: 'unit', text: 'bpm' })), el('div', { class: 'lcd-row' }, meter, tempoMap));

  const masterFader = new Fader({
    label: 'Master',
    value: store.song.master?.gain ?? 1,
    default: 1,
    scale: faderGain,
    format: formatDb,
    onInput: v => store.edit('Master level', s => setMasterGain(s, v), { merge: 'master.gain' }),
    onCommit: () => store.seal(),
  });
  const meterBars = [el('div', { class: 'meter-bar' }), el('div', { class: 'meter-bar' })];
  const meterEl = el('div', { class: 'meter', title: 'Master peak level' }, ...meterBars.map(b => el('div', { class: 'meter-channel' }, b)));
  bindParam(masterFader.element, 'master.gain');
  const master = el('div', { class: 'master' }, el('span', { class: 'label', text: 'Master' }), masterFader.element, meterEl);

  const element = el(
    'header',
    { class: 'transport' },
    el('div', { class: 'brand', text: 'nanodaw' }),
    el('div', { class: 'menu-wrap' }, menuButton, menu),
    title,
    el('div', { class: 'group' }, undo, redo),
    el('div', { class: 'group transport-buttons' }, home, stop, play, record, loop, follow),
    el('div', { class: 'group record-options' }, click, recordMenu),
    lcd,
    tempo,
    el('div', { class: 'spacer' }),
    master,
    el('button', { class: 'tool shortcuts-button', title: 'Keyboard shortcuts (?)', attrs: { 'aria-label': 'Keyboard shortcuts' }, on: { click: () => showShortcuts() } }, icon('keyboard')),
  );

  function render() {
    const { song, view } = store;
    if (document.activeElement !== title) title.value = song.title;
    if (document.activeElement !== bpm) bpm.value = String(song.tempo[0]?.[1] ?? 120);
    meter.textContent = song.meter.length ? `${song.meter[0][1]}/${song.meter[0][2]}` : '4/4';
    tempoMap.textContent = song.tempo.length > 1 ? `map: ${song.tempo.length} pts` : '';
    masterFader.set(song.master?.gain ?? 1);
    undo.disabled = !store.undoLabel;
    redo.disabled = !store.redoLabel;
    undo.title = store.undoLabel ? `Undo ${store.undoLabel} (Ctrl+Z)` : 'Nothing to undo';
    redo.title = store.redoLabel ? `Redo ${store.redoLabel} (Ctrl+Shift+Z)` : 'Nothing to redo';
    loop.classList.toggle('on', view.looping);
    follow.classList.toggle('on', view.follow);
    play.classList.toggle('on', engine.playing);
    record.classList.toggle('on', recorder.recording);
    click.classList.toggle('on', recorder.prefs.click);
  }

  // Peak meter with a slow fall, like a hardware meter
  const shown = [0, 0];
  let tempoCache: { song: unknown; map: TempoMap } | null = null;
  function frame() {
    record.classList.toggle('counting', recorder.recording && engine.countingIn);
    const tick = engine.position;
    if (!tempoCache || tempoCache.song !== store.song) tempoCache = { song: store.song, map: new TempoMap(store.song.ppq, store.song.tempo) };
    position.textContent = formatPosition(tick, store.song.ppq, store.song.meter);
    time.textContent = formatTime(tempoCache.map.tickToSeconds(tick));
    if (engine.ctx) {
      const { peak } = engine.levels();
      peak.forEach((p, i) => {
        shown[i] = Math.max(p, shown[i] * 0.92);
        const db = 20 * Math.log10(Math.max(shown[i], 1e-5));
        const fraction = Math.max(0, Math.min(1, (db + 48) / 48));
        meterBars[i].style.width = `${fraction * 100}%`;
        meterBars[i].classList.toggle('hot', shown[i] > 0.89);
      });
    }
  }

  store.subscribe(render);
  engine.onChange(render);
  recorder.onChange(render);
  render();
  return { element, frame };
}

export function toggleLoop(store: Store) {
  const { looping, loop, cursor } = store.view;
  if (!looping && !loop) {
    // No range yet: loop four bars from the cursor's bar
    const { ppq, meter } = store.song;
    const [, beats, unit] = meter[0] ?? [0, 4, 4];
    const bar = (beats * ppq * 4) / unit;
    const start = Math.floor(cursor / bar) * bar;
    store.setView({ looping: true, loop: [start, start + bar * 4] });
  } else store.setView({ looping: !looping });
}
