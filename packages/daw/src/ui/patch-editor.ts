import type { Lfo, LfoTarget, LfoWave, NoteValue, Osc, OscName, Song, SubtractivePatch, Wave } from '@basementuniverse/song-runtime';
import {
  addPatch,
  BASIC_PATCH,
  deletePatch,
  freePatchName,
  getIn,
  patchUsers,
  renamePatch,
  setPatchValue,
  updateTrack,
  type Path,
} from '../state/edits';
import type { Store } from '../state/store';
import { bipolarScale, curveScale, Knob, linear, logScale, type Scale } from './controls';
import { el } from './dom';

// The selected track's patch, as panels of knobs, like the front of a
// hardware synth. Every change is an undoable edit that the player applies
// live. The panels are rebuilt when the patch's shape changes (an
// oscillator or LFO switched on, a target added); otherwise the controls
// just follow the song, so undo and other views move them.

const OSCS: OscName[] = ['osc1', 'osc2', 'osc3'];
const WAVES: [Wave, string][] = [
  ['saw', 'Saw'],
  ['square', 'Sqr'],
  ['pulse', 'Pls'],
  ['triangle', 'Tri'],
  ['sine', 'Sin'],
  ['noise', 'Nse'],
];
const LFO_WAVES: [LfoWave, string][] = [
  ['sine', 'Sin'],
  ['triangle', 'Tri'],
  ['saw', 'Saw'],
  ['square', 'Sqr'],
  ['random', 'Rnd'],
];
const SYNC_RATES: NoteValue[] = ['4/1', '2/1', '1/1', '1/2', '1/2.', '1/4', '1/4.', '1/4t', '1/8', '1/8.', '1/8t', '1/16', '1/16t', '1/32'];

const NEW_OSC: Osc = { wave: 'saw', level: 0.5, detune: 7 };
const NEW_LFO: Lfo = { wave: 'sine', rate: 5, mode: 'note', delay: 0.2, fade: 0.4, to: [['pitch', 10]] };
const NEW_ENV = { amount: 2, attack: 0.005, decay: 0.4, sustain: 0.2, release: 0.3 };

// ---- formatting ------------------------------------------------------------------------

