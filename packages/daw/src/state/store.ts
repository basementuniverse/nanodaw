import type { Note, Song, Tick } from '@basementuniverse/song-runtime';
import { setTrackNotes, type NotesResult, type Selection } from './note-edits';
import type { Grid } from '../view/snap';

/** Editor state that isn't part of the song */
export interface View {
  /** The track shown in the piano roll */
  selected: string | null;
  solo: string[];
  /** Where playback starts, in ticks */
  cursor: Tick;
  /** The transport's loop range (not the song's own loop) */
  loop: [Tick, Tick] | null;
  looping: boolean;
  /** Scroll to keep the playhead in view */
  follow: boolean;
  dock: 'piano' | 'patch' | 'routing' | 'automation';
  /** Height of the bottom dock, in CSS pixels */
  dockHeight: number;
  /** Show other tracks' notes faintly in the piano roll */
  ghosts: boolean;
  /** Selected notes in the piano roll (tuples of the selected track's notes). Not saved with the session */
  notes: Selection;
  /** The piano roll's snap grid */
  grid: Grid;
  /** The piano roll's pencil: drag in empty space draws a note, click a note deletes it */
  draw: boolean;
  /** The automation lane in focus (a param path) */
  lane: string | null;
  /** The node shown in the routing inspector */
  node: string | null;
}

export interface FileInfo {
  name: string;
  handle?: FileSystemFileHandle;
}

export type Change = 'song' | 'view' | 'file' | 'history';
export type Listener = (changes: ReadonlySet<Change>, store: Store) => void;

interface Step {
  song: Song;
  label: string;
  /** The note selection that goes with the song, so undo brings it back */
  notes: Selection;
}

/** Is `id` a node of the routing graph: a track, an effect, master or a macro? */
function nodeExists(song: Song, id: string): boolean {
  if (id === 'master' || song.nodes[id] || song.tracks.some(t => t.id === id)) return true;
  return id.startsWith('macro.') && !!song.macros?.some(m => `macro.${m.id}` === id);
}

/** Edits within this long of each other, with the same merge key, are one undo step */
const MERGE_WINDOW = 1500;
const MAX_UNDO = 300;

export const DEFAULT_VIEW: View = {
  selected: null,
  solo: [],
  cursor: 0,
  loop: null,
  looping: false,
  follow: true,
  dock: 'piano',
  dockHeight: 320,
  ghosts: true,
  notes: new Set(),
  grid: 'auto',
  draw: false,
  lane: null,
  node: null,
};

/**
 * The document (a song), the editor's view state, and undo history. Every
 * change to the song goes through `edit`, which takes a function from the
 * old song to a new one. Songs are never changed in place: unchanged parts
 * are shared, so undo steps are cheap and "did this change?" is `!==`.
 */
export class Store {
  public song: Song;
  public view: View;
  public file: FileInfo | null = null;
  /** The song has changes since it was opened or saved */
  public dirty = false;
  private past: Step[] = [];
  private future: Step[] = [];
  private mergeKey: string | null = null;
  private mergeHeld = false;
  private mergeTime = 0;
  private listeners = new Set<Listener>();
  private pending = new Set<Change>();

  public constructor(song: Song, view: Partial<View> = {}) {
    this.song = song;
    this.view = { ...DEFAULT_VIEW, ...view };
  }

  public subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Change the song. `merge`: consecutive edits with the same key (a fader
   * drag) become one undo step, until `seal` or a pause. With `gesture`,
   * only `seal` ends the step (a note drag, however long it takes).
   */
  public edit(label: string, recipe: (song: Song) => Song, options: { merge?: string; gesture?: boolean } = {}) {
    const next = recipe(this.song);
    if (next === this.song) return;
    const now = performance.now();
    const merging =
      options.merge !== undefined && options.merge === this.mergeKey && (this.mergeHeld || now - this.mergeTime < MERGE_WINDOW);
    if (!merging) {
      this.past.push({ song: this.song, label, notes: this.view.notes });
      if (this.past.length > MAX_UNDO) this.past.shift();
    }
    this.future = [];
    this.mergeKey = options.merge ?? null;
    this.mergeHeld = !!options.gesture;
    this.mergeTime = now;
    this.song = next;
    this.dirty = true;
    this.emit('song', 'history', ...(this.fixView() ? (['view'] as const) : []));
  }

