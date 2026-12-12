import GraphBuilder, { type Edge as GraphEdge, type Graph, type Node as GraphNode, type PortSide, type PortType } from '@basementuniverse/graph-builder';
import type { FxNode, Song } from '@basementuniverse/song-runtime';
import { dawUi, setGraphPositions } from '../state/edits';
import type { Store } from '../state/store';
import { autoLayout } from '../view/layout';
import { trackColour } from '../view/time-view';
import { formatDb } from './controls';
import { el } from './dom';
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

function describe(node: FxNode): string {
  switch (node.type) {
    case 'delay':
      return `${node.time} · feedback ${node.feedback}${node.pingPong ? ' · ping-pong' : ''}`;
    case 'reverb':
      return `${node.decay} s · size ${node.size ?? 0.5}`;
    case 'chorus':
      return `${node.rate} Hz · ${node.depth} ms`;
    default:
      return 'bus';
  }
}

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
      data: { kind: n.type as NodeData['kind'], title: id, detail: describe(n), sends: sendsOf(song, id), colour: theme.teal },
    })),
    {
      id: 'master',
      position: at('master'),
      size: { x: NODE_W - 40, y: NODE_H },
      ports: [input],
      data: { kind: 'master' as const, title: 'Master', detail: formatDb(song.master?.gain ?? 1), colour: theme.accent },
    },
  ].map(n => ({ ...n, resizable: false, deletable: false }));
  const edges: GraphEdge<EdgeData>[] = song.edges.map(([from, to, gain]) => ({
    a: { nodeId: from, portId: 'out' },
    b: { nodeId: to, portId: 'in' },
    data: { gain: gain ?? 1 },
  }));
  return { nodes, edges };
}

/** Everything the graph shows except positions, to tell when it must be reloaded */
function structureKey(song: Song): string {
  return JSON.stringify([song.tracks.map(t => [t.id, t.name, t.patch]), song.nodes, song.edges, song.master?.gain]);
}

/**
 * The routing graph: tracks, effects and master as nodes, sends as edges.
 * Read-only for now except that nodes can be moved (adding effects and
 * changing routing is phase 6). Clicking a track selects it.
 */
export function createRouting(store: Store) {
  const canvas = el('canvas', { class: 'routing-canvas', attrs: { tabindex: '0' } });
  const element = el(
    'div',
    { class: 'routing' },
    canvas,
    el('div', { class: 'routing-help', text: 'Drag nodes to arrange them · wheel zooms · drag empty space or hold Space to pan' }),
  );
  let builder: GraphBuilder<NodeData, EdgeData> | null = null;
  let key = '';
  /** True while the graph is being changed from the song, so its events aren't edits */
  let applying = false;

  function create() {
    builder = new GraphBuilder<NodeData, EdgeData>(canvas, {
      gridSize: 28,
      showGrid: true,
      capabilities: { createNodes: false, createEdges: false, deleteNodes: false, deleteEdges: false, resizeNodes: false, moveNodes: true },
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
      if (nodeId && store.song.tracks.some(t => t.id === nodeId)) store.setView({ selected: nodeId });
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
      } else {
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
  });

  return {
    element,
    /** The dock tab was shown or hidden */
    setVisible(visible: boolean) {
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