const seconds = (v: number) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`);
const hertz = (v: number) => (v < 1000 ? `${v < 10 ? v.toFixed(2) : v < 100 ? v.toFixed(1) : Math.round(v)} Hz` : `${(v / 1000).toFixed(2)} kHz`);
const percent = (v: number) => `${Math.round(v * 100)}%`;
const signed = (v: number, digits: number, unit: string) => `${v > 0 ? '+' : ''}${v.toFixed(digits).replace('-', '−')}${unit}`;
const cents = (v: number) => signed(Math.round(v), 0, ' ct');
const octaves = (v: number) => signed(v, 2, ' oct');
const level = (v: number) => (v <= 0.001 ? '−∞' : `${(20 * Math.log10(v)).toFixed(1).replace('-', '−')} dB`);

/** Three significant figures: knobs don't need more, and files stay readable */
const tidy = (v: number) => (v === 0 ? 0 : Number(v.toPrecision(3)));

interface KnobDef {
  scale: Scale;
  default: number;
  format: (v: number) => string;
  step?: number;
  bipolar?: boolean;
  /** Keep the value in the file even when it's the default */
  required?: boolean;
  title?: string;
  /** Write something other than the plain value (unison, voices) */
  write?: (v: number) => [Path, unknown];
  /** Read the shown value from somewhere other than the path */
  read?: (patch: SubtractivePatch) => number | undefined;
}

const TIME: KnobDef = { scale: curveScale(0, 10, 3), default: 0.01, format: seconds, required: true };
const SUSTAIN: KnobDef = { scale: linear(0, 1), default: 0.7, format: percent, required: true };

/** LFO amounts: range and units per target */
function targetDef(target: LfoTarget): KnobDef {
  switch (target) {
    case 'pitch':
      return { scale: bipolarScale(1200, 3), default: 0, format: cents, bipolar: true, required: true };
    case 'cutoff':
      return { scale: bipolarScale(4, 2), default: 0, format: octaves, bipolar: true, required: true };
    case 'resonance':
      return { scale: bipolarScale(12, 2), default: 0, format: v => signed(v, 1, ' Q'), bipolar: true, required: true };
    case 'amp':
    case 'pan':
      return { scale: linear(0, 1), default: 0, format: percent, required: true };
    default:
      return { scale: linear(0, target.endsWith('width') ? 0.5 : 1), default: 0, format: percent, required: true };
  }
}

const TARGET_NAMES: Record<LfoTarget, string> = {
  pitch: 'Pitch',
  cutoff: 'Cutoff',
  resonance: 'Resonance',
  amp: 'Tremolo',
  pan: 'Pan',
  'osc1.width': 'Osc 1 width',
  'osc2.width': 'Osc 2 width',
  'osc3.width': 'Osc 3 width',
  'osc1.level': 'Osc 1 level',
  'osc2.level': 'Osc 2 level',
  'osc3.level': 'Osc 3 level',
};

/** The targets an LFO can drive in this patch */
function targetsFor(patch: SubtractivePatch, lfo: Lfo): LfoTarget[] {
  const targets: LfoTarget[] = ['pitch', 'cutoff', 'resonance', 'amp'];
  if ((lfo.mode ?? 'free') === 'free') targets.push('pan');
  for (const name of OSCS) {
    const osc = patch[name];
    if (!osc) continue;
    targets.push(`${name}.level`);
    if (osc.wave === 'pulse') targets.push(`${name}.width`);
  }
  return targets;
}

/** What decides which controls exist; when it changes, the panels are rebuilt */
function shapeOf(name: string, patch: SubtractivePatch): string {
  return JSON.stringify([
    name,
    OSCS.map(n => patch[n] && [patch[n].wave, (patch[n].unison?.voices ?? 1) > 1]),
    patch.filter.type,
    patch.filter.slope,
    !!patch.filter.env,
    (['lfo1', 'lfo2'] as const).map(n => {
      const lfo = patch[n];
      return lfo && [lfo.wave, lfo.mode ?? 'free', typeof lfo.rate, lfo.to.map(([t]) => t)];
    }),
    (patch.voices ?? 8) === 1,
  ]);
}

export function createPatchEditor(store: Store) {
  const element = el('div', { class: 'patch-editor' });
  const head = el('div', { class: 'patch-head' });
  const body = el('div', { class: 'patch-body' });
  element.append(head, body);

  /** Controls that follow the song, by path */
  let bindings: ((patch: SubtractivePatch) => void)[] = [];
  let shape = '';
  let current = '';

  const trackOf = () => store.song.tracks.find(t => t.id === store.view.selected) ?? null;

  // ---- editing ---------------------------------------------------------------------------

  function write(label: string, path: Path, value: unknown, merge = true) {
    const name = current;
    store.edit(`${label}`, s => setPatchValue(s, name, path, value), merge ? { merge: `patch:${name}:${path.join('.')}` } : {});
  }

  function knob(label: string, path: Path, def: KnobDef): HTMLElement {
    const patch = store.song.patches[current];
    const read = (p: SubtractivePatch) => (def.read ? def.read(p) : (getIn(p, path) as number | undefined)) ?? def.default;
    const readout = el('div', { class: 'knob-value' });
    const control = new Knob({
      value: read(patch),
      default: def.default,
      scale: def.scale,
      format: def.format,
      step: def.step,
      bipolar: def.bipolar,
      label,
      onInput: v => {
        v = def.step ? v : tidy(v);
        readout.textContent = def.format(v);
        if (def.write) {
          const [p, value] = def.write(v);
          write(label, p, value);
        } else write(label, path, !def.required && v === def.default ? undefined : v);
      },
      onCommit: () => store.seal(),
    });
    readout.textContent = def.format(read(patch));
    bindings.push(p => {
      const v = read(p);
      control.set(v);
      if (!control.element.classList.contains('active')) readout.textContent = def.format(v);
    });
    const cell = el('div', { class: 'knob-cell' }, el('div', { class: 'knob-label', text: label }), control.element, readout);
    if (def.title) cell.title = def.title;
    return cell;
  }

  /** A row of buttons, one lit: waves, filter types */
  function choice<T extends string | number>(label: string, path: Path, options: [T, string][], fallback: T, onPick?: (v: T) => void): HTMLElement {
    const buttons = options.map(([value, text]) =>
      el('button', {
        class: 'seg',
        text,
        on: {
          click: () => (onPick ? onPick(value) : write(label, path, value === fallback && path.at(-1) !== 'wave' && path.at(-1) !== 'type' ? undefined : value, false)),
        },
      }),
    );
    bindings.push(p => {
      const v = (getIn(p, path) as T | undefined) ?? fallback;
      buttons.forEach((b, i) => b.classList.toggle('on', options[i][0] === v));
    });
    return el('div', { class: 'segs', attrs: { 'aria-label': label } }, ...buttons);
  }

  /** A panel's on/off switch, for parts a patch may leave out */
  function toggle(label: string, on: boolean, flip: () => void): HTMLElement {
    return el('button', { class: `power${on ? ' on' : ''}`, title: `${on ? 'Turn off' : 'Turn on'} ${label}`, on: { click: flip } });
  }

  function panel(title: string, options: { power?: HTMLElement; off?: boolean; className?: string }, ...rows: (HTMLElement | null)[]): HTMLElement {
    return el(
      'section',
      { class: `patch-panel${options.off ? ' off' : ''} ${options.className ?? ''}` },
      el('header', {}, options.power ?? null, el('h3', { text: title })),
      ...(options.off ? [] : rows.filter((r): r is HTMLElement => r !== null)),
    );
  }

  const row = (...cells: (HTMLElement | null)[]) => el('div', { class: 'knob-row' }, ...cells.filter((c): c is HTMLElement => c !== null));

  // ---- panels ------------------------------------------------------------------------------

  function oscPanel(patch: SubtractivePatch, name: OscName, index: number): HTMLElement {
    const osc = patch[name];
    const title = `Osc ${index + 1}`;
    const power = name === 'osc1' ? undefined : toggle(title, !!osc, () => write(osc ? `${title} off` : `${title} on`, [name], osc ? undefined : NEW_OSC, false));
    if (!osc) return panel(title, { power, off: true, className: 'osc' });
    const unison = (osc.unison?.voices ?? 1) > 1;
    return panel(
      title,
      { power, className: 'osc' },
      choice(`${title} wave`, [name, 'wave'], WAVES, 'saw'),
      row(
        knob('Level', [name, 'level'], { scale: curveScale(0, 1, 2), default: 0.5, format: level, required: true }),
        osc.wave === 'noise' ? null : knob('Octave', [name, 'octave'], { scale: linear(-3, 3), default: 0, step: 1, format: v => signed(v, 0, ''), bipolar: true }),
        osc.wave === 'noise' ? null : knob('Semi', [name, 'semi'], { scale: linear(-12, 12), default: 0, step: 1, format: v => signed(v, 0, ''), bipolar: true }),
        osc.wave === 'noise' ? null : knob('Fine', [name, 'detune'], { scale: bipolarScale(100, 2), default: 0, format: cents, bipolar: true }),
        osc.wave === 'pulse' ? knob('Width', [name, 'width'], { scale: linear(0.02, 0.98), default: 0.5, format: percent }) : null,
      ),
      osc.wave === 'noise'
        ? null
        : row(
            knob('Unison', [name, 'unison', 'voices'], {
              scale: linear(1, 7),
              default: 1,
              step: 1,
              format: v => (v <= 1 ? 'Off' : `${v} voices`),
              title: 'Stacked, detuned copies of this oscillator',
              write: v => [[name, 'unison'], v <= 1 ? undefined : { detune: 20, spread: 0.5, ...osc.unison, voices: v }],
            }),
            unison ? knob('Spread', [name, 'unison', 'detune'], { scale: curveScale(0, 100, 2), default: 20, format: v => `${Math.round(v)} ct`, required: true }) : null,
            unison ? knob('Stereo', [name, 'unison', 'spread'], { scale: linear(0, 1), default: 0.5, format: percent, required: true }) : null,
          ),
    );
  }

  function filterPanel(patch: SubtractivePatch): HTMLElement {
    const env = patch.filter.env;
    return panel(
      'Filter',
      { className: 'filter' },
      el(
        'div',
        { class: 'seg-row' },
        choice('Filter type', ['filter', 'type'], [['lowpass', 'LP'], ['highpass', 'HP'], ['bandpass', 'BP']], 'lowpass'),
        choice('Slope', ['filter', 'slope'], [[12, '12'], [24, '24']], 12),
      ),
      row(
        knob('Cutoff', ['filter', 'cutoff'], { scale: logScale(20, 20000), default: 1200, format: hertz, required: true, title: 'At middle C, before the envelope' }),
        knob('Reso', ['filter', 'resonance'], { scale: logScale(0.3, 24), default: 0.7071, format: v => `Q ${v.toFixed(2)}` }),
        knob('Key', ['filter', 'keyTrack'], { scale: linear(0, 1), default: 0, format: percent, title: 'Key tracking: 100% follows the pitch' }),
        knob('Vel', ['filter', 'velocity'], { scale: curveScale(0, 4, 2), default: 0, format: v => `${v.toFixed(2)} oct`, title: 'Octaves added at full velocity' }),
      ),
      el(
        'div',
        { class: 'sub-head' },
        toggle('the filter envelope', !!env, () => write(env ? 'Filter envelope off' : 'Filter envelope on', ['filter', 'env'], env ? undefined : NEW_ENV, false)),
        el('h4', { text: 'Envelope' }),
      ),
      env
        ? row(
            knob('Amount', ['filter', 'env', 'amount'], { scale: bipolarScale(8, 2), default: 0, format: octaves, bipolar: true, required: true }),
            knob('A', ['filter', 'env', 'attack'], TIME),
            knob('D', ['filter', 'env', 'decay'], { ...TIME, default: 0.4 }),
            knob('S', ['filter', 'env', 'sustain'], { ...SUSTAIN, default: 0.2 }),
            knob('R', ['filter', 'env', 'release'], { ...TIME, default: 0.3 }),
          )
        : null,
    );
  }

  /** The amp envelope and level, and the voice settings: polyphony, glide, drift */
  function ampPanel(patch: SubtractivePatch): HTMLElement {
    const mono = (patch.voices ?? 8) === 1;
    return panel(
      'Amp',
      { className: 'amp' },
      row(
        knob('A', ['amp', 'attack'], TIME),
        knob('D', ['amp', 'decay'], { ...TIME, default: 0.3 }),
        knob('S', ['amp', 'sustain'], SUSTAIN),
        knob('R', ['amp', 'release'], { ...TIME, default: 0.3 }),
      ),
      row(
        knob('Level', ['amp', 'level'], { scale: curveScale(0, 1, 2), default: 0.4, format: level, required: true }),
        knob('Vel', ['amp', 'velocity'], { scale: linear(0, 1), default: 0.5, format: percent, title: 'How much velocity changes the level' }),
        knob('Voices', ['voices'], { scale: linear(1, 16), default: 8, step: 1, format: v => (v === 1 ? 'Mono' : String(v)), title: 'Polyphony; 1 is mono, with legato' }),
        mono ? knob('Glide', ['glide'], { scale: curveScale(0, 1, 2), default: 0, format: seconds, title: 'Portamento between overlapping notes' }) : null,
        knob('Drift', ['drift'], { scale: curveScale(0, 30, 2), default: 0, format: v => `${v.toFixed(1)} ct`, title: 'Slow analog pitch wander' }),
      ),
    );
  }

  function lfoPanel(patch: SubtractivePatch, name: 'lfo1' | 'lfo2', index: number): HTMLElement {
    const lfo = patch[name];
    const title = `LFO ${index + 1}`;
    const power = toggle(title, !!lfo, () => write(lfo ? `${title} off` : `${title} on`, [name], lfo ? undefined : NEW_LFO, false));
    if (!lfo) return panel(title, { power, off: true, className: 'lfo' });
    const note = lfo.mode === 'note';
    const synced = typeof lfo.rate === 'string';
    const targets = targetsFor(patch, lfo);

    const rate = synced
      ? (() => {
          const select = el('select', { class: 'rate-select', title: 'One cycle per note value' }) as HTMLSelectElement;
          for (const v of SYNC_RATES) select.append(el('option', { text: v, attrs: { value: v } }));
          select.addEventListener('change', () => {
            write(`${title} rate`, [name, 'rate'], select.value, false);
            select.blur();
          });
          bindings.push(p => (select.value = String(p[name]?.rate)));
          return el('div', { class: 'knob-cell' }, el('div', { class: 'knob-label', text: 'Rate' }), select);
        })()
      : knob('Rate', [name, 'rate'], { scale: logScale(0.02, 40), default: 5, format: hertz, required: true });
    const sync = el('button', {
      class: `seg${synced ? ' on' : ''}`,
      text: 'Sync',
      title: 'Lock the rate to the tempo',
      on: { click: () => write(`${title} sync`, [name, 'rate'], synced ? 2 : '1/4', false) },
    });

    const targetRows = lfo.to.map(([target], i) => {
      const select = el('select', { class: 'target-select' }) as HTMLSelectElement;
      for (const t of targets) select.append(el('option', { text: TARGET_NAMES[t], attrs: { value: t } }));
      if (!targets.includes(target)) select.append(el('option', { text: `${TARGET_NAMES[target]} (unused)`, attrs: { value: target } }));
      select.value = target;
      select.addEventListener('change', () => {
        select.blur();
        const t = select.value as LfoTarget;
        write(`${title} target`, [name, 'to', i], [t, targetDef(t).default || (t === 'pitch' ? 10 : t === 'cutoff' ? 0.5 : 0.3)], false);
      });
      const remove = el('button', { class: 'remove', text: '×', title: 'Remove this target', on: { click: () => write(`${title} target removed`, [name, 'to', i], undefined, false) } });
      return el('div', { class: 'target' }, select, knob('Amount', [name, 'to', i, 1], targetDef(target)), remove);
    });
    const free = targets.filter(t => !lfo.to.some(([used]) => used === t));
    const add = free.length
      ? el('button', {
          class: 'add',
          text: '+ Target',
          on: { click: () => write(`${title} target added`, [name, 'to', lfo.to.length], [free[0], free[0] === 'pitch' ? 10 : 0.3], false) },
        })
      : null;

    return panel(
      title,
      { power, className: 'lfo' },
      el(
        'div',
        { class: 'seg-row' },
        choice(`${title} wave`, [name, 'wave'], LFO_WAVES, 'sine'),
        choice(`${title} mode`, [name, 'mode'], [['free', 'Free'], ['note', 'Note']], 'free'),
      ),
      row(
        rate,
        el('div', { class: 'knob-cell sync' }, sync),
        note ? knob('Delay', [name, 'delay'], { scale: curveScale(0, 4, 2), default: 0, format: seconds }) : null,
        note ? knob('Fade', [name, 'fade'], { scale: curveScale(0, 4, 2), default: 0, format: seconds }) : null,
      ),
      el('div', { class: 'targets' }, ...targetRows, add),
    );
  }

  // ---- the header: which patch, and managing patches ----------------------------------------

  let headKey = '';
  function renderHead(song: Song) {
    const track = trackOf();
    // Only when what it shows changes, so the name field isn't replaced under the cursor
    const key = JSON.stringify(track && [track.id, track.patch, Object.keys(song.patches), song.tracks.map(t => [t.name, t.patch])]);
    if (key === headKey) return;
    headKey = key;
    head.replaceChildren();
    if (!track) return;
    const select = el('select', { class: 'patch-select', title: 'The patch this track plays' }) as HTMLSelectElement;
    for (const name of Object.keys(song.patches)) select.append(el('option', { text: name, attrs: { value: name } }));
    select.value = track.patch;
    select.addEventListener('change', () => {
      select.blur();
      store.edit('Change patch', s => updateTrack(s, track.id, { patch: select.value }));
    });

    const name = el('input', { class: 'patch-name', attrs: { value: track.patch, spellcheck: 'false', 'aria-label': 'Patch name' } }) as HTMLInputElement;
    const rename = () => {
      const to = name.value.trim();
      if (!to || to === track.patch) name.value = track.patch;
      else if (store.song.patches[to]) {
        name.value = track.patch;
        name.setCustomValidity('There’s already a patch called that');
        name.reportValidity();
        name.setCustomValidity('');
      } else store.edit('Rename patch', s => renamePatch(s, track.patch, to));
    };
    name.addEventListener('change', rename);
    name.addEventListener('keydown', e => {
      if (e.key === 'Enter') name.blur();
      if (e.key === 'Escape') {
        name.value = track.patch;
        name.blur();
      }
    });

    const users = patchUsers(song, track.patch);
    const unused = Object.keys(song.patches).filter(p => !patchUsers(song, p).length);
    const shared = users.length > 1;
    head.append(
      el('span', { class: 'patch-label', text: 'Patch' }),
      select,
      name,
      el('button', {
        class: 'tool text',
        text: 'New',
        title: 'A new basic patch for this track',
        on: { click: () => store.edit('New patch', s => addPatch(s, freePatchName(s, 'patch'), structuredClone(BASIC_PATCH), track.id)) },
      }),
      el('button', {
        class: 'tool text',
        text: 'Duplicate',
        title: 'A copy of this patch, for this track only',
        on: { click: () => store.edit('Duplicate patch', s => addPatch(s, freePatchName(s, track.patch), structuredClone(s.patches[track.patch] as SubtractivePatch), track.id)) },
      }),
      unused.length
        ? el('button', {
            class: 'tool text',
            text: `Remove unused (${unused.length})`,
            title: `Delete patches no track plays: ${unused.join(', ')}`,
            on: { click: () => store.edit('Remove unused patches', s => unused.reduce(deletePatch, s)) },
          })
        : '',
      el('span', {
        class: `patch-users${shared ? ' shared' : ''}`,
        text: shared ? `Shared: edits change ${users.map(u => u.name).join(', ')}` : '',
      }),
    );
  }

  // ---- rendering ------------------------------------------------------------------------------

  function render() {
    const track = trackOf();
    const patch = track ? (store.song.patches[track.patch] as SubtractivePatch | undefined) : undefined;
    if (!track || !patch) {
      head.replaceChildren();
      headKey = '';
      body.replaceChildren(el('div', { class: 'empty', text: track ? `The patch “${track.patch}” is missing` : 'Select a track to edit its patch' }));
      shape = '';
      return;
    }
    renderHead(store.song);
    const next = shapeOf(track.patch, patch);
    if (next !== shape) {
      shape = next;
      current = track.patch;
      bindings = [];
      const scroll = body.scrollLeft;
      body.replaceChildren(
        el('div', { class: 'patch-group' }, ...OSCS.map((n, i) => oscPanel(patch, n, i))),
        filterPanel(patch),
        ampPanel(patch),
        lfoPanel(patch, 'lfo1', 0),
        lfoPanel(patch, 'lfo2', 1),
      );
      body.scrollLeft = scroll;
    }
    for (const bind of bindings) bind(patch);
  }

  let rendered: { patch: unknown; track: unknown; names: unknown } = { patch: null, track: null, names: null };
  store.subscribe(() => {
    if (element.hidden || !element.isConnected) return;
    // Skip work when nothing this panel shows has changed
    const track = trackOf();
    const state = { patch: track && store.song.patches[track.patch], track, names: store.song.patches };
    if (state.patch === rendered.patch && state.track === rendered.track && state.names === rendered.names) return;
    rendered = state;
    render();
  });

  return {
    element,
    /** Call when the panel is shown */
    show() {
      rendered = { patch: null, track: null, names: null };
      headKey = '';
      render();
    },
  };
}
