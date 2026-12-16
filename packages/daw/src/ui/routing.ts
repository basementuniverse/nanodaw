import GraphBuilder, { type Edge as GraphEdge, type Graph, type Node as GraphNode, type PortSide, type PortType, type ToolMode } from '@basementuniverse/graph-builder';
import { FX_TYPES, type FxNode, type FxType, type Song } from '@basementuniverse/song-runtime';
import { dawUi, setGraphPositions } from '../state/edits';
import { addEdge, addFx, edgeProblem, freeNodeId, NEW_FX, removeEdge, removeFx, SEND_FX } from '../state/fx-edits';
import { addMacro, freeMacroId, freeMacroName, macroIdOf, macroName, macroPath, removeMacro, targetNode, withoutTargets } from '../state/macro-edits';
import type { Store } from '../state/store';
import { hertz, percent } from '../view/format';
import { autoLayout } from '../view/layout';
import { nameOf, songParams } from '../view/params';
import { trackColour } from '../view/time-view';
import { formatDb } from './controls';
import { el } from './dom';
import { createInspector } from './inspector';
import { contextMenu, dropdown, type MenuEntry } from './menu';
import { addToMacro } from './param-menu';
import { theme } from './theme';

interface NodeData {
  kind: 'track' | 'master' | 'macro' | FxNode['type'];
  title: string;
  detail: string;
  /** A track's sends, such as "reverb −8 · delay −14" */
  sends?: string;
  colour: string;
}
interface EdgeData {
  gain: number;
  /** A macro's control edge: the values it sets on the node */
  targets?: string[];
}

// graph-builder 1.7's ESM build exports only the GraphBuilder class, not its
// enums, so use their (string) values
const INPUT = 'input' as PortType;
const OUTPUT = 'output' as PortType;
const LEFT = 'left' as PortSide;
const RIGHT = 'right' as PortSide;
const TOP = 'top' as PortSide;
const BOTTOM = 'bottom' as PortSide;
const PAN = 'pan' as ToolMode;

const NODE_W = 184;
const NODE_H = 62;
const MACRO_W = 150;
const MACRO_H = 50;

// Macros are nodes too, with a control output (bottom) wired to a control
// input (top) on each node whose values they set: one edge per macro and
// node, whatever the number of values. Control edges live in song.macros,
// not song.edges, so the audio routing and its loop check don't see them.
const CTL_OUT = 'ctl-out';
const CTL_IN = 'ctl';
const CONTROL_EDGE = { edgeColor: 'rgba(169,139,224,0.5)', edgeHoveredColor: 'rgba(169,139,224,0.95)', edgeLineWidth: 1.5, edgeArrowColor: 'rgba(169,139,224,0.7)' };

const rate = (r: number | string) => (typeof r === 'string' ? r : hertz(r));

function describe(node: FxNode): string {
  switch (node.type) {
    case 'delay':
      return `${node.time} · fb ${Math.round(node.feedback * 100)}%${node.pingPong ? ' · ping-pong' : ''}`;
    case 'reverb':
      return `${node.decay} s · size ${node.size ?? 0.5}`;
    case 'chorus':
      return `${rate(node.rate)} · ${node.depth} ms`;
    case 'filter':
      return `${{ lowpass: 'LP', highpass: 'HP', bandpass: 'BP' }[node.mode]} ${hertz(node.cutoff)}${node.lfo ? ` · sweep ${rate(node.lfo.rate)}` : ''}`;
    case 'eq': {
      const bands = [node.low, node.mid, node.high].map(v => `${(v ?? 0) > 0 ? '+' : ''}${(v ?? 0).toFixed(0)}`).join(' / ') + ' dB';
      const cuts = [node.lowCut !== undefined && `LC ${hertz(node.lowCut)}`, node.highCut !== undefined && `HC ${hertz(node.highCut)}`].filter(Boolean);
      return [bands, ...cuts].join(' · ');
    }
    case 'drive':
      return `×${node.drive} · tone ${hertz(node.tone ?? 12000)}`;
    case 'compressor':
      return `${node.threshold} dB · ${node.ratio}:1`;
    case 'phaser':
      return `${rate(node.rate)} · ${node.stages ?? 4} stages`;
    default:
      return 'bus';
  }
}

