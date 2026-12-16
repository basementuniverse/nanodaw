import { fxShape, fxValues, type EqFx, type FilterFx, type FxNode, type NoteValue, type Song } from '@basementuniverse/song-runtime';
import { setMasterGain, updateTrack } from '../state/edits';
import { addEdge, edgeProblem, removeEdge, removeFx, setEdgeGain, setFxValue, updateFx } from '../state/fx-edits';
import type { Store } from '../state/store';
import { percent, seconds } from '../view/format';
import { addTarget, macroIdOf, macroName, macroPath, removeMacro, removeTarget, renameMacro, setMacroValue, setTarget, targetNode } from '../state/macro-edits';
import { FX_RANGES, MACRO, nameOf, paramInfo, songParams, type Range } from '../view/params';
import { choiceCell, faderCell, knobCell, selectCell, type Cell } from './cells';
import { curveScale, faderGain, formatDb, formatPan, linear } from './controls';
import { el } from './dom';
import { eqCurveCell } from './eq-curve';

// The routing view's side panel: the selected node's settings. An effect's
// knobs, a track's level and sends, master's level, a macro's targets and
// their ranges. Every value that can move while the song plays can be
// automated, MIDI-learned and given to a macro (right-click).

const SYNC_VALUES: NoteValue[] = ['4/1', '2/1', '1/1', '1/2', '1/2.', '1/4', '1/4.', '1/4t', '1/8', '1/8.', '1/8t', '1/16', '1/16.', '1/16t', '1/32'];

/** Values that can be a note value (tempo-synced), and what they become when unsynced */
const SYNCABLE: Record<string, number> = { time: 0.375, preDelay: 0.02, rate: 0.5, 'lfo.rate': 0.25, 'wow.rate': 0.5 };

const TYPE_NAMES: Record<FxNode['type'], string> = {
  bus: 'Bus',
  delay: 'Delay',
  reverb: 'Reverb',
  chorus: 'Chorus',
  filter: 'Filter',
  eq: 'EQ',
  drive: 'Drive',
  compressor: 'Compressor',
  phaser: 'Phaser',
};

