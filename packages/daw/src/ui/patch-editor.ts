import {
  fmAlgorithm,
  FM_ALGORITHMS,
  type Filter,
  type FmOp,
  type FmPatch,
  type Lfo,
  type LfoTarget,
  type LfoWave,
  type NoteValue,
  type OpWave,
  type Osc,
  type OscName,
  type AnyPatch,
  type Patch,
  type Song,
  type StackPatch,
  type SubtractivePatch,
  type TableOsc,
  type UnisonMode,
  type Wave,
  type WavetablePatch,
  type Zone,
} from '@basementuniverse/song-runtime';
import { STARTER_PATCHES } from '@basementuniverse/song-tools/starter-patches';
import {
  addPatch,
  BASIC_PATCHES,
  freePatchName,
  getIn,
  makeStack,
  patchUsers,
  removeUnusedPatches,
  renamePatch,
  setPatchValue,
  stacksUsing,
  unusedPatches,
  updateTrack,
  type Path,
} from '../state/edits';
import { drivenValue } from '../state/macro-edits';
import type { Store } from '../state/store';
import { bipolarScale, curveScale, Knob, linear, logScale, type Scale } from './controls';
import { showError } from './dialogs';
import { el } from './dom';
import { algorithmDiagram } from './fm-diagram';
import { dropdown, type MenuEntry } from './menu';
import { cents, hertz, level, octaves, percent, seconds, signed, tidy } from '../view/format';
import {
  CARRIER_LEVEL,
  ENV_TIME,
  isCarrier,
  lfoAmountRange,
  MOD_INDEX,
  patchParamName,
  RATIO,
  SUSTAIN as SUSTAIN_RANGE,
  UNISON_BLEND,
  UNISON_DETUNE,
  UNISON_STEREO,
} from '../view/params';
import { bindParam } from './param-menu';
import { createStackRack, rackShape, type StackRack, type StackRackOptions } from './stack-editor';
import { createTableEditor } from './wavetable-editor';
import { libraryPatches, patchFile } from '../state/patch-files';
import { givePatch, pickPatchFile, savePatchToFile, savePatchToLibrary, showPatchLibrary } from './patch-library';

// The selected track's patch, as panels of knobs, like the front of a
// hardware synth. Every change is an undoable edit that the player applies
// live. The panels are rebuilt when the patch's shape changes (an
// oscillator or LFO switched on, a target added, another algorithm);
// otherwise the controls just follow the song, so undo and other views
// move them.
//
// Each patch type has its own sound source panels; the filter, amp and
// LFOs are shared:
//   subtractive: three oscillators
//   FM: the algorithm, and four operators
//   wavetable: the table (frames of harmonics, drawn) and its oscillator
//
// A stack shows its rack of zones on top (see stack-editor.ts), and the
// panels below edit the selected zone's patch. Its knobs' param paths are
// then the zone's ("lead.pad.filter.cutoff") rather than the track's.

const OSCS: OscName[] = ['osc1', 'osc2', 'osc3'];
const OPS = ['op1', 'op2', 'op3', 'op4'] as const;
const WAVES: [Wave, string][] = [
  ['saw', 'Saw'],
  ['square', 'Sqr'],
  ['pulse', 'Pls'],
  ['triangle', 'Tri'],
  ['sine', 'Sin'],
  ['noise', 'Nse'],
];
const OP_WAVES: [OpWave, string][] = [
  ['sine', 'Sin'],
  ['triangle', 'Tri'],
  ['saw', 'Saw'],
  ['square', 'Sqr'],
];
const LFO_WAVES: [LfoWave, string][] = [
  ['sine', 'Sin'],
  ['triangle', 'Tri'],
  ['saw', 'Saw'],
  ['square', 'Sqr'],
  ['random', 'Rnd'],
];
const SYNC_RATES: NoteValue[] = ['4/1', '2/1', '1/1', '1/2', '1/2.', '1/4', '1/4.', '1/4t', '1/8', '1/8.', '1/8t', '1/16', '1/16t', '1/32'];

export const TYPE_NAMES: Record<AnyPatch['type'], string> = { subtractive: 'Subtractive', fm: 'FM', wavetable: 'Wavetable', stack: 'Stack' };