  /**
   * Edit the notes of one track. `change` gets the track's notes and the
   * selection and returns new ones (or null for no change); the result's
   * selection becomes the view's.
   */
  public editNotes(
    label: string,
    trackId: string,
    change: (notes: Note[], selected: Selection) => NotesResult | null,
    options: { merge?: string; gesture?: boolean } = {},
  ) {
    let selected: Selection | null = null;
    this.edit(
      label,
      song => {
        const track = song.tracks.find(t => t.id === trackId);
        const result = track && change(track.notes, this.view.notes);
        if (!result) return song;
        selected = result.selected;
        return result.notes === track.notes ? song : setTrackNotes(song, trackId, result.notes);
      },
      options,
    );
    if (selected) this.setView({ notes: selected });
  }

  /** End a run of merged edits (call on pointer up) */
  public seal() {
    this.mergeKey = null;
    this.mergeHeld = false;
  }

  public get undoLabel(): string | null {
    return this.past.at(-1)?.label ?? null;
  }

  public get redoLabel(): string | null {
    return this.future.at(-1)?.label ?? null;
  }

  public undo() {
    const step = this.past.pop();
    if (!step) return;
    this.future.push({ song: this.song, label: step.label, notes: this.view.notes });
    this.song = step.song;
    this.view = { ...this.view, notes: step.notes };
    this.afterHistory();
  }

  public redo() {
    const step = this.future.pop();
    if (!step) return;
    this.past.push({ song: this.song, label: step.label, notes: this.view.notes });
    this.song = step.song;
    this.view = { ...this.view, notes: step.notes };
    this.afterHistory();
  }

  private afterHistory() {
    this.seal();
    this.dirty = true;
    this.fixView();
    this.emit('song', 'history', 'view');
  }

  /** Replace the song (open a file); clears undo history */
  public load(song: Song, file: FileInfo | null, view: Partial<View> = {}) {
    this.song = song;
    this.file = file;
    this.dirty = false;
    this.past = [];
    this.future = [];
    this.seal();
    this.view = { ...DEFAULT_VIEW, dockHeight: this.view.dockHeight, ...view, notes: new Set() };
    this.fixView();
    this.emit('song', 'view', 'file', 'history');
  }

  /** The song was saved */
  public saved(file: FileInfo) {
    this.file = file;
    this.dirty = false;
    this.emit('file');
  }

  public setView(patch: Partial<View>) {
    let changed = false;
    for (const key of Object.keys(patch) as (keyof View)[]) {
      if (this.view[key] !== patch[key]) changed = true;
    }
    if (!changed) return;
    // Another track's notes can't stay selected
    const notes = patch.selected !== undefined && patch.selected !== this.view.selected && !patch.notes ? new Set<Note>() : (patch.notes ?? this.view.notes);
    this.view = { ...this.view, ...patch, notes };
    this.emit('view');
  }

  /** Keep the view pointing at things that exist; true if it changed */
  private fixView(): boolean {
    const ids = new Set(this.song.tracks.map(t => t.id));
    const selected = this.view.selected !== null && ids.has(this.view.selected) ? this.view.selected : (this.song.tracks[0]?.id ?? null);
    const solo = this.view.solo.filter(id => ids.has(id));
    // The routing inspector's node goes when it does (else a new effect would be added "after" it)
    const node = this.view.node !== null && nodeExists(this.song, this.view.node) ? this.view.node : null;
    if (selected !== this.view.selected || solo.length !== this.view.solo.length || node !== this.view.node) {
      this.view = { ...this.view, selected, solo, node };
      return true;
    }
    return false;
  }

  /** Listeners hear about changes once per task, however many happen */
  private emit(...changes: Change[]) {
    const first = this.pending.size === 0;
    for (const c of changes) this.pending.add(c);
    if (!first) return;
    queueMicrotask(() => this.flush());
  }

  /** Deliver pending changes now (tests, and before a redraw that can't wait) */
  public flush() {
    if (!this.pending.size) return;
    const changes = new Set(this.pending);
    this.pending.clear();
    for (const l of this.listeners) l(changes, this);
  }
}
