import { ccName, type MidiLearn } from '../audio/midi-learn';
import type { LiveInput } from '../audio/live-input';
import { setLane } from '../state/fx-edits';
import { addMacro, addTarget, driverOf, freeMacroId, freeMacroName, macroIdOf, macroName, macroPath, removeTarget } from '../state/macro-edits';
import type { Store } from '../state/store';
import { paramInfo, type ParamInfo } from '../view/params';
import { toast } from './dialogs';
import { contextMenu, type MenuEntry } from './menu';

// Every knob and fader for a value that can move while the song plays
// carries its param path (data-param). Right-clicking one offers its
// automation lane, MIDI learn and macros, and the controls show which
// values a lane overrides, which a controller knob drives and which a
// macro sets. A value a macro sets can't be changed by hand (or automated,
// or MIDI-learned): the macro's range decides it.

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

/** Whether a knob's scale moves in equal ratios (Hz, rates): a macro range on it is 'exp' */
function ratioScale(info: ParamInfo): boolean {
  const [a, b, middle] = [0, 1, 0.5].map(p => info.scale.toValue(p));
  return a > 0 && b > 0 && Math.abs(middle - Math.sqrt(a * b)) < 1e-6 * Math.max(a, b);
}

/** Open the routing view with a macro selected, where its targets and ranges are */
export function showMacro(store: Store, id: string) {
  store.setView({ dock: 'routing', node: macroPath(id) });
}

/** Let a macro set a value: a new macro, or one there is. The range starts at the value, so nothing changes yet */
export function addToMacro(store: Store, path: string, id: string | null) {
  const info = paramInfo(store.song, path);
  if (!info) return;
  const read = info.read(store.song);
  const value = Number.isFinite(read) ? read : info.default;
  const curve = ratioScale(info) && value > 0 ? 'exp' : 'lin';
  store.edit(`Add ${info.label} to a macro`, s => {
    let next = s;
    let macro = id;
    if (!macro) {
      macro = freeMacroId(s);
      next = addMacro(next, macro, freeMacroName(s));
    }
    return addTarget(next, macro, path, value, value, curve);
  });
}

export function paramMenuEntries(store: Store, learn: MidiLearn, live: LiveInput, path: string): MenuEntry[] {
  const info = paramInfo(store.song, path);
  if (!info) return [];
  const lane = store.song.automation?.[path];
  const cc = learn.mappingFor(path);
  const entries: MenuEntry[] = [{ heading: `${info.group} · ${info.label}` }];

  // Set by a macro: that's all it can be until it's taken off
  const driver = driverOf(store.song, path);
  if (driver) {
    const [, min, max] = driver.target;
    const name = macroName(driver.macro);
    entries.push(
      { label: `Show macro “${name}”`, run: () => showMacro(store, driver.macro.id) },
      { label: `Remove from “${name}”`, run: () => store.edit(`Remove ${info.label} from ${name}`, s => removeTarget(s, path)) },
      { note: `Set by macro “${name}”: ${info.format(min)} to ${info.format(max)}` },
    );
    return entries;
  }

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
  if (info.note) entries.push({ note: 'Each note takes this value as it starts' });

  // Macros: any value but a macro's own, and not while a lane sets it
  if (macroIdOf(path) === null) {
    entries.push({ heading: 'Add to macro' });
    if (lane?.length) entries.push({ note: 'Remove its automation first: a value has one driver' });
    else {
      for (const macro of store.song.macros ?? []) entries.push({ label: macroName(macro), run: () => addToMacro(store, path, macro.id) });
      entries.push({ label: 'New macro', title: 'A new macro that sets this value (then set its range in Routing)', run: () => addToMacro(store, path, null) });
    }
  } else {
    const id = macroIdOf(path)!;
    entries.push({ label: 'Show targets', run: () => showMacro(store, id) });
  }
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

  // A value a macro sets doesn't take drags, wheels, double-clicks or keys
  const block = (e: Event) => {
    const target = (e.target as HTMLElement | null)?.closest?.<HTMLElement>('[data-param].driven');
    if (!target) return;
    if (e instanceof PointerEvent && e.button !== 0) return;
    if (e instanceof KeyboardEvent && !['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) return;
    e.stopPropagation();
    if (e.type !== 'wheel') e.preventDefault();
    if (e.type === 'pointerdown') toast(`Set by macro “${target.dataset.macro}”: right-click to change that`);
  };
  for (const type of ['pointerdown', 'wheel', 'dblclick', 'keydown']) document.addEventListener(type, block, { capture: true });

  let frame = 0;
  const decorate = () => {
    frame = 0;
    const automation = store.song.automation ?? {};
    for (const element of document.querySelectorAll<HTMLElement>('[data-param]')) {
      const path = element.dataset.param!;
      const cc = learn.mappingFor(path);
      const driver = driverOf(store.song, path);
      element.classList.toggle('driven', !!driver);
      if (driver) element.dataset.macro = macroName(driver.macro);
      else delete element.dataset.macro;
      element.classList.toggle('automated', !driver && !!automation[path]?.length);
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