const FX_LABELS: Record<FxType, string> = {
  filter: 'Filter (with sweep)',
  eq: 'EQ (3-band, with cuts)',
  drive: 'Drive (saturation)',
  compressor: 'Compressor',
  chorus: 'Chorus',
  phaser: 'Phaser',
  delay: 'Delay',
  reverb: 'Reverb',
  bus: 'Bus (a level, for grouping)',
};
/** In the menu: inserts first, then sends */
const MENU_ORDER: FxType[] = ['filter', 'eq', 'drive', 'compressor', 'chorus', 'phaser', 'delay', 'reverb', 'bus'];

/** Whole decibels, for tight spaces */
function shortDb(gain: number): string {
  return gain <= 0.001 ? '−∞' : String(Math.round(20 * Math.log10(gain))).replace('-', '−');
}

function sendsOf(song: Song, id: string): string {
  return song.edges
    .filter(([from, to]) => from === id && to !== 'master')
    .map(([, to, gain]) => `${to} ${shortDb(gain ?? 1)}`)
    .join(' · ');
}

function toGraph(song: Song): Graph<NodeData, EdgeData> {
  const saved = dawUi(song).graph ?? {};
  const auto = autoLayout(song);
  const at = (id: string) => {
    const [x, y] = saved[id] ?? auto[id] ?? [0, 0];
    return { x, y };
  };
  const input = { id: 'in', type: INPUT, side: LEFT, allowMultipleIncomingEdges: true };
  const output = { id: 'out', type: OUTPUT, side: RIGHT };
  const control = {
    id: CTL_IN,
    type: INPUT,
    side: TOP,
    layout: { type: 'absolute' as const, offset: 24 },
    allowMultipleIncomingEdges: true,
    theme: { portFillColor: theme.panel3, portBorderColor: theme.macro },
  };
  const macroOut = {
    id: CTL_OUT,
    type: OUTPUT,
    side: BOTTOM,
    theme: { portFillColor: theme.panel3, portBorderColor: theme.macro },
    edgeTheme: CONTROL_EDGE,
  };
  const nodes: GraphNode<NodeData>[] = [
    ...(song.macros ?? []).map(m => ({
      id: macroPath(m.id),
      position: at(macroPath(m.id)),
      size: { x: MACRO_W, y: MACRO_H },
      ports: [macroOut],
      deletable: true,
      data: { kind: 'macro' as const, title: macroName(m), detail: `${percent(m.value)} · sets ${m.to.length} value${m.to.length === 1 ? '' : 's'}`, colour: theme.macro },
    })),
    ...song.tracks.map((t, i) => ({
      id: t.id,
      position: at(t.id),
      size: { x: NODE_W, y: NODE_H },
      ports: [output, control],
      data: { kind: 'track' as const, title: t.name, detail: t.patch, sends: sendsOf(song, t.id), colour: trackColour(i) },
    })),
    ...Object.entries(song.nodes).map(([id, n]) => ({
      id,
      position: at(id),
      size: { x: NODE_W, y: NODE_H },
      ports: [input, output, control],
      deletable: true,
      data: { kind: n.type as NodeData['kind'], title: id, detail: describe(n), sends: sendsOf(song, id), colour: theme.teal },
    })),
    {
      id: 'master',
      position: at('master'),
      size: { x: NODE_W - 40, y: NODE_H },
      ports: [input, control],
      data: { kind: 'master' as const, title: 'Master', detail: formatDb(song.master?.gain ?? 1), colour: theme.accent },
    },
  ].map(n => ({ deletable: false, ...n, resizable: false }));
  const edges: GraphEdge<EdgeData>[] = song.edges.map(([from, to, gain]) => ({
    a: { nodeId: from, portId: 'out' },
    b: { nodeId: to, portId: 'in' },
    data: { gain: gain ?? 1 },
  }));
  const ids = new Set(nodes.map(n => n.id));
  for (const [macro, nodeId, targets] of controlEdges(song)) {
    if (!ids.has(nodeId)) continue;
    edges.push({ a: { nodeId: macroPath(macro), portId: CTL_OUT }, b: { nodeId, portId: CTL_IN }, data: { gain: 1, targets }, theme: CONTROL_EDGE });
  }
  return { nodes, edges };
}

