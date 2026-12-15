import { validateSong } from '@basementuniverse/song-runtime';
import { Engine } from './audio/engine';
import { LiveInput } from './audio/live-input';
import { ccName, MidiLearn } from './audio/midi-learn';
import { Recorder } from './audio/recorder';
import { newSong, updateTrack } from './state/edits';
import { DEMO_SONGS, openDemo, openFile, openSong, restoreSession, saveSession, saveSong } from './state/files';
import { Store } from './state/store';
import { createArrange } from './ui/arrange';
import { showDialog, showError, toast } from './ui/dialogs';
import { createDock } from './ui/dock';
import { duplicateRange, duplicateSelectedTrack } from './ui/edit-menu';
import { importMidi } from './ui/import-dialog';
import { el, typing } from './ui/dom';
import { installParamMenus } from './ui/param-menu';
import { loadPatchFromFile } from './ui/patch-library';
import { showMidiMappings } from './ui/midi-mappings';
import { showShortcuts } from './ui/shortcuts';
import { confirmDiscard, createTransport, toggleLoop } from './ui/transport';
import { paramInfo } from './view/params';
import './styles.css';

const store = new Store(newSong());
const engine = new Engine(store);
const live = new LiveInput(store, engine);
const learn = new MidiLearn(store);
live.onControl = (channel, cc, value) => learn.control(channel, cc, value);
const recorder = new Recorder(store, engine, live, learn);

const transport = createTransport(store, engine, recorder);
const arrange = createArrange(store, engine);
const dock = createDock(store, engine, live, learn);
arrange.onPianoFocus(tick => dock.piano.focus(tick));

// ---- status bar ------------------------------------------------------------------
const fileLabel = el('span', { class: 'status-file' });
const warnings = el('button', { class: 'status-warnings', on: { click: () => showWarnings() } });
const audio = el('span', { class: 'status-audio' });
const midiStatus = el('button', { class: 'status-midi', title: 'MIDI mappings', on: { click: () => showMidiMappings(store, learn, live) } });
const recordStatus = el('span', { class: 'status-record' });
const status = el('footer', { class: 'status' }, fileLabel, warnings, el('div', { class: 'spacer' }), recordStatus, midiStatus, audio);

installParamMenus(store, learn, live, e => showError('Couldn’t do that', e));
/** MIDI learn's state, and the last knob moved on a controller */
function renderMidiStatus() {
  const name = (path: string) => {
    const info = paramInfo(store.song, path);
    return info ? `${info.group} · ${info.label}` : path;
  };
  midiStatus.classList.toggle('learning', !!learn.learning);
  if (learn.learning) midiStatus.textContent = `MIDI learn: move a knob on your controller for ${name(learn.learning)} (Esc cancels)`;
  else if (learn.last) midiStatus.textContent = `${ccName(learn.last.key)} = ${learn.last.value}${learn.last.path ? ` → ${name(learn.last.path)}` : ' (not mapped: right-click a knob, MIDI learn)'}`;
  else midiStatus.textContent = '';
}
learn.onChange(renderMidiStatus);

/** The take being recorded */
function renderRecordStatus() {
  recordStatus.hidden = !recorder.recording;
  const counting = engine.countingIn;
  recordStatus.classList.toggle('counting', counting);
  recordStatus.textContent = counting
    ? 'Count-in…'
    : `Recording · ${recorder.notes} note${recorder.notes === 1 ? '' : 's'} · R to stop recording`;
}
recorder.onChange(renderRecordStatus);
engine.onChange(renderRecordStatus);
renderRecordStatus();

let problems: { path: string; message: string }[] = [];
function showWarnings() {
  const list = el('ul', { class: 'problems' });
  for (const p of problems) list.append(el('li', {}, el('code', { text: p.path || '(song)' }), ` ${p.message}`));
  showDialog('Song warnings', list);
}

function renderStatus() {
  fileLabel.textContent = `${store.file?.name ?? 'Not saved yet'}${store.dirty ? ' •' : ''}`;
  fileLabel.title = store.dirty ? 'Unsaved changes (they are kept if you reload)' : '';
  const { errors, warnings: w } = validateSong(store.song);
  problems = [...errors, ...w];
  warnings.hidden = problems.length === 0;
  warnings.textContent = errors.length ? `${errors.length} error${errors.length > 1 ? 's' : ''}` : `${w.length} warning${w.length > 1 ? 's' : ''}`;
  warnings.classList.toggle('error', errors.length > 0);
  renderAudio();
}

function renderAudio() {
  if (engine.error) {
    audio.textContent = 'The song can’t play: see warnings';
    audio.className = 'status-audio error';
  } else if (engine.ctx) {
    audio.textContent = `${engine.ctx.sampleRate / 1000} kHz · ${engine.latency} ms output latency`;
    audio.className = 'status-audio';
  } else {
    audio.textContent = 'Audio starts when you press Play';
    audio.className = 'status-audio';
  }
}

document.body.append(el('div', { class: 'app' }, transport.element, arrange.element, dock.element, status));

// ---- keeping the session ---------------------------------------------------------
let saveTimer = 0;
store.subscribe(changes => {
  if (changes.has('song') || changes.has('file')) renderStatus();
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => saveSession(store), 600);
});
engine.onChange(renderAudio);