const NEW_OSC: Osc = { wave: 'saw', level: 0.5, detune: 7 };
const NEW_OP: FmOp = { ratio: 2, level: 1, env: { attack: 0, decay: 0.5, sustain: 0.3, release: 0.4 } };
const NEW_LFO: Lfo = { wave: 'sine', rate: 5, mode: 'note', delay: 0.2, fade: 0.4, to: [['pitch', 10]] };
const NEW_ENV = { amount: 2, attack: 0.005, decay: 0.4, sustain: 0.2, release: 0.3 };
const NEW_FILTER: Filter = { type: 'lowpass', cutoff: 4000, keyTrack: 0.5 };
const NEW_TABLE_ENV = { amount: 0.5, attack: 0.01, decay: 0.8, sustain: 0.2, release: 0.5 };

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
  read?: (patch: Patch) => number | undefined;
  /** Pull the value to a nearby useful one (FM ratios to whole and half numbers) */
  snap?: (v: number) => number;
}

/** Unison modes: how the copies are spread (see `Unison` in the format) */
const UNISON_MODE_NAMES: [UnisonMode, string][] = [
  ['even', 'Even'],
  ['random', 'Random'],
  ['octaves', 'Octaves'],
  ['fifths', 'Fifths'],
];
const UNISON_MODE_TITLE =
  'Even: copies detuned evenly. Random: each copy detuned a little differently on every note. Octaves and Fifths: copies stacked at those intervals, each also detuned by Spread';

const TIME: KnobDef = { ...ENV_TIME, required: true };
const SUSTAIN: KnobDef = { ...SUSTAIN_RANGE, required: true };
const FINE: KnobDef = { scale: bipolarScale(100, 2), default: 0, format: cents, bipolar: true };

/** FM ratios settle on whole and half numbers (quarters below 1) when the knob passes close by */
function snapRatio(v: number): number {
  const step = v < 1 ? 0.25 : 0.5;
  const near = Math.round(v / step) * step;
  return near > 0 && Math.abs(near - v) / v < 0.03 ? near : Math.round(v * 100) / 100;
}

/** LFO amounts: range and units per target */
const targetDef = (target: LfoTarget): KnobDef => ({ ...lfoAmountRange(target), required: true });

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
  'op1.level': 'Op 1 level',
  'op2.level': 'Op 2 level',
  'op3.level': 'Op 3 level',
  'op4.level': 'Op 4 level',
  position: 'Position',
};

/** A first amount for a newly chosen LFO target */
function firstAmount(target: LfoTarget): number {
  if (target === 'pitch') return 10;
  if (target === 'cutoff') return 0.5;
  if (target.startsWith('op')) return 0.5;
  if (target === 'position') return 0.2;
  return 0.3;
}

/** The targets an LFO can drive in this patch */
function targetsFor(patch: Patch, lfo: Lfo): LfoTarget[] {
  const targets: LfoTarget[] = ['pitch'];
  if (patch.filter) targets.push('cutoff', 'resonance');
  targets.push('amp');
  if ((lfo.mode ?? 'free') === 'free') targets.push('pan');
  if (patch.type === 'subtractive') {
    for (const name of OSCS) {
      const osc = patch[name];
      if (!osc) continue;
      targets.push(`${name}.level`);
      if (osc.wave === 'pulse') targets.push(`${name}.width`);
    }
  } else if (patch.type === 'fm') {
    for (const name of OPS) if (patch[name]) targets.push(`${name}.level`);
  } else {
    if (patch.table.frames.length > 1) targets.push('position');
    targets.push('osc1.level');
  }
  return targets;
}

/** What decides which controls exist; when it changes, the panels are rebuilt */
function shapeOf(name: string, patch: Patch): string {
  const common = [
    name,
    patch.type,
    patch.filter && [patch.filter.type, patch.filter.slope, !!patch.filter.env],
    (['lfo1', 'lfo2'] as const).map(n => {
      const lfo = patch[n];
      return lfo && [lfo.wave, lfo.mode ?? 'free', typeof lfo.rate, lfo.to.map(([t]) => t)];
    }),
    (patch.voices ?? 8) === 1,
  ];
  if (patch.type === 'subtractive') return JSON.stringify([...common, OSCS.map(n => patch[n] && [patch[n].wave, (patch[n].unison?.voices ?? 1) > 1])]);
  if (patch.type === 'fm') return JSON.stringify([...common, patch.algorithm, OPS.map(n => !!patch[n])]);
  return JSON.stringify([...common, !!patch.table.env, patch.table.frames.length > 1, (patch.osc1.unison?.voices ?? 1) > 1]);
}