/** One control edge per macro and node it sets values on: [macro id, node id, paths] */
function controlEdges(song: Song): [string, string, string[]][] {
  const edges: [string, string, string[]][] = [];
  for (const macro of song.macros ?? []) {
    const byNode = new Map<string, string[]>();
    for (const [path] of macro.to) {
      const node = targetNode(path);
      byNode.set(node, [...(byNode.get(node) ?? []), path]);
    }
    for (const [node, paths] of byNode) edges.push([macro.id, node, paths]);
  }
  return edges;
}

/** Which nodes and edges there are, to tell when the graph must be reloaded (other changes update it in place) */
function structureKey(song: Song): string {
  return JSON.stringify([
    song.tracks.map(t => t.id),
    Object.entries(song.nodes).map(([id, n]) => [id, n.type]),
    song.edges.map(([a, b]) => `${a}>${b}`),
    controlEdges(song).map(([m, n]) => `${m}~${n}`),
    (song.macros ?? []).map(m => m.id),
  ]);
}

/** A new connection's level: a send into a delay or reverb starts quiet */
function newEdgeGain(song: Song, to: string): number {
  const node = song.nodes[to];
  return node && SEND_FX.includes(node.type) && node.type !== 'bus' ? 0.25 : 1;
}

/**
 * The routing graph: tracks, effects and master as nodes, connections as
 * edges, and an inspector for the selected node. Add effects from the menu;
 * drag from an output to an input to connect; Ctrl+click a connection to
 * remove it; Delete removes the selected effect. The song is the truth:
 * the graph's own edits are cancelled and made as song edits instead, and
 * the graph follows the song.
 */
