import type { Store } from '../state/store';
import { tidy } from '../view/format';
import { paramInfo } from '../view/params';

// MIDI learn: a controller's knobs (CC messages) drive the song's values.
// Right-click a knob, choose MIDI learn, then move a knob on the
// controller. CC numbers differ between Launchkey models and modes, so
// nothing is hard-coded. Mappings belong to the controller, not the song,
// so they're kept in this browser (by param path, which is the same for
// a song's tracks and effects however often it's opened).

const STORAGE_KEY = 'nanodaw.midi-map';

/** "0:21" is channel 1, CC 21 */
type CcKey = string;

export function ccName(key: CcKey): string {
  const [channel, cc] = key.split(':').map(Number);
  return `CC ${cc}${channel ? ` (ch ${channel + 1})` : ''}`;
}

export class MidiLearn {
  /** The param waiting for a CC, if any */
  public learning: string | null = null;
  private map = new Map<CcKey, string>();
  private listeners = new Set<() => void>();
  /** CC values waiting for the next frame, by param path: a knob sends many per second */
  private pending = new Map<string, number>();
  private frame = 0;
  /** While recording: takes a knob's value into an automation lane instead (true if it did) */
  public record: ((path: string, value: number) => boolean) | null = null;
  /** The last CC that arrived, for the status readout */
  public last: { key: CcKey; value: number; path: string | null } | null = null;

  public constructor(private readonly store: Store) {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}') as Record<string, string>;
      for (const [key, path] of Object.entries(saved)) if (typeof path === 'string') this.map.set(key, path);
    } catch {
      // A broken entry: start empty
    }
  }

  public onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed() {
    for (const l of this.listeners) l();
  }

  private save() {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(this.map)));
  }

  /** Wait for the next CC, and map it to this param */
  public learn(path: string | null) {
    this.learning = path;
    this.changed();
  }

  /** The CC mapped to a param, if any */
  public mappingFor(path: string): CcKey | null {
    for (const [key, p] of this.map) if (p === path) return key;
    return null;
  }

  public forget(path: string) {
    for (const [key, p] of [...this.map]) if (p === path) this.map.delete(key);
    this.save();
    this.changed();
  }

  /** Forget every mapping */
  public clear() {
    this.map.clear();
    this.learning = null;
    this.save();
    this.changed();
  }

  public get mappings(): [CcKey, string][] {
    return [...this.map];
  }

  /** A CC message arrived */
  public control(channel: number, cc: number, value: number) {
    const key = `${channel}:${cc}`;
    if (this.learning) {
      // One CC per param, and one param per CC
      for (const [k, p] of [...this.map]) if (p === this.learning) this.map.delete(k);
      this.map.set(key, this.learning);
      this.learning = null;
      this.save();
    }
    const path = this.map.get(key) ?? null;
    this.last = { key, value, path };
    if (path) {
      this.pending.set(path, value);
      if (!this.frame) this.frame = requestAnimationFrame(() => this.apply());
    }
    this.changed();
  }

  private apply() {
    this.frame = 0;
    for (const [path, value] of this.pending) {
      const info = paramInfo(this.store.song, path);
      if (!info) continue;
      let v = info.scale.toValue(value / 127);
      v = info.step ? Math.round(v / info.step) * info.step : tidy(v);
      if (this.record?.(path, v)) continue;
      this.store.edit(`${info.label} (MIDI)`, s => info.write(s, v), { merge: `cc:${path}` });
    }
    this.pending.clear();
  }
}