// ---- shortcuts ---------------------------------------------------------------------
async function run(task: () => unknown, failure = 'Couldn’t do that') {
  try {
    await task();
  } catch (e) {
    showError(failure, e);
  }
}

function selectBy(offset: number) {
  const { tracks } = store.song;
  const i = tracks.findIndex(t => t.id === store.view.selected);
  const next = tracks[Math.max(0, Math.min(tracks.length - 1, i + offset))];
  if (next) store.setView({ selected: next.id });
}

window.addEventListener('keydown', e => {
  if (e.key === 'Escape' && learn.learning) {
    learn.learn(null);
    e.preventDefault();
    return;
  }
  if (typing(e) || dock.routing.owns(e)) return;
  // The computer keyboard as a piano: its keys come before the letter shortcuts
  if (e.code === 'Backquote' && !e.ctrlKey && !e.metaKey && !e.altKey) {
    if (!e.repeat) live.setKeyboard(!live.keyboard);
    e.preventDefault();
    return;
  }
  if (live.keyDown(e)) {
    e.preventDefault();
    return;
  }
  // Note edits when the piano roll is showing (they pass on keys they don't use)
  if (dock.piano.keyDown(e) || dock.automation.keyDown(e)) {
    e.preventDefault();
    return;
  }
  if (e.repeat) return;
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod) {
    if (key === 'z' && !e.shiftKey) store.undo();
    else if ((key === 'z' && e.shiftKey) || key === 'y') store.redo();
    else if (key === 's') void run(async () => (await saveSong(store, { as: e.shiftKey })) && toast('Saved'), 'Couldn’t save');
    else if (key === 'o') void run(() => confirmDiscard(store) && openSong(store), 'Couldn’t open that song');
    else if (key === 'd' && !e.shiftKey) duplicateRange(store);
    else if (key === 'd') duplicateSelectedTrack(store);
    else return;
    e.preventDefault();
    return;
  }
  if (e.altKey) return;
  const selected = store.view.selected;
  switch (e.key === ' ' ? 'space' : key) {
    case 'space':
      engine.toggle();
      break;
    case 'enter':
    case 'home':
      engine.seek(store.view.looping && store.view.loop ? store.view.loop[0] : 0);
      break;
    case 'l':
      toggleLoop(store);
      break;
    case 'r':
      try {
        recorder.toggle();
      } catch (err) {
        showError('Can’t record', err);
      }
      break;
    case 'f':
      store.setView({ follow: !store.view.follow });
      break;
    case 'g':
      store.setView({ ghosts: !store.view.ghosts });
      break;
    case 'm':
      if (selected) {
        const track = store.song.tracks.find(t => t.id === selected)!;
        store.edit(track.mute ? 'Unmute' : 'Mute', s => updateTrack(s, selected, { mute: !track.mute }));
      }
      break;
    case 's':
      if (selected) {
        const { solo } = store.view;
        store.setView({ solo: solo.includes(selected) ? solo.filter(s => s !== selected) : [...solo, selected] });
      }
      break;
    case 'arrowup':
      selectBy(-1);
      break;
    case 'arrowdown':
      selectBy(1);
      break;
    case '?':
      showShortcuts();
      break;
    default:
      return;
  }
  e.preventDefault();
});

window.addEventListener('keyup', e => live.keyUp(e));

// Buttons don't keep focus, so Space always means play/stop
document.addEventListener('mousedown', e => {
  if ((e.target as Element).closest('button')) e.preventDefault();
});

// Drop a song file anywhere to open it (a .patch.json goes to the selected track)
window.addEventListener('dragover', e => e.preventDefault());
window.addEventListener('drop', e => {
  e.preventDefault();
  const file = e.dataTransfer?.files[0];
  if (!file) return;
  if (/\.(mid|midi|kar|rmi)$/i.test(file.name)) void importMidi(store, file, () => confirmDiscard(store));
  else if (/\.patch\.json$/i.test(file.name)) void run(() => loadPatchFromFile(store, file), 'Couldn’t load that patch');
  else if (confirmDiscard(store)) void run(() => openFile(store, file), 'Couldn’t open that song');
});

// ---- every frame: playhead, displays, meters ----------------------------------------
let wasCounting = false;
function frame() {
  if (engine.countingIn !== wasCounting) {
    wasCounting = !wasCounting;
    renderRecordStatus();
  }
  transport.frame();
  arrange.frame();
  dock.piano.frame();
  dock.automation.frame();
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// ---- start: the last session, or a demo song --------------------------------------------
async function start() {
  if (await restoreSession(store)) return;
  const demo = DEMO_SONGS['brandenburg-6-allegro'] ? 'brandenburg-6-allegro' : Object.keys(DEMO_SONGS)[0];
  if (demo) await run(() => openDemo(store, demo));
  else store.load(newSong(), null);
}
renderStatus();
void start();

// For poking at from the console while developing
Object.assign(window, { daw: { store, engine, live, learn, recorder } });

// MIDI devices: reconnect without asking if Chrome already allowed it
void live.connectMidi(false);
