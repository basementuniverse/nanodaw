import type { AutoPoint, Edge, FxNode, FxType, Song } from '@basementuniverse/song-runtime';
import { setGraphPositions, setIn } from './edits';
import { withoutTargets } from './macro-edits';

// Pure edits to effects, routing and automation.

/** What a new effect starts as: subtle, and in keeping with the house style */
export const NEW_FX: Record<FxType, FxNode> = {
  bus: { type: 'bus' },
  delay: { type: 'delay', time: '1/8.', feedback: 0.35, pingPong: true, tone: 3000, lowCut: 150, mix: 1 },
  reverb: { type: 'reverb', decay: 3, size: 0.7, damping: 0.5, preDelay: 0.02, lowCut: 120, mix: 1 },
  chorus: { type: 'chorus', rate: 0.6, depth: 3, mix: 0.5 },
  filter: { type: 'filter', mode: 'lowpass', slope: 24, cutoff: 1200, resonance: 1 },
  eq: { type: 'eq', low: 0, mid: 0, high: 0 },
  drive: { type: 'drive', drive: 3, tone: 9000, level: 0.7 },
  compressor: { type: 'compressor', threshold: -24, ratio: 3, attack: 0.01, release: 0.25 },
  phaser: { type: 'phaser', rate: 0.3, depth: 0.6, feedback: 0.3, mix: 0.5 },
};

/** Effects that are usually sends (fed by several tracks, wet only) rather than inserts */
export const SEND_FX: FxType[] = ['delay', 'reverb', 'bus'];

/** "filter", "filter2", ...: a node id not used yet (by a node or a track) */
export function freeNodeId(song: Song, base: string): string {
  const taken = (id: string) => id === 'master' || !!song.nodes[id] || song.tracks.some(t => t.id === id);
  if (!taken(base)) return base;
  for (let i = 2; ; i++) if (!taken(`${base}${i}`)) return `${base}${i}`;
}

/** Change one live value of an effect, such as "mix" or "wow.rate" */
export function setFxValue(song: Song, id: string, name: string, value: unknown): Song {
  if (!song.nodes[id]) return song;
  return setIn(song, ['nodes', id, ...name.split('.')], value);
}

/** Replace an effect's settings (its type stays) */
export function updateFx(song: Song, id: string, patch: Partial<FxNode>): Song {
  const node = song.nodes[id];
  if (!node) return song;
  const next = { ...node, ...patch } as Record<string, unknown>;
  for (const key of Object.keys(patch)) if (next[key] === undefined) delete next[key];
  return { ...song, nodes: { ...song.nodes, [id]: next as unknown as FxNode } };
}

const edgeIndex = (song: Song, from: string, to: string) => song.edges.findIndex(([a, b]) => a === from && b === to);

export function setEdgeGain(song: Song, from: string, to: string, gain: number): Song {
  const i = edgeIndex(song, from, to);
  if (i < 0 || (song.edges[i][2] ?? 1) === gain) return song;
  const edges = song.edges.slice();
  edges[i] = gain === 1 ? [from, to] : [from, to, gain];
  return { ...song, edges };
}

/** Would an edge from `from` to `to` make a loop (or is it otherwise not allowed)? Null if it's fine */
export function edgeProblem(song: Song, from: string, to: string): string | null {
  if (from === to) return 'An effect can’t feed itself';
  if (from === 'master') return 'Master is the end of the chain';
  if (!song.nodes[from] && !song.tracks.some(t => t.id === from)) return `There’s no ${from}`;
  if (song.tracks.some(t => t.id === to)) return 'Tracks have no input';
  if (to !== 'master' && !song.nodes[to]) return `There’s no ${to}`;
  if (edgeIndex(song, from, to) >= 0) return 'They’re already connected';
  // A loop: `from` is reachable from `to`
  const seen = new Set<string>();
  const stack = [to];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === from) return 'That would make a feedback loop';
    if (seen.has(id)) continue;
    seen.add(id);
    for (const [a, b] of song.edges) if (a === id) stack.push(b);
  }
  return null;
}

export function addEdge(song: Song, from: string, to: string, gain = 1): Song {
  if (edgeProblem(song, from, to)) return song;
  const edge: Edge = gain === 1 ? [from, to] : [from, to, gain];
  return { ...song, edges: [...song.edges, edge] };
}

export function removeEdge(song: Song, from: string, to: string): Song {
  const i = edgeIndex(song, from, to);
  if (i < 0) return song;
  const gone = (path: string) => path === `${from}>${to}`;
  return withoutTargets(withoutAutomation({ ...song, edges: song.edges.filter((_, j) => j !== i) }, gone), gone);
}

/**
 * Add an effect. With `after`, it goes into that node's path to master (an
 * insert: after → effect → master, replacing after → master); otherwise it
 * feeds master, waiting to be connected.
 */
export function addFx(song: Song, id: string, node: FxNode, options: { after?: string; position?: [number, number] } = {}): Song {
  let next: Song = { ...song, nodes: { ...song.nodes, [id]: node } };
  const after = options.after;
  const direct = after ? edgeIndex(next, after, 'master') : -1;
  if (after && direct >= 0) {
    const gain = next.edges[direct][2];
    const edges = next.edges.slice();
    edges.splice(direct, 1, [after, id], gain === undefined ? [id, 'master'] : [id, 'master', gain]);
    next = { ...next, edges };
  } else {
    if (after) next = addEdge(next, after, id);
    next = addEdge(next, id, 'master');
  }
  return options.position ? setGraphPositions(next, { [id]: options.position }) : next;
}

/**
 * Remove an effect. Whatever fed it is connected to whatever it fed, so
 * taking out an insert doesn't silence the track (levels multiply). Its
 * automation goes with it.
 */
export function removeFx(song: Song, id: string): Song {
  if (!song.nodes[id]) return song;
  const nodes = { ...song.nodes };
  delete nodes[id];
  const inputs = song.edges.filter(([, to]) => to === id);
  const outputs = song.edges.filter(([from]) => from === id);
  let next: Song = { ...song, nodes, edges: song.edges.filter(([a, b]) => a !== id && b !== id) };
  for (const [from, , g1] of inputs) {
    for (const [, to, g2] of outputs) {
      if (!edgeProblem(next, from, to)) next = addEdge(next, from, to, Math.round((g1 ?? 1) * (g2 ?? 1) * 10000) / 10000);
    }
  }
  const gone = (path: string) => path.startsWith(`${id}.`) || path.startsWith(`${id}>`) || path.endsWith(`>${id}`);
  next = withoutTargets(withoutAutomation(next, gone), gone);
  const ui = next.ui as { graph?: Record<string, unknown> } | undefined;
  if (ui?.graph?.[id]) {
    const graph = { ...ui.graph };
    delete graph[id];
    next = { ...next, ui: { ...ui, graph } };
  }
  return next;
}

// ---- automation ---------------------------------------------------------------------------

function withoutAutomation(song: Song, drop: (path: string) => boolean): Song {
  if (!song.automation || !Object.keys(song.automation).some(drop)) return song;
  const automation = Object.fromEntries(Object.entries(song.automation).filter(([path]) => !drop(path)));
  const next = { ...song, automation };
  if (!Object.keys(automation).length) delete (next as Partial<Song>).automation;
  return next;
}

/** Set a lane's points (sorted by tick); an empty list removes the lane */
export function setLane(song: Song, path: string, points: AutoPoint[]): Song {
  if (!points.length) return withoutAutomation(song, p => p === path);
  const sorted = points.slice().sort((a, b) => a[0] - b[0]);
  return { ...song, automation: { ...song.automation, [path]: sorted } };
}