export function createRouting(store: Store, onError: (e: unknown) => void) {
  const canvas = el('canvas', { class: 'routing-canvas', attrs: { tabindex: '0' } });
  const inspector = createInspector(store);
  const addButton = el('button', { class: 'menu-button small', text: '+ Effect', title: 'Add an effect' });
  const addMenu = dropdown(addButton, () => addEntries(), onError);
  const macroButton = el('button', {
    class: 'menu-button small',
    text: '+ Macro',
    title: 'Add a macro: one knob that sets several values, each over its own range',
    on: { click: () => newMacro() },
  });
  const element = el(
    'div',
    { class: 'routing' },
    el(
      'div',
      { class: 'routing-main' },
      canvas,
      el('div', { class: 'routing-tools' }, addMenu, macroButton),
      el('div', { class: 'routing-help', text: 'Drag output → input to connect · drag a macro’s output to a node’s top input to set one of its values · Ctrl+click a connection to cut it · Delete removes an effect or macro · wheel zooms · Shift+drag pans' }),
    ),
    inspector.element,
  );

  // Delete removes the selected effect or macro (the graph's own Delete handling can miss a quick key press)
  canvas.addEventListener('keydown', e => {
    const id = store.view.node;
    if ((e.key === 'Delete' || e.key === 'Backspace') && id && (store.song.nodes[id] || macroIdOf(id) !== null)) {
      e.preventDefault();
      inspector.removeNode(id);
    }
  });
  // Where the pointer is, for the menu a new control edge opens
  let pointer = { x: 0, y: 0 };
  canvas.addEventListener('pointermove', e => (pointer = { x: e.clientX, y: e.clientY }));
  canvas.addEventListener('pointerup', e => (pointer = { x: e.clientX, y: e.clientY }));

  /** A new macro, placed in view; selected, so its inspector shows */
  function newMacro() {
    const song = store.song;
    const id = freeMacroId(song);
    const rect = canvas.getBoundingClientRect();
    const centre = builder?.screenToWorld({ x: rect.width / 2, y: 40 }) ?? { x: 0, y: -110 };
    const count = song.macros?.length ?? 0;
    const position: [number, number] = [Math.round(centre.x - MACRO_W / 2 + count * 24), Math.round(centre.y + count * 16)];
    store.edit('Add macro', s => setGraphPositions(addMacro(s, id, freeMacroName(s)), { [macroPath(id)]: position }));
    store.setView({ node: macroPath(id) });
  }

  /** The values on a node a macro could set: a menu, opened where a control edge was dropped */
  function pickTarget(macro: string, nodeId: string) {
    const song = store.song;
    const params = songParams(song).filter(p => targetNode(p.path) === nodeId && macroIdOf(p.path) === null);
    const entries: MenuEntry[] = [{ heading: `${macroName(song.macros!.find(m => m.id === macro)!)} sets ${nameOf(song, nodeId)}’s…` }];
    for (const p of params) {
      const lane = !!song.automation?.[p.path]?.length;
      entries.push({ label: p.label, disabled: lane, title: lane ? 'Automated: remove its lane first' : undefined, run: () => addToMacro(store, p.path, macro) });
    }
    if (params.length === 0) entries.push({ note: 'Nothing here can move while the song plays' });
    contextMenu(pointer.x, pointer.y, entries, onError);
  }

  /** The add menu: with a node selected that feeds master, new effects go in its path */
  function addEntries(): MenuEntry[] {
    const song = store.song;
    const node = store.view.node;
    const after = node && (song.nodes[node] || song.tracks.some(t => t.id === node)) ? node : null;
    const inserting = after && song.edges.some(([a, b]) => a === after && b === 'master');
    const entries: MenuEntry[] = [{ heading: inserting ? `Insert after ${nameOf(song, after)}` : after ? `Fed by ${nameOf(song, after)}` : 'Add, feeding master' }];
    for (const type of MENU_ORDER) entries.push({ label: FX_LABELS[type], run: () => add(type, after) });
    entries.push({ note: after ? 'Select nothing (click empty space) to add an effect on its own' : 'Select a track or effect first to put the new effect after it' });
    return entries;
  }

  function add(type: FxType, after: string | null) {
    if (!FX_TYPES.includes(type)) return;
    const song = store.song;
    const id = freeNodeId(song, type);
    const positions = { ...autoLayout(song), ...dawUi(song).graph };
    const from = after ? positions[after] : null;
    let position: [number, number];
    if (from) position = [from[0] + NODE_W + 50, from[1]];
    else {
      const rect = canvas.getBoundingClientRect();
      const centre = builder?.screenToWorld({ x: rect.width / 2, y: rect.height / 2 }) ?? { x: 0, y: 0 };
      position = [Math.round(centre.x - NODE_W / 2), Math.round(centre.y - NODE_H / 2)];
    }
    // Step down until it's clear of other nodes
    const ids = [...song.tracks.map(t => t.id), ...Object.keys(song.nodes), 'master'];
    const clash = ([x, y]: [number, number]) =>
      ids.some(other => {
        const p = positions[other];
        return p && Math.abs(p[0] - x) < NODE_W + 16 && Math.abs(p[1] - y) < NODE_H + 12;
      });
    for (let i = 0; i < 50 && clash(position); i++) position = [position[0], position[1] + NODE_H + 14];
    store.edit(`Add ${type}`, s => addFx(s, id, structuredClone(NEW_FX[type]), { after: after ?? undefined, position }));
    store.setView({ node: id });
  }
  let builder: GraphBuilder<NodeData, EdgeData> | null = null;
  let key = '';
  /** True while the graph is being changed from the song, so its events aren't edits */
  let applying = false;

  function create() {
    builder = new GraphBuilder<NodeData, EdgeData>(canvas, {
      gridSize: 28,
      showGrid: true,
      // Shift+drag pans, as in the other views (Space plays and stops)
      panKey: 'ShiftLeft',
      capabilities: { createNodes: false, createEdges: true, deleteNodes: true, deleteEdges: true, resizeNodes: false, moveNodes: true },
      canConnectPorts: ({ fromNode, fromPort, toNode, toPort }) => {
        const control = [fromPort.id, toPort.id];
        if (control.includes(CTL_OUT) || control.includes(CTL_IN)) {
          return control.includes(CTL_OUT) && control.includes(CTL_IN) ? { allowed: true } : { allowed: false, reason: 'A macro’s output goes to a node’s control input (on its top)' };
        }
        const problem = edgeProblem(store.song, fromNode.id, toNode.id);
        return problem ? { allowed: false, reason: problem } : { allowed: true };
      },
      camera: { minScale: 0.3, maxScale: 2 },
      theme: {
        backgroundColor: theme.bg,
        gridDotColor: 'rgba(255,255,255,0.05)',
        nodeFillColor: theme.panel2,
        nodeSelectedFillColor: theme.panel3,
        nodeBorderColor: theme.line,
        nodeHoveredBorderColor: '#4a5058',
        nodeBorderWidth: 1.5,
        nodeBorderRadius: 6,
        portRadius: 5,
        portFillColor: theme.panel3,
        portBorderColor: '#59606a',
        showPortLabel: false,
        edgeColor: 'rgba(87,182,169,0.45)',
        edgeHoveredColor: 'rgba(87,182,169,0.8)',
        edgeLineWidth: 2,
      },
      callbacks: {
        renderModes: { drawEdge: 'overlay' },
        drawNodeContent(ctx, { node, position, size }) {
          const data = node.data as NodeData | undefined;
          if (!data) return false;
          ctx.fillStyle = data.colour;
          ctx.fillRect(position.x, position.y + 6, 3, size.y - 12);
          ctx.textBaseline = 'top';
          ctx.fillStyle = theme.text;
          ctx.font = '600 12px Inter, "Segoe UI", system-ui, sans-serif';
          ctx.fillText(data.title, position.x + 12, position.y + 12, size.x - 24);
          ctx.fillStyle = theme.text2;
          ctx.font = theme.monoSmall;
          ctx.fillText(data.kind === 'track' ? `patch ${data.detail}` : data.kind === 'master' || data.kind === 'macro' ? data.detail : `${data.kind} · ${data.detail}`, position.x + 12, position.y + 30, size.x - 24);
          if (data.sends) {
            ctx.fillStyle = theme.teal;
            ctx.fillText(`→ ${data.sends}`, position.x + 12, position.y + 45, size.x - 24);
          }
        },
        // An edge's level shows while the pointer is over it
        drawEdge(ctx, { edge, from, to, hovered }) {
          const data = edge.data as EdgeData | undefined;
          if (!hovered) return;
          const text = data?.targets ? data.targets.map(p => p.slice(p.indexOf('.') + 1)).join(', ') : formatDb(data?.gain ?? 1);
          ctx.font = theme.monoSmall;
          const w = ctx.measureText(text).width + 8;
          const x = (from.x + to.x) / 2 - w / 2;
          const y = (from.y + to.y) / 2 - 8;
          ctx.fillStyle = theme.bg;
          ctx.fillRect(x, y, w, 16);
          ctx.fillStyle = data?.targets ? theme.macro : theme.teal;
          ctx.textBaseline = 'middle';
          ctx.fillText(text, x + 4, y + 8);
        },
      },
    });
    // A grab cursor while Shift (or the middle button) has the graph panning
    builder.on('toolChanged', ({ to }) => canvas.classList.toggle('panning', to === PAN));
    builder.on('nodeMoved', ({ nodeId, to }) => {
      if (applying) return;
      store.edit('Move node', s => setGraphPositions(s, { [nodeId]: [Math.round(to.x), Math.round(to.y)] }), { merge: `graph:${nodeId}` });
    });
    builder.on('nodeSelected', ({ nodeId }) => {
      if (applying) return;
      const track = nodeId && store.song.tracks.some(t => t.id === nodeId);
      store.setView(track ? { node: nodeId, selected: nodeId } : { node: nodeId });
    });
    // The graph's own changes are cancelled (returning false) and made as song edits
    /** A control edge's macro and node, if it is one */
    const controlEnds = (edge: GraphEdge<EdgeData>): [string, string] | null => {
      if (edge.a.portId === CTL_OUT) return [macroIdOf(edge.a.nodeId)!, edge.b.nodeId];
      if (edge.b.portId === CTL_OUT) return [macroIdOf(edge.b.nodeId)!, edge.a.nodeId];
      return null;
    };
    builder.on('edgeCreating', ({ edge }) => {
      if (applying) return true;
      const ends = controlEnds(edge);
      if (ends) {
        // Which value? Ask where it was dropped
        requestAnimationFrame(() => pickTarget(...ends));
        return false;
      }
      const [from, to] = edge.a.portId === 'out' ? [edge.a.nodeId, edge.b.nodeId] : [edge.b.nodeId, edge.a.nodeId];
      store.edit('Connect', s => addEdge(s, from, to, newEdgeGain(s, to)));
      return false;
    });
    builder.on('edgeRemoving', ({ edge }) => {
      if (applying) return true;
      const ends = controlEnds(edge);
      if (ends) {
        const [macro, nodeId] = ends;
        const owned = new Set(store.song.macros?.find(m => m.id === macro)?.to.map(t => t[0]));
        store.edit('Disconnect macro', s => withoutTargets(s, path => owned.has(path) && targetNode(path) === nodeId));
        return false;
      }
      const [from, to] = edge.a.portId === 'out' ? [edge.a.nodeId, edge.b.nodeId] : [edge.b.nodeId, edge.a.nodeId];
      store.edit('Disconnect', s => removeEdge(s, from, to));
      return false;
    });
    builder.on('nodeRemoving', ({ nodeId }) => {
      if (applying) return true;
      if (store.song.nodes[nodeId]) store.edit(`Remove ${nodeId}`, s => removeFx(s, nodeId));
      const macro = macroIdOf(nodeId);
      if (macro !== null) store.edit('Remove macro', s => removeMacro(s, macro));
      return false;
    });
    sync(true);
    fit();
  }

  /** Fit the graph once the canvas has its size: between 0.85 (still readable; pan for the rest) and 1:1 */
  function fit() {
    requestAnimationFrame(() => {
      if (!builder) return;
      builder.resize();
      builder.zoomToFit({ padding: 40, immediate: true });
      // The camera applies the fit on its next update; clamp after that
      requestAnimationFrame(() => builder?.setCameraZoom(Math.max(0.85, Math.min(1, builder.getCameraZoom()))));
    });
  }

  /** Bring the graph in line with the song */
  function sync(force = false) {
    if (!builder) return;
    const song = store.song;
    const next = structureKey(song);
    applying = true;
    try {
      if (force || next !== key) {
        key = next;
        builder.load(toGraph(song));
        if (store.view.node && builder.getNode(store.view.node)) builder.selectNode(store.view.node);
      } else {
        // Texts and levels
        const fresh = toGraph(song);
        for (const node of fresh.nodes) builder.setNodeData(node.id, node.data);
        for (const edge of fresh.edges) builder.setEdgeData(edge.a, edge.b, edge.data);
        // Positions only (undo of a move)
        const saved = dawUi(song).graph ?? {};
        const auto = autoLayout(song);
        for (const node of builder.getGraph().nodes) {
          const [x, y] = saved[node.id] ?? auto[node.id] ?? [0, 0];
          if (Math.round(node.position.x) !== x || Math.round(node.position.y) !== y) builder.moveNode(node.id, { x, y }, { immediate: true });
        }
      }
    } finally {
      applying = false;
    }
  }

  store.subscribe(changes => {
    if (!builder) return;
    if (changes.has('file')) {
      sync(true);
      fit();
    } else if (changes.has('song')) sync();
    else if (changes.has('view') && store.view.node !== (builder.getSelectedNodeId() ?? null)) {
      applying = true;
      try {
        builder.selectNode(store.view.node && builder.getNode(store.view.node) ? store.view.node : null);
      } finally {
        applying = false;
      }
    }
  });

  return {
    element,
    /** The dock tab was shown or hidden */
    setVisible(visible: boolean) {
      if (visible) inspector.render();
      if (visible && !builder) requestAnimationFrame(create);
      else if (visible) {
        builder?.start();
        builder?.resize();
      } else builder?.stop();
    },
    /** The graph canvas has keyboard focus and keeps this key (arrows and W/A/S/D move, Delete removes); Space still plays */
    owns(e: KeyboardEvent) {
      return e.target === canvas && e.code !== 'Space';
    },
  };
}