export function createInspector(store: Store) {
  const element = el('aside', { class: 'inspector' });
  let cells: Cell[] = [];
  let key = '';

  const edit = (label: string, recipe: (s: Song) => Song) => store.edit(label, recipe);

  /** Outgoing connections, each with a level and a remove button, and a way to add one */
  function outputs(id: string, heading: string): HTMLElement {
    const song = store.song;
    const rows = song.edges
      .filter(([from]) => from === id)
      .map(([, to]) => {
        const fader = faderCell(store, {
          label: `${nameOf(song, id)} → ${nameOf(song, to)}`,
          range: { scale: faderGain, default: 1, format: formatDb },
          read: s => s.edges.find(([a, b]) => a === id && b === to)?.[2] ?? 1,
          write: (s, v) => setEdgeGain(s, id, to, Math.round(v * 10000) / 10000),
          undo: 'Send level',
          param: `${id}>${to}`,
        });
        cells.push(fader);
        return el(
          'div',
          { class: 'send' },
          el('span', { class: 'send-name', text: nameOf(song, to) }),
          fader.element,
          el('button', { class: 'remove', text: '×', title: 'Disconnect', on: { click: () => edit('Disconnect', s => removeEdge(s, id, to)) } }),
        );
      });
    const targets = ['master', ...Object.keys(song.nodes)].filter(to => !edgeProblem(song, id, to));
    const add = el('select', { class: 'add-send', title: 'Connect to an effect or master' }) as HTMLSelectElement;
    add.append(el('option', { text: '+ Connect to…', attrs: { value: '' } }), ...targets.map(t => el('option', { text: nameOf(song, t), attrs: { value: t } })));
    add.addEventListener('change', () => {
      const to = add.value;
      add.blur();
      // A send into an effect starts quiet; a direct path at full level
      if (to) edit('Connect', s => addEdge(s, id, to, to === 'master' || song.nodes[to]?.type === 'bus' ? 1 : 0.25));
    });
    return el('div', { class: 'sends' }, el('h4', { text: heading }), ...rows, targets.length ? add : '');
  }

  function trackBody(id: string): HTMLElement[] {
    const track = store.song.tracks.find(t => t.id === id)!;
    const level = faderCell(store, {
      label: 'Level',
      range: { scale: faderGain, default: 1, format: formatDb },
      read: s => s.tracks.find(t => t.id === id)?.gain ?? 1,
      write: (s, v) => updateTrack(s, id, { gain: Math.round(v * 10000) / 10000 }),
      undo: 'Track level',
      param: `${id}.gain`,
    });
    const pan = knobCell(store, {
      label: 'Pan',
      range: { scale: linear(-1, 1), default: 0, format: formatPan, bipolar: true, step: 0.01 },
      read: s => s.tracks.find(t => t.id === id)?.pan ?? 0,
      write: (s, v) => updateTrack(s, id, { pan: v }),
      undo: 'Track pan',
      param: `${id}.pan`,
    });
    cells.push(level, pan);
    return [
      el('header', {}, el('span', { class: 'kind', text: 'Track' }), el('h3', { text: track.name }), el('span', { class: 'detail', text: `patch ${track.patch}` })),
      el('div', { class: 'inspector-row' }, el('div', { class: 'fader-wrap' }, el('div', { class: 'knob-label', text: 'Level' }), level.element), pan.element),
      outputs(id, 'Sends'),
    ];
  }

  function masterBody(): HTMLElement[] {
    const level = faderCell(store, {
      label: 'Master level',
      range: { scale: faderGain, default: 1, format: formatDb },
      read: s => s.master?.gain ?? 1,
      write: (s, v) => setMasterGain(s, Math.round(v * 10000) / 10000),
      undo: 'Master level',
      param: 'master.gain',
    });
    const limiter = choiceCell(
      'Limiter',
      [
        [true, 'On'],
        [false, 'Off'],
      ],
      s => s.master?.limiter ?? true,
      on => edit(on ? 'Limiter on' : 'Limiter off', s => ({ ...s, master: { ...s.master, limiter: on } })),
    );
    cells.push(level, limiter);
    return [
      el('header', {}, el('span', { class: 'kind', text: 'Output' }), el('h3', { text: 'Master' })),
      el('div', { class: 'inspector-row' }, el('div', { class: 'fader-wrap' }, el('div', { class: 'knob-label', text: 'Level' }), level.element)),
      el(
        'div',
        { class: 'inspector-row' },
        el('div', { class: 'knob-label', text: 'Limiter', title: 'Catches peaks before they clip; leave it on for the game' }),
        limiter.element,
      ),
    ];
  }

  /** A live value: a knob, or for a tempo-synced value a note-value list; syncable ones get a Sync switch */
  function liveValue(id: string, node: FxNode, name: string, value: unknown): HTMLElement | null {
    const range = FX_RANGES[node.type][name];
    if (!range) return null;
    const param = `${id}.${name}`;
    const synced = typeof value === 'string';
    const control: Cell = synced
      ? selectCell(
          range.label,
          SYNC_VALUES.map(v => [v, v]),
          s => {
            const n = s.nodes[id];
            return String(n ? fxValues(n).find(([k]) => k === name)?.[1] : '');
          },
          v => edit(`${id} ${range.label}`, s => setFxValue(s, id, name, v)),
          'Locked to the tempo: one cycle (or repeat) per note value',
        )
      : knobCell(store, {
          label: range.label,
          range,
          read: s => {
            const n = s.nodes[id];
            const v = n && fxValues(n).find(([k]) => k === name)?.[1];
            return typeof v === 'number' ? v : NaN;
          },
          write: (s, v) => setFxValue(s, id, name, v),
          undo: `${id} ${range.label}`,
          param,
        });
    cells.push(control);
    if (!(name in SYNCABLE)) return control.element;
    const sync = el('button', {
      class: `seg sync${synced ? ' on' : ''}`,
      text: 'Sync',
      title: synced ? 'Unlock from the tempo' : 'Lock to the tempo',
      on: { click: () => edit(`${id} sync`, s => setFxValue(s, id, name, synced ? SYNCABLE[name] : name === 'preDelay' ? '1/32' : '1/4')) },
    });
    return el('div', { class: 'synced-value' }, control.element, sync);
  }

  /** Settings that rebuild the effect: switches, and knobs that write when let go */
  function structure(id: string, node: FxNode): HTMLElement[] {
    const fx = (s: Song) => s.nodes[id] as FxNode;
    const set = (label: string, patch: Partial<FxNode>) => edit(`${id} ${label}`, s => updateFx(s, id, patch));
    const add = (...list: Cell[]) => {
      cells.push(...list);
      return list.map(c => c.element);
    };
    const knob = (label: string, field: string, range: Range, title?: string) =>
      knobCell(store, {
        label,
        range,
        read: s => (fx(s) as unknown as Record<string, number | undefined>)[field] ?? range.default,
        write: (s, v) => updateFx(s, id, { [field]: v } as Partial<FxNode>),
        undo: `${id} ${label}`,
        commitOnly: true,
        title,
      });
    switch (node.type) {
      case 'delay':
        return add(
          choiceCell(
            'Stereo',
            [
              [false, 'Mono'],
              [true, 'Ping-pong'],
            ],
            s => !!(fx(s) as { pingPong?: boolean }).pingPong,
            v => set(v ? 'ping-pong' : 'mono', { pingPong: v || undefined }),
          ),
          choiceCell(
            'Wow',
            [
              [false, 'Steady'],
              [true, 'Wow'],
            ],
            s => !!(fx(s) as { wow?: unknown }).wow,
            v => set(v ? 'wow on' : 'wow off', { wow: v ? { rate: 0.5, depth: 1 } : undefined }),
          ),
        );
      case 'reverb':
        return add(
          knob('Decay', 'decay', { scale: curveScale(0.1, 20, 2), default: 3, format: seconds }, 'Seconds to die away by 60 dB'),
          knob('Size', 'size', { scale: linear(0, 1), default: 0.5, format: percent }, 'Density of early reflections, and width'),
          knob('Damping', 'damping', { scale: linear(0, 1), default: 0.5, format: percent }, 'How much faster the highs die away'),
        );
      case 'chorus':
        return add(knob('Voices', 'voices', { scale: linear(1, 6), default: 3, step: 1, format: (v: number) => String(v) }));
      case 'filter': {
        const lfo = (s: Song) => (fx(s) as FilterFx).lfo;
        return add(
          choiceCell(
            'Mode',
            [
              ['lowpass', 'LP'],
              ['highpass', 'HP'],
              ['bandpass', 'BP'],
            ],
            s => (fx(s) as FilterFx).mode,
            v => set('mode', { mode: v } as Partial<FilterFx>),
          ),
          choiceCell(
            'Slope',
            [
              [12, '12'],
              [24, '24'],
            ],
            s => (fx(s) as FilterFx).slope ?? 12,
            v => set('slope', { slope: v === 12 ? undefined : v } as Partial<FilterFx>),
          ),
          choiceCell(
            'Sweep',
            [
              [false, 'Still'],
              [true, 'Sweep'],
            ],
            s => !!lfo(s),
            v => set(v ? 'sweep on' : 'sweep off', { lfo: v ? { rate: '1/1', depth: 1 } : undefined } as Partial<FilterFx>),
          ),
          ...(node.lfo
            ? [
                choiceCell(
                  'Sweep wave',
                  [
                    ['sine', 'Sin'],
                    ['triangle', 'Tri'],
                  ],
                  s => lfo(s)?.wave ?? 'sine',
                  v => edit(`${id} sweep wave`, s => setFxValue(s, id, 'lfo.wave', v === 'sine' ? undefined : v)),
                ),
              ]
            : []),
        );
      }
      case 'eq': {
        const eq = (s: Song) => fx(s) as EqFx;
        return add(
          choiceCell(
            'Low cut',
            [
              [false, 'Full'],
              [true, 'Low cut'],
            ],
            s => eq(s).lowCut !== undefined,
            v => set(v ? 'low cut on' : 'low cut off', { lowCut: v ? 30 : undefined } as Partial<EqFx>),
          ),
          choiceCell(
            'High cut',
            [
              [false, 'Full'],
              [true, 'High cut'],
            ],
            s => eq(s).highCut !== undefined,
            v => set(v ? 'high cut on' : 'high cut off', { highCut: v ? 16000 : undefined } as Partial<EqFx>),
          ),
          ...(node.lowCut !== undefined || node.highCut !== undefined
            ? [
                choiceCell(
                  'Cut slope',
                  [
                    [12, '12 dB'],
                    [24, '24 dB'],
                  ],
                  s => eq(s).slope ?? 12,
                  v => set('cut slope', { slope: v === 12 ? undefined : v } as Partial<EqFx>),
                ),
              ]
            : []),
        );
      }
      case 'phaser':
        return add(
          choiceCell(
            'Stages',
            [
              [2, '2'],
              [4, '4'],
              [6, '6'],
              [8, '8'],
            ],
            s => (fx(s) as { stages?: number }).stages ?? 4,
            v => set('stages', { stages: v === 4 ? undefined : v } as Partial<FxNode>),
          ),
        );
      default:
        return [];
    }
  }

  function fxBody(id: string): HTMLElement[] {
    const song = store.song;
    const node = song.nodes[id];
    const sources = song.edges.filter(([, to]) => to === id).map(([from]) => nameOf(song, from));
    const values = fxValues(node)
      .map(([name, value]) => liveValue(id, node, name, value))
      .filter((e): e is HTMLElement => !!e);
    const switches = structure(id, node);
    const curve = node.type === 'eq' ? eqCurveCell(id) : null;
    if (curve) cells.push(curve);
    return [
      el(
        'header',
        {},
        el('span', { class: 'kind', text: TYPE_NAMES[node.type] }),
        el('h3', { text: id }),
        el('button', {
          class: 'tool text danger',
          text: 'Remove',
          title: 'Remove this effect; what fed it is connected to what it fed (Delete)',
          on: { click: () => removeNode(id) },
        }),
      ),
      el('div', { class: 'inspector-sources', text: sources.length ? `From ${sources.join(', ')}` : 'Nothing feeds this yet: connect a track’s output to it' }),
      ...(curve ? [curve.element] : []),
      ...(switches.length ? [el('div', { class: 'inspector-switches' }, ...switches)] : []),
      el('div', { class: 'knob-grid' }, ...values),
      outputs(id, 'Outputs'),
    ];
  }

  function macroBody(id: string): HTMLElement[] {
    const song = store.song;
    const macro = song.macros!.find(m => m.id === id)!;
    const path = macroPath(id);
    const value = knobCell(store, {
      label: 'Value',
      range: MACRO,
      read: s => s.macros?.find(m => m.id === id)?.value ?? 0,
      write: (s, v) => setMacroValue(s, id, Math.round(v * 1000) / 1000),
      undo: 'Macro',
      param: path,
    });
    cells.push(value);

    const name = el('input', { class: 'patch-name macro-name', attrs: { value: macroName(macro), spellcheck: 'false', 'aria-label': 'Macro name' } }) as HTMLInputElement;
    name.addEventListener('change', () => edit('Rename macro', s => renameMacro(s, id, name.value)));
    name.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === 'Escape') {
        if (e.key === 'Escape') name.value = macroName(macro);
        name.blur();
      }
    });

    // Its targets, grouped by the node they belong to
    const groups = new Map<string, HTMLElement[]>();
    for (const target of macro.to) {
      const [at, , , curve] = target;
      const info = paramInfo(song, at);
      const node = targetNode(at);
      const remove = el('button', { class: 'remove', text: '×', title: 'Stop this macro setting it', on: { click: () => edit('Remove macro target', s => removeTarget(s, at)) } });
      let row: HTMLElement;
      if (!info) {
        row = el('div', { class: 'macro-target missing' }, el('span', { class: 'target-name', text: at, title: 'This value isn’t in the song any more' }), remove);
      } else {
        const range: Range = { scale: info.scale, default: info.default, format: info.format, step: info.step, bipolar: info.bipolar };
        const end = (label: string, index: 1 | 2) =>
          knobCell(store, {
            label,
            range,
            read: s => s.macros?.flatMap(m => m.to).find(t => t[0] === at)?.[index] ?? NaN,
            write: (s, v) => setTarget(s, at, index === 1 ? { min: v } : { max: v }),
            undo: 'Macro range',
            title: index === 1 ? 'Its value with the macro at 0' : 'Its value with the macro at 1',
          });
        const min = end('At 0', 1);
        const max = end('At 1', 2);
        cells.push(min, max);
        const canExp = target[1] > 0 && target[2] > 0;
        const curveButton = el('button', {
          class: `seg${curve === 'exp' ? ' on' : ''}`,
          text: 'Exp',
          title: canExp ? 'Move in even ratios (for frequencies and rates) rather than even steps' : 'Both ends must be above 0',
          attrs: canExp ? {} : { disabled: true },
          on: { click: () => edit('Macro curve', s => setTarget(s, at, { curve: curve === 'exp' ? 'lin' : 'exp' })) },
        });
        row = el(
          'div',
          { class: 'macro-target' },
          el('div', { class: 'target-head' }, el('span', { class: 'target-name', text: info.label }), curveButton, remove),
          el('div', { class: 'knob-grid' }, min.element, max.element),
        );
      }
      groups.set(node, [...(groups.get(node) ?? []), row]);
    }

    // + Target: any value but a macro's, an automated one, or one already here
    const add = el('select', { class: 'add-send', title: 'Let this macro set another value' }) as HTMLSelectElement;
    add.append(el('option', { text: '+ Set a value…', attrs: { value: '' } }));
    const byGroup = new Map<string, HTMLOptionElement[]>();
    for (const p of songParams(song)) {
      if (macroIdOf(p.path) !== null || song.automation?.[p.path]?.length || macro.to.some(t => t[0] === p.path)) continue;
      const option = el('option', { text: p.label, attrs: { value: p.path } });
      byGroup.set(p.group, [...(byGroup.get(p.group) ?? []), option]);
    }
    for (const [group, options] of byGroup) add.append(el('optgroup', { attrs: { label: group } }, ...options));
    add.addEventListener('change', () => {
      const at = add.value;
      add.blur();
      const info = at ? paramInfo(store.song, at) : null;
      if (!info) return;
      const v = info.read(store.song);
      const start = Number.isFinite(v) ? v : info.default;
      edit('Add macro target', s => addTarget(s, id, at, start, start));
    });

    return [
      el(
        'header',
        {},
        el('span', { class: 'kind', text: 'Macro' }),
        name,
        el('button', { class: 'tool text danger', text: 'Remove', title: 'Remove this macro; the values it set go back to their own settings (Delete)', on: { click: () => removeNode(path) } }),
      ),
      el('div', { class: 'inspector-row' }, value.element),
      el('div', {
        class: 'inspector-sources',
        text: macro.to.length
          ? 'It sets each value between its two ends: “At 0” with the macro at 0, “At 1” at 1. The values’ own knobs follow it.'
          : 'It sets nothing yet. Drag from its output to a node’s top input, pick a value below, or right-click any knob and choose a macro.',
      }),
      ...[...groups].map(([node, rows]) => el('div', { class: 'sends macro-targets' }, el('h4', { text: nameOf(song, node) }), ...rows)),
      add,
    ];
  }

  function removeNode(id: string) {
    const macro = macroIdOf(id);
    if (macro !== null) edit('Remove macro', s => removeMacro(s, macro));
    else edit(`Remove ${id}`, s => removeFx(s, id));
  }

  /** What decides which controls exist; values just update */
  function shapeKey(id: string | null): string {
    const song = store.song;
    if (!id) return '';
    const node = song.nodes[id];
    const track = song.tracks.find(t => t.id === id);
    const macro = song.macros?.find(m => macroPath(m.id) === id);
    return JSON.stringify([
      id,
      macro && [macroName(macro), macro.to.map(([p, a, b, c]) => [p, c, a > 0 && b > 0, !!paramInfo(song, p)]), songParams(song).length, Object.keys(song.automation ?? {})],
      node && [fxShape(node), fxValues(node).map(([n, v]) => [n, typeof v])],
      track && [track.name, track.patch],
      song.edges.filter(([a, b]) => a === id || b === id).map(([a, b]) => `${a}>${b}`),
      Object.keys(song.nodes),
    ]);
  }

  function render() {
    const id = store.view.node;
    const song = store.song;
    const macro = id ? macroIdOf(id) : null;
    const exists = id && (id === 'master' || song.nodes[id] || song.tracks.some(t => t.id === id) || (macro !== null && song.macros?.some(m => m.id === macro)));
    const next = exists ? shapeKey(id) : 'none';
    if (next !== key) {
      key = next;
      cells = [];
      const scroll = element.scrollTop;
      if (!exists) {
        element.replaceChildren(
          el('div', { class: 'inspector-empty' }, el('h3', { text: 'Routing' }), el('p', { text: 'Click a node to see its settings.' }), el('p', { text: 'Add effects with + Effect. Drag from an output (right) to an input (left) to connect; Ctrl+click a connection to remove it.' }), el('p', { text: '+ Macro adds a knob that sets several values at once, each over its own range.' }), el('p', { text: 'Right-click any knob to automate it, MIDI-learn it or give it to a macro.' })),
        );
      } else {
        element.replaceChildren(...(id === 'master' ? masterBody() : macro !== null ? macroBody(macro) : song.nodes[id!] ? fxBody(id!) : trackBody(id!)));
      }
      element.scrollTop = scroll;
    }
    for (const c of cells) c.update(song);
  }

  store.subscribe(() => {
    if (element.isConnected && !element.closest('[hidden]')) render();
  });

  return {
    element,
    render() {
      key = '';
      render();
    },
    removeNode,
  };
}