export function createPatchEditor(store: Store) {
  const element = el('div', { class: 'patch-editor' });
  const head = el('div', { class: 'patch-head' });
  const body = el('div', { class: 'patch-body' });
  element.append(head, body);

  /** Controls that follow the song, by path */
  let bindings: ((patch: Patch, song: Song) => void)[] = [];
  let shape = '';
  /** The synth patch the panels edit: the track's, or the selected zone's */
  let current = '';
  /** Param paths of the panels' knobs start with this: "lead." or "lead.pad." */
  let prefix = '';
  /** The zone selected in each stack, by track */
  const zones = new Map<string, string>();
  let rack: { element: StackRack; options: StackRackOptions; shape: string } | null = null;

  const trackOf = () => store.song.tracks.find(t => t.id === store.view.selected) ?? null;

  // ---- editing ---------------------------------------------------------------------------

  function write(label: string, path: Path, value: unknown, merge = true) {
    const name = current;
    store.edit(`${label}`, s => setPatchValue(s, name, path, value), merge ? { merge: `patch:${name}:${path.join('.')}` } : {});
  }

  function knob(label: string, path: Path, def: KnobDef): HTMLElement {
    const patch = store.song.patches[current] as Patch;
    const read = (p: Patch) => (def.read ? def.read(p) : (getIn(p, path) as number | undefined)) ?? def.default;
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
        v = def.snap ? def.snap(v) : def.step ? v : tidy(v);
        readout.textContent = def.format(v);
        if (def.write) {
          const [p, value] = def.write(v);
          write(label, p, value);
        } else write(label, path, !def.required && v === def.default ? undefined : v);
      },
      onCommit: () => store.seal(),
    });
    readout.textContent = def.format(read(patch));
    // Values that can move while the song plays can be automated and MIDI-learned, per track (or zone)
    const param = patchParamName(patch, path);
    if (param && prefix) bindParam(control.element, `${prefix}${param}`);
    bindings.push((p, song) => {
      // A value a macro sets shows where the macro puts it
      const v = (param && prefix ? drivenValue(song, `${prefix}${param}`) : null) ?? read(p);
      control.set(v);
      if (!control.element.classList.contains('active')) readout.textContent = def.format(v);
    });
    const cell = el('div', { class: 'knob-cell' }, el('div', { class: 'knob-label', text: label }), control.element, readout);
    if (def.title) cell.title = def.title;
    return cell;
  }

  /** A row of buttons, one lit: waves, filter types. `required` keeps the value even when it's the default */
  function choice<T extends string | number>(label: string, path: Path, options: [T, string][], fallback: T, required = false): HTMLElement {
    const keep = required || path.at(-1) === 'wave' || path.at(-1) === 'type';
    const buttons = options.map(([value, text]) =>
      el('button', { class: 'seg', text, on: { click: () => write(label, path, value === fallback && !keep ? undefined : value, false) } }),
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

  function panel(
    title: string,
    options: { power?: HTMLElement; off?: boolean; className?: string; tag?: HTMLElement | null },
    ...rows: (HTMLElement | null)[]
  ): HTMLElement {
    return el(
      'section',
      { class: `patch-panel${options.off ? ' off' : ''} ${options.className ?? ''}` },
      el('header', {}, options.power ?? null, el('h3', { text: title }), options.tag ?? null),
      ...(options.off ? [] : rows.filter((r): r is HTMLElement => r !== null)),
    );
  }

  const row = (...cells: (HTMLElement | null)[]) => el('div', { class: 'knob-row' }, ...cells.filter((c): c is HTMLElement => c !== null));

  /** Attack, decay, sustain and release at a path */
  const envRow = (path: Path, defaults: { decay?: number; sustain?: number; release?: number } = {}) =>
    row(
      knob('A', [...path, 'attack'], TIME),
      knob('D', [...path, 'decay'], { ...TIME, default: defaults.decay ?? 0.3 }),
      knob('S', [...path, 'sustain'], { ...SUSTAIN, default: defaults.sustain ?? 0.7 }),
      knob('R', [...path, 'release'], { ...TIME, default: defaults.release ?? 0.3 }),
    );

  /** Level, octave, semitone and fine tune; unison and its spread */
  function pitchRows(name: OscName, osc: Osc | TableOsc, noise: boolean, width: boolean): HTMLElement[] {
    const unison = (osc.unison?.voices ?? 1) > 1;
    return [
      row(
        knob('Level', [name, 'level'], { scale: curveScale(0, 1, 2), default: 0.5, format: level, required: true }),
        noise ? null : knob('Octave', [name, 'octave'], { scale: linear(-3, 3), default: 0, step: 1, format: v => signed(v, 0, ''), bipolar: true }),
        noise ? null : knob('Semi', [name, 'semi'], { scale: linear(-12, 12), default: 0, step: 1, format: v => signed(v, 0, ''), bipolar: true }),
        noise ? null : knob('Fine', [name, 'detune'], FINE),
        width ? knob('Width', [name, 'width'], { scale: linear(0.02, 0.98), default: 0.5, format: percent }) : null,
      ),
      ...(noise
        ? []
        : [
            row(
              knob('Unison', [name, 'unison', 'voices'], {
                scale: linear(1, 7),
                default: 1,
                step: 1,
                format: v => (v <= 1 ? 'Off' : `${v} voices`),
                title: 'Stacked, detuned copies of this oscillator',
                write: v => [[name, 'unison'], v <= 1 ? undefined : { detune: 20, spread: 0.5, ...osc.unison, voices: v }],
              }),
              unison ? knob('Spread', [name, 'unison', 'detune'], { ...UNISON_DETUNE, required: true, title: 'How far apart the copies are detuned, in cents' }) : null,
              unison ? knob('Stereo', [name, 'unison', 'spread'], { ...UNISON_STEREO, required: true, title: 'How wide the copies are spread, left to right' }) : null,
              unison ? knob('Blend', [name, 'unison', 'blend'], { ...UNISON_BLEND, title: 'The outer copies’ level against the centre: lower for a focused supersaw, 100% for every copy equal' }) : null,
            ),
            ...(unison ? [el('div', { class: 'unison-mode', title: UNISON_MODE_TITLE }, choice(`${name} unison mode`, [name, 'unison', 'mode'], UNISON_MODE_NAMES, 'even'))] : []),
          ]),
    ];
  }

  // ---- subtractive ------------------------------------------------------------------------

  function oscPanel(patch: SubtractivePatch, name: OscName, index: number): HTMLElement {
    const osc = patch[name];
    const title = `Osc ${index + 1}`;
    const power = name === 'osc1' ? undefined : toggle(title, !!osc, () => write(osc ? `${title} off` : `${title} on`, [name], osc ? undefined : NEW_OSC, false));
    if (!osc) return panel(title, { power, off: true, className: 'osc' });
    return panel(title, { power, className: 'osc' }, choice(`${title} wave`, [name, 'wave'], WAVES, 'saw'), ...pitchRows(name, osc, osc.wave === 'noise', osc.wave === 'pulse'));
  }

  // ---- FM -----------------------------------------------------------------------------------

  function algorithmPanel(patch: FmPatch): HTMLElement {
    const present = OPS.map(n => !!patch[n]);
    const options = FM_ALGORITHMS.map((_, i): [number, string] => [i + 1, String(i + 1)]);
    return panel(
      'Algorithm',
      { className: 'algorithm' },
      el('div', { class: 'alg-view', title: 'Carriers (teal) are heard; modulators (amber) bend the operators below them' }, algorithmDiagram(patch.algorithm, present)),
      choice('Algorithm', ['algorithm'], options, 1, true),
    );
  }

  function opPanel(patch: FmPatch, name: (typeof OPS)[number], index: number): HTMLElement {
    const op = patch[name];
    const n = index + 1;
    const title = `Op ${n}`;
    const power = name === 'op1' ? undefined : toggle(title, !!op, () => write(op ? `${title} off` : `${title} on`, [name], op ? undefined : NEW_OP, false));
    const carrier = isCarrier(patch, n);
    const feeds = fmAlgorithm(patch.algorithm)
      .mods.filter(([from]) => from === n)
      .map(([, to]) => to);
    const tag = el('span', {
      class: `op-role${carrier ? ' carrier' : ''}`,
      text: carrier ? 'carrier' : `→ ${feeds.join(', ')}`,
      title: carrier ? 'Heard: its level is a volume' : `Modulates operator ${feeds.join(' and ')}: its level is an index, the depth of modulation`,
    });
    if (!op) return panel(title, { power, off: true, className: 'op', tag });
    return panel(
      title,
      { power, className: 'op', tag },
      choice(`${title} wave`, [name, 'wave'], OP_WAVES, 'sine'),
      row(
        knob('Ratio', [name, 'ratio'], { ...RATIO, required: true, snap: snapRatio, title: 'Its frequency, as a multiple of the note’s' }),
        knob('Fine', [name, 'detune'], FINE),
        carrier
          ? knob('Level', [name, 'level'], { ...CARRIER_LEVEL, required: true })
          : knob('Index', [name, 'level'], { ...MOD_INDEX, required: true, title: 'How far it bends the operators it modulates: more is brighter' }),
        knob('Vel', [name, 'velocity'], { scale: linear(0, 1), default: 0, format: percent, title: carrier ? 'How much velocity changes its level' : 'How much velocity brightens the sound' }),
        knob('Key', [name, 'keyScale'], {
          scale: bipolarScale(2, 1),
          default: 0,
          format: v => `${signed(v, 2, '')}/oct`,
          bipolar: true,
          title: 'Key scaling: below 0, it gets quieter (or less bright) up the keyboard',
        }),
      ),
      envRow([name, 'env'], { decay: 0.5, sustain: 0.3, release: 0.4 }),
    );
  }

  function fmAmpPanel(): HTMLElement {
    return panel('Amp', { className: 'amp' }, row(knob('Level', ['amp', 'level'], { scale: curveScale(0, 1, 2), default: 0.2, format: level, required: true }), ...voiceKnobs()));
  }

  // ---- wavetable ------------------------------------------------------------------------------

  let tableEditor: ReturnType<typeof createTableEditor> | null = null;
  function tablePanel(patch: WavetablePatch): HTMLElement {
    tableEditor ??= createTableEditor({
      setFrame: (i, frame, stroke) => {
        const name = current;
        store.edit('Draw harmonics', s => setPatchValue(s, name, ['table', 'frames', i], frame), { merge: `patch:${name}:${stroke}`, gesture: true });
      },
      setFrames: (frames, label) => write(label, ['table', 'frames'], frames, false),
      seal: () => store.seal(),
      onError: e => showError('Can’t change the table', e),
    });
    const editor = tableEditor;
    bindings.push(p => {
      if (p.type === 'wavetable') editor.update(p.table);
    });
    const env = patch.table.env;
    const many = patch.table.frames.length > 1;
    return panel(
      'Table',
      { className: 'table' },
      editor.element,
      row(
        many
          ? knob('Position', ['table', 'position'], { scale: linear(0, 1), default: 0, format: percent, required: true, title: 'Where in the table: between frames, a blend of the two' })
          : el('div', { class: 'table-hint', text: 'Add frames (+) to morph between them' }),
      ),
      many
        ? el(
            'div',
            { class: 'sub-head' },
            toggle('the position envelope', !!env, () => write(env ? 'Position envelope off' : 'Position envelope on', ['table', 'env'], env ? undefined : NEW_TABLE_ENV, false)),
            el('h4', { text: 'Envelope' }),
          )
        : null,
      many && env
        ? row(
            knob('Amount', ['table', 'env', 'amount'], { scale: bipolarScale(1, 1), default: 0, format: v => signed(v * 100, 0, '%'), bipolar: true, required: true }),
            knob('A', ['table', 'env', 'attack'], TIME),
            knob('D', ['table', 'env', 'decay'], { ...TIME, default: 0.8 }),
            knob('S', ['table', 'env', 'sustain'], { ...SUSTAIN, default: 0.2 }),
            knob('R', ['table', 'env', 'release'], { ...TIME, default: 0.5 }),
          )
        : null,
    );
  }

  function tableOscPanel(patch: WavetablePatch): HTMLElement {
    return panel('Osc', { className: 'osc' }, ...pitchRows('osc1', patch.osc1, false, false));
  }

  // ---- shared: filter, amp, LFOs ------------------------------------------------------------

  function filterPanel(patch: Patch): HTMLElement {
    const optional = patch.type !== 'subtractive';
    const f = patch.filter;
    const power = optional ? toggle('the filter', !!f, () => write(f ? 'Filter off' : 'Filter on', ['filter'], f ? undefined : NEW_FILTER, false)) : undefined;
    if (!f) return panel('Filter', { power, off: true, className: 'filter' });
    const env = f.env;
    return panel(
      'Filter',
      { power, className: 'filter' },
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

  /** Polyphony, glide and drift */
  function voiceKnobs(): (HTMLElement | null)[] {
    const mono = ((store.song.patches[current] as Patch).voices ?? 8) === 1;
    return [
      knob('Voices', ['voices'], { scale: linear(1, 16), default: 8, step: 1, format: v => (v === 1 ? 'Mono' : String(v)), title: 'Polyphony; 1 is mono, with legato' }),
      mono ? knob('Glide', ['glide'], { scale: curveScale(0, 1, 2), default: 0, format: seconds, title: 'Portamento between overlapping notes' }) : null,
      knob('Drift', ['drift'], { scale: curveScale(0, 30, 2), default: 0, format: v => `${v.toFixed(1)} ct`, title: 'Slow analog pitch wander' }),
    ];
  }

  /** The amp envelope and level, and the voice settings */
  function ampPanel(): HTMLElement {
    return panel(
      'Amp',
      { className: 'amp' },
      envRow(['amp']),
      row(
        knob('Level', ['amp', 'level'], { scale: curveScale(0, 1, 2), default: 0.4, format: level, required: true }),
        knob('Vel', ['amp', 'velocity'], { scale: linear(0, 1), default: 0.5, format: percent, title: 'How much velocity changes the level' }),
        ...voiceKnobs(),
      ),
    );
  }

  function lfoPanel(patch: Patch, name: 'lfo1' | 'lfo2', index: number): HTMLElement {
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
        write(`${title} target`, [name, 'to', i], [t, targetDef(t).default || firstAmount(t)], false);
      });
      const remove = el('button', { class: 'remove', text: '×', title: 'Remove this target', on: { click: () => write(`${title} target removed`, [name, 'to', i], undefined, false) } });
      return el('div', { class: 'target' }, select, knob('Amount', [name, 'to', i, 1], targetDef(target)), remove);
    });
    const free = targets.filter(t => !lfo.to.some(([used]) => used === t));
    const add = free.length
      ? el('button', {
          class: 'add',
          text: '+ Target',
          on: { click: () => write(`${title} target added`, [name, 'to', lfo.to.length], [free[0], firstAmount(free[0])], false) },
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
    const key = JSON.stringify(track && [track.id, track.patch, Object.entries(song.patches).map(([n, p]) => [n, p.type, p.type === 'stack' && p.zones.map(z => z.patch)]), song.tracks.map(t => [t.name, t.patch])]);
    if (key === headKey) return;
    headKey = key;
    head.replaceChildren();
    if (!track) return;
    const own = song.patches[track.patch];
    const select = el('select', { class: 'patch-select', title: 'The patch this track plays' }) as HTMLSelectElement;
    for (const [name, patch] of Object.entries(song.patches)) {
      select.append(el('option', { text: patch.type === 'subtractive' ? name : `${name} · ${TYPE_NAMES[patch.type]}`, attrs: { value: name } }));
    }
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

    // My patches, for the New menu: the library's, or a note if it's empty
    const myPatches = (): MenuEntry[] => {
      const files = libraryPatches();
      if (!files.length) return [{ note: 'Save ▾ → To My patches keeps one here' }];
      return files.map(file => ({
        label: `${file.name}${file.patch.type === 'subtractive' ? '' : ` · ${TYPE_NAMES[file.patch.type]}`}`,
        run: () => givePatch(store, file),
      }));
    };

    // New: a basic patch of any type, one of the starter patches, or a stack of this one
    const give = (label: string, base: string, patch: Patch) => store.edit(label, s => addPatch(s, freePatchName(s, base), structuredClone(patch), track.id));
    const newButton = el('button', { class: 'tool text', text: 'New ▾', title: 'A new patch for this track' }) as HTMLButtonElement;
    const newMenu = dropdown(
      newButton,
      (): MenuEntry[] => [
        { heading: 'New patch' },
        ...(Object.keys(BASIC_PATCHES) as Patch['type'][]).map(type => ({
          label: TYPE_NAMES[type],
          title: { subtractive: 'Oscillators, a filter and an amp', fm: 'Four operators, wired by an algorithm', wavetable: 'Frames of harmonics to morph between' }[type],
          run: () => give('New patch', type === 'subtractive' ? 'patch' : type, BASIC_PATCHES[type]),
        })),
        ...(own && own.type !== 'stack'
          ? [
              {
                label: 'Stack',
                title: `Layer or split: play “${track.patch}” and other patches together, over zones of keys and velocities`,
                run: () => {
                  let zone: string | null = null;
                  store.edit('New stack', s => {
                    const result = makeStack(s, track.id, freePatchName(s, `${track.patch} stack`));
                    zone = result.zone;
                    return result.song;
                  });
                  if (zone) zones.set(track.id, zone);
                },
              },
            ]
          : []),
        { heading: 'Starter patches' },
        ...Object.entries(STARTER_PATCHES).map(([starter, patch]) => ({
          label: `${starter}${patch.type === 'subtractive' ? '' : ` · ${TYPE_NAMES[patch.type]}`}`,
          run: () => give('Starter patch', starter, patch),
        })),
        { heading: 'My patches' },
        ...myPatches(),
        {
          label: 'From a file…',
          title: 'Load a .patch.json file into this track',
          run: async () => {
            const file = await pickPatchFile();
            if (file) givePatch(store, file);
          },
        },
      ],
      e => showError('Can’t add the patch', e),
    );

    // Save: to My patches (in this browser, for any song), or to a file
    const saveButton = el('button', { class: 'tool text', text: 'Save ▾', title: 'Keep this patch, to use in other songs' }) as HTMLButtonElement;
    const saveMenu = dropdown(
      saveButton,
      (): MenuEntry[] => [
        { heading: `Save “${track.patch}”` },
        {
          label: 'To My patches',
          title: own?.type === 'stack' ? 'Kept in this browser, with the patches its zones play' : 'Kept in this browser, for any song',
          run: () => savePatchToLibrary(store, track.patch),
        },
        {
          label: 'To a file…',
          title: 'A .patch.json file, to keep or share',
          run: () => {
            const file = patchFile(store.song, track.patch);
            return file && savePatchToFile(file);
          },
        },
        { heading: 'My patches' },
        { label: 'Manage My patches…', run: () => showPatchLibrary(store) },
      ],
      e => showError('Couldn’t save the patch', e),
    );

    const users = patchUsers(song, track.patch);
    const stacks = stacksUsing(song, track.patch);
    const unused = unusedPatches(song);
    const shared = users.length > 1 || stacks.length > 0;
    const sharedWith = [...users.map(u => u.name), ...stacks.map(n => `the stack “${n}”`)];
    head.append(
      el('span', { class: 'patch-label', text: 'Patch' }),
      select,
      name,
      newMenu,
      saveMenu,
      el('button', {
        class: 'tool text',
        text: 'Duplicate',
        title: own?.type === 'stack' ? 'A copy of this stack (its zones play the same patches), for this track only' : 'A copy of this patch, for this track only',
        on: { click: () => store.edit('Duplicate patch', s => addPatch(s, freePatchName(s, track.patch), structuredClone(s.patches[track.patch]), track.id)) },
      }),
      unused.length
        ? el('button', {
            class: 'tool text',
            text: `Remove unused (${unused.length})`,
            title: `Delete patches nothing plays: ${unused.join(', ')}`,
            on: { click: () => store.edit('Remove unused patches', removeUnusedPatches) },
          })
        : '',
      el('span', {
        class: `patch-users${shared ? ' shared' : ''}`,
        text: shared ? `Shared: edits change ${sharedWith.join(', ')}` : '',
      }),
    );
  }

  // ---- rendering ------------------------------------------------------------------------------

  function panels(patch: Patch): HTMLElement[] {
    const lfos = [lfoPanel(patch, 'lfo1', 0), lfoPanel(patch, 'lfo2', 1)];
    switch (patch.type) {
      case 'subtractive':
        return [el('div', { class: 'patch-group' }, ...OSCS.map((n, i) => oscPanel(patch, n, i))), filterPanel(patch), ampPanel(), ...lfos];
      case 'fm':
        return [algorithmPanel(patch), el('div', { class: 'patch-group' }, ...OPS.map((n, i) => opPanel(patch, n, i))), filterPanel(patch), fmAmpPanel(), ...lfos];
      case 'wavetable':
        return [tablePanel(patch), tableOscPanel(patch), filterPanel(patch), ampPanel(), ...lfos];
    }
  }

  /** The zone of a stack whose patch the panels edit: the one picked, else the first */
  function zoneFor(trackId: string, stack: StackPatch): Zone {
    const id = zones.get(trackId);
    return stack.zones.find(z => z.id === id) ?? stack.zones[0];
  }

  function render() {
    const song = store.song;
    const track = trackOf();
    const own = track ? song.patches[track.patch] : undefined;
    if (!track || !own) {
      head.replaceChildren();
      headKey = '';
      body.replaceChildren(el('div', { class: 'empty', text: track ? `The patch “${track.patch}” is missing` : 'Select a track to edit its patch' }));
      shape = '';
      rack = null;
      return;
    }
    renderHead(song);

    // A stack: its rack, then the selected zone's patch
    let name = track.patch;
    let patch: AnyPatch | undefined = own;
    let zone: Zone | null = null;
    if (own.type === 'stack') {
      zone = zoneFor(track.id, own);
      name = zone.patch;
      patch = song.patches[name];
      const key = `${track.id} ${track.patch} ${rackShape(song, own)}`;
      if (rack?.shape !== key) {
        const options: StackRackOptions = {
          trackId: track.id,
          stackName: track.patch,
          selected: zone.id,
          select: id => {
            if (zones.get(track.id) === id && rack?.options.selected === id) return;
            zones.set(track.id, id);
            render();
          },
          onError: e => showError('Couldn’t do that', e),
        };
        rack = { element: createStackRack(store, options), options, shape: key };
      }
      rack.options.selected = zone.id;
      rack.element.update(song);
    } else rack = null;

    const synth = patch && patch.type !== 'stack' ? patch : null;
    // The track (and zone) too: controls are bound to their automation paths
    const next = `${track.id} ${zone?.id ?? ''} ${rack?.shape ?? ''} ${synth ? shapeOf(name, synth) : `missing ${name}`}`;
    if (next !== shape) {
      shape = next;
      current = name;
      prefix = zone ? `${track.id}.${zone.id}.` : `${track.id}.`;
      bindings = [];
      const scroll = body.scrollLeft;
      const panes = synth ? panels(synth) : [el('div', { class: 'empty', text: `The patch “${name}” is missing` })];
      if (rack && zone) {
        const heading = el('div', { class: 'zone-editing' }, el('span', { class: 'patch-label', text: 'Editing' }), el('strong', { text: name }), el('span', { text: ` · zone ${zone.id}` }));
        const others = patchUsers(song, name).filter(t => t.id !== track.id);
        if (others.length) heading.append(el('span', { class: 'patch-users shared', text: `Shared: edits change ${others.map(t => t.name).join(', ')} too` }));
        // Keep the rack in place (a zone's range may be mid-drag), and replace what's under it
        if (body.firstChild !== rack.element.element) body.replaceChildren(rack.element.element);
        while (body.lastChild !== rack.element.element) body.lastChild!.remove();
        body.append(heading, el('div', { class: 'patch-panels' }, ...panes));
      } else body.replaceChildren(...panes);
      body.scrollLeft = scroll;
    }
    if (synth) for (const bind of bindings) bind(synth, song);
  }

  let rendered: { patches: unknown; macros: unknown; track: unknown } = { patches: null, macros: null, track: null };
  store.subscribe(() => {
    if (element.hidden || !element.isConnected) return;
    // Skip work when nothing this panel shows has changed (macros move the knobs they set)
    const state = { patches: store.song.patches, macros: store.song.macros, track: trackOf() };
    if (state.patches === rendered.patches && state.macros === rendered.macros && state.track === rendered.track) return;
    rendered = state;
    render();
  });

  return {
    element,
    /** Call when the panel is shown */
    show() {
      rendered = { patches: null, macros: null, track: null };
      headKey = '';
      render();
    },
  };
}
