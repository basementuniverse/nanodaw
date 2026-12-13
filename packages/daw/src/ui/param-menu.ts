import { ccName, type MidiLearn } from '../audio/midi-learn';
import type { LiveInput } from '../audio/live-input';
import { setLane } from '../state/fx-edits';
import type { Store } from '../state/store';
import { paramInfo } from '../view/params';
import { contextMenu, type MenuEntry } from './menu';

// Every knob and fader for a value that can move while the song plays
// carries its param path (data-param). Right-clicking one offers its
// automation lane and MIDI learn, and the controls show which values a lane
// overrides and which a controller knob drives.

/** Mark a control as driving a param */
export function bindParam(element: HTMLElement, path: string) {
  element.dataset.param = path;
}

/** Open (and if need be start) a param's automation lane */
export function showLane(store: Store, path: string) {
  const info = paramInfo(store.song, path);
  if (!info) return;
  if (!store.song.automation?.[path]?.length) {
    const value = info.read(store.song);
    // One point holds today's value, so adding a lane changes nothing until it's edited
    store.edit(`Automate ${info.label}`, s => setLane(s, path, [[0, Number.isFinite(value) ? value : info.default]]));
  }
  store.setView({ dock: 'automation', lane: path });
}

export function paramMenuEntries(store: Store, learn: MidiLearn, live: LiveInput, path: string): MenuEntry[] {
  const info = paramInfo(store.song, path);
  if (!info) return [];
  const lane = store.song.automation?.[path];
  const cc = learn.mappingFor(path);
  const entries: MenuEntry[] = [{ heading: `${info.group} · ${info.label}` }];
  entries.push({ label: lane?.length ? 'Show automation lane' : 'Automate', run: () => showLane(store, path) });
  if (lane?.length) {
    entries.push({ label: 'Remove automation', run: () => store.edit(`Remove ${info.label} automation`, s => setLane(s, path, [])) });
  }
  if (learn.learning === path) entries.push({ label: 'Cancel MIDI learn', run: () => learn.learn(null) });
  else {
    entries.push({
      label: cc ? 'MIDI learn again' : 'MIDI learn',
      title: 'Then move a knob or fader on your controller',
      run: () => {
        learn.learn(path);
        // Learning needs MIDI; this click is the gesture Chrome asks for
        if (live.midi !== 'on') void live.connectMidi(true);
      },
    });
  }
  if (cc) entries.push({ label: `Forget ${ccName(cc)}`, run: () => learn.forget(path) });
  if (lane?.length) entries.push({ note: 'Automated: the lane sets this value while the song plays' });
  return entries;
}

/** Right-click menus and markings for every param control in the page */
export function installParamMenus(store: Store, learn: MidiLearn, live: LiveInput, onError: (e: unknown) => void) {
  document.addEventListener('contextmenu', e => {
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('[data-param]');
    if (!target?.dataset.param) return;
    const entries = paramMenuEntries(store, learn, live, target.dataset.param);
    if (!entries.length) return;
    e.preventDefault();
    contextMenu(e.clientX, e.clientY, entries, onError);
  });

  let frame = 0;
  const decorate = () => {
    frame = 0;
    const automation = store.song.automation ?? {};
    for (const element of document.querySelectorAll<HTMLElement>('[data-param]')) {
      const path = element.dataset.param!;
      const cc = learn.mappingFor(path);
      element.classList.toggle('automated', !!automation[path]?.length);
      element.classList.toggle('mapped', !!cc);
      element.classList.toggle('learning', learn.learning === path);
      if (cc) element.dataset.cc = ccName(cc);
      else delete element.dataset.cc;
    }
  };
  const later = () => {
    if (!frame) frame = requestAnimationFrame(decorate);
  };
  store.subscribe(later);
  learn.onChange(later);
  // Panels build their controls at their own pace
  new MutationObserver(later).observe(document.body, { childList: true, subtree: true });
  later();
}
