import GraphBuilder, { type Edge as GraphEdge, type Graph, type Node as GraphNode, type PortSide, type PortType } from '@basementuniverse/graph-builder';
import { FX_TYPES, type FxNode, type FxType, type Song } from '@basementuniverse/song-runtime';
import { dawUi, setGraphPositions } from '../state/edits';
import { addEdge, addFx, edgeProblem, freeNodeId, NEW_FX, removeEdge, removeFx, SEND_FX } from '../state/fx-edits';
import type { Store } from '../state/store';
import { hertz } from '../view/format';
import { autoLayout } from '../view/layout';
import { nameOf } from '../view/params';
import { trackColour } from '../view/time-view';
import { formatDb } from './controls';
import { el } from './dom';
import { createInspector } from './inspector';
import { dropdown, type MenuEntry } from './menu';
import { theme } from './theme';

interface NodeData {
  kind: 'track' | 'master' | FxNode['type'];
  title: string;
  detail: string;
  /** A track's sends, such as "reverb −8 · delay −14" */
  sends?: string;
  colour: string;
}
interface EdgeData {
  gain: number;
}

// graph-builder 1.7's ESM build exports only the GraphBuilder class, not its
// enums, so use their (string) values
const INPUT = 'input' as PortType;
const OUTPUT = 'output' as PortType;
const LEFT = 'left' as PortSide;
const RIGHT = 'right' as PortSide;

const NODE_W = 184;
const NODE_H = 62;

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
    case 'eq':
      return [node.low, node.mid, node.high].map(v => `${(v ?? 0) > 0 ? '+' : ''}${(v ?? 0).toFixed(0)}`).join(' / ') + ' dB';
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
  eq: 'EQ (3-band)',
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
  const nodes: GraphNode<NodeData>[] = [
    ...song.tracks.map((t, i) => ({
      id: t.id,
      position: at(t.id),
      size: { x: NODE_W, y: NODE_H },
      ports: [output],
      data: { kind: 'track' as const, title: t.name, detail: t.patch, sends: sendsOf(song, t.id), colour: trackColour(i) },
    })),
    ...Object.entries(song.nodes).map(([id, n]) => ({
      id,
      position: at(id),
      size: { x: NODE_W, y: NODE_H },
      ports: [input, output],
      deletable: true,
      data: { kind: n.type as NodeData['kind'], title: id, detail: describe(n), sends: sendsOf(song, id), colour: theme.teal },
    })),
    {
      id: 'master',
      position: at('master'),
      size: { x: NODE_W - 40, y: NODE_H },
      ports: [input],
      data: { kind: 'master' as const, title: 'Master', detail: formatDb(song.master?.gain ?? 1), colour: theme.accent },
    },
  ].map(n => ({ deletable: false, ...n, resizable: false }));
  const edges: GraphEdge<EdgeData>[] = song.edges.map(([from, to, gain]) => ({
    a: { nodeId: from, portId: 'out' },
    b: { nodeId: to, portId: 'in' },
    data: { gain: gain ?? 1 },
  }));
  return { nodes, edges };
}

/** Which nodes and edges there are, to tell when the graph must be reloaded (other changes update it in place) */
function structureKey(song: Song): string {
  return JSON.stringify([song.tracks.map(t => t.id), Object.entries(song.nodes).map(([id, n]) => [id, n.type]), song.edges.map(([a, b]) => `${a}>${b}`)]);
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
  const element = el(
    'div',
    { class: 'routing' },
    el(
      'div',
      { class: 'routing-main' },
      canvas,
      el('div', { class: 'routing-tools' }, addMenu),
      el('div', { class: 'routing-help', text: 'Drag output → input to connect · Ctrl+click a connection to cut it · Delete removes an effect · wheel zooms · drag space to pan' }),
    ),
    inspector.element,
  );

  // Delete removes the selected effect (the graph's own Delete handling can miss a quick key press)
  canvas.addEventListener('keydown', e => {
    const id = store.view.node;
    if ((e.key === 'Delete' || e.key === 'Backspace') && id && store.song.nodes[id]) {
      e.preventDefault();
      inspector.removeNode(id);
    }
  });

  /** The add menu: with a node selected that feeds master, new effects go in its path */
  function addEntries(): MenuEntry[] {
    const song = store.song;
    const after = store.view.node && store.view.node !== 'master' ? store.view.node : null;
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
      capabilities: { createNodes: false, createEdges: true, deleteNodes: true, deleteEdges: true, resizeNodes: false, moveNodes: true },
      canConnectPorts: ({ fromNode, toNode }) => {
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
          ctx.fillText(data.kind === 'track' ? `patch ${data.detail}` : data.kind === 'master' ? data.detail : `${data.kind} · ${data.detail}`, position.x + 12, position.y + 30, size.x - 24);
          if (data.sends) {
            ctx.fillStyle = theme.teal;
            ctx.fillText(`→ ${data.sends}`, position.x + 12, position.y + 45, size.x - 24);
          }
        },
        // An edge's level shows while the pointer is over it
        drawEdge(ctx, { edge, from, to, hovered }) {
          const gain = (edge.data as EdgeData | undefined)?.gain ?? 1;
          if (!hovered) return;
          const text = formatDb(gain);
          ctx.font = theme.monoSmall;
          const w = ctx.measureText(text).width + 8;
          const x = (from.x + to.x) / 2 - w / 2;
          const y = (from.y + to.y) / 2 - 8;
          ctx.fillStyle = theme.bg;
          ctx.fillRect(x, y, w, 16);
          ctx.fillStyle = theme.teal;
          ctx.textBaseline = 'middle';
          ctx.fillText(text, x + 4, y + 8);
        },
      },
    });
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
    builder.on('edgeCreating', ({ edge }) => {
      if (applying) return true;
      const [from, to] = edge.a.portId === 'out' ? [edge.a.nodeId, edge.b.nodeId] : [edge.b.nodeId, edge.a.nodeId];
      store.edit('Connect', s => addEdge(s, from, to, newEdgeGain(s, to)));
      return false;
    });
    builder.on('edgeRemoving', ({ edge }) => {
      if (applying) return true;
      const [from, to] = edge.a.portId === 'out' ? [edge.a.nodeId, edge.b.nodeId] : [edge.b.nodeId, edge.a.nodeId];
      store.edit('Disconnect', s => removeEdge(s, from, to));
      return false;
    });
    builder.on('nodeRemoving', ({ nodeId }) => {
      if (applying) return true;
      if (store.song.nodes[nodeId]) store.edit(`Remove ${nodeId}`, s => removeFx(s, nodeId));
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
    /** Graph canvas has keyboard focus (its own keys: Space pans, arrows move) */
    owns(target: EventTarget | null) {
      return target === canvas;
    },
  };
}
