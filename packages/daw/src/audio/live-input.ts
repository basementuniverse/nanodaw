import type { Store } from '../state/store';
import type { Engine } from './engine';

// Playing the selected track live: from the computer keyboard (two rows,
// like a piano: A is C, W is C♯...) and from MIDI keyboards over Web MIDI.
// A note goes to the track that was selected when it started, so changing
// track while holding a key doesn't leave it stuck.

/** KeyboardEvent.code → semitones above the keyboard's C */
const KEY_CODES: Record<string, number> = {
  KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11,
  KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16, Quote: 17,
};

/** C and V step through these */
const VELOCITIES = [20, 40, 60, 80, 100, 127];

/** Ports that carry a controller's DAW-control messages rather than its keys */
const CONTROL_PORT = /incontro|\bdaw\b/i;

export type MidiState = 'off' | 'asking' | 'on' | 'denied' | 'unsupported';

export class LiveInput {
  /** The computer keyboard plays notes (and its letter shortcuts are off) */
  public keyboard = false;
  /** MIDI note of the A key */
  public base = 60;
  public velocity = 100;
  public midi: MidiState = 'off';
  /** Names of the connected MIDI inputs */
  public devices: string[] = [];
  /** What each held source (a key code, or a MIDI port and note) is playing */
  private held = new Map<string, { track: string; key: number }>();
  private access: MIDIAccess | null = null;
  private listeners = new Set<() => void>();
  /** Control changes (knobs, faders) go here: MIDI learn */
  public onControl: ((channel: number, cc: number, value: number) => void) | null = null;
  /**
   * Every note played, as it starts (velocity > 0) and ends (velocity 0):
   * recording. `time` is when it was played (a performance.now() time).
   */
  public onNote: ((track: string, key: number, velocity: number, time: number) => void) | null = null;

  public constructor(
    private readonly store: Store,
    private readonly engine: Engine,
  ) {
    // Letting go of everything when the window loses focus: key-ups go elsewhere
    window.addEventListener('blur', () => this.releaseAll(k => !k.startsWith('midi:')));
  }

  public onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed() {
    for (const l of this.listeners) l();
  }

  public noteOn(source: string, key: number, velocity: number, time = performance.now()) {
    const track = this.store.view.selected;
    if (!track || key < 0 || key > 127) return;
    this.noteOff(source, time);
    this.held.set(source, { track, key });
    this.engine.liveOn(track, key, velocity, time);
    this.onNote?.(track, key, velocity, time);
  }

  public noteOff(source: string, time = performance.now()) {
    const note = this.held.get(source);
    if (!note) return;
    this.held.delete(source);
    this.engine.liveOff(note.track, note.key);
    this.onNote?.(note.track, note.key, 0, time);
  }

  public releaseAll(which: (source: string) => boolean = () => true) {
    for (const source of [...this.held.keys()]) if (which(source)) this.noteOff(source);
  }

  // ---- computer keyboard ----------------------------------------------------------

  public setKeyboard(on: boolean) {
    if (on === this.keyboard) return;
    this.keyboard = on;
    if (!on) this.releaseAll(k => k.startsWith('key:'));
    this.changed();
  }

  /** Handle a key down; true if it was a note or a keyboard control */
  public keyDown(e: KeyboardEvent): boolean {
    if (!this.keyboard || e.ctrlKey || e.metaKey || e.altKey) return false;
    const semis = KEY_CODES[e.code];
    if (semis !== undefined) {
      if (!e.repeat) this.noteOn(`key:${e.code}`, this.base + semis, this.velocity, e.timeStamp);
      return true;
    }
    const step = { KeyZ: -12, KeyX: 12 }[e.code];
    if (step) {
      this.base = Math.max(12, Math.min(108, this.base + step));
      this.changed();
      return true;
    }
    const vel = { KeyC: -1, KeyV: 1 }[e.code];
    if (vel) {
      const i = VELOCITIES.findIndex(v => v >= this.velocity);
      this.velocity = VELOCITIES[Math.max(0, Math.min(VELOCITIES.length - 1, (i < 0 ? VELOCITIES.length - 1 : i) + vel))];
      this.changed();
      return true;
    }
    return false;
  }

  public keyUp(e: KeyboardEvent) {
    if (KEY_CODES[e.code] !== undefined) this.noteOff(`key:${e.code}`, e.timeStamp);
  }

  // ---- MIDI ---------------------------------------------------------------------------

  /**
   * Connect to MIDI inputs. With `ask` false, only if permission was given
   * before (so opening the DAW doesn't prompt); with `ask`, Chrome may ask.
   */
  public async connectMidi(ask: boolean) {
    if (this.access) return;
    if (!navigator.requestMIDIAccess) {
      this.midi = 'unsupported';
      this.changed();
      return;
    }
    if (!ask) {
      const permission = await navigator.permissions.query({ name: 'midi' as PermissionName }).catch(() => null);
      if (permission?.state !== 'granted') return;
    }
    this.midi = 'asking';
    this.changed();
    try {
      this.access = await navigator.requestMIDIAccess();
    } catch {
      this.midi = 'denied';
      this.changed();
      return;
    }
    this.midi = 'on';
    this.access.onstatechange = () => this.attach();
    this.attach();
  }

  private attach() {
    if (!this.access) return;
    const devices: string[] = [];
    for (const input of this.access.inputs.values()) {
      if (input.state !== 'connected' || CONTROL_PORT.test(input.name ?? '')) {
        input.onmidimessage = null;
        continue;
      }
      devices.push(input.name ?? 'MIDI input');
      input.onmidimessage = e => this.message(input.id, e.data, e.timeStamp);
    }
    // Notes from a device that went away would hang
    const live = new Set([...this.access.inputs.values()].filter(i => i.state === 'connected').map(i => i.id));
    this.releaseAll(k => k.startsWith('midi:') && !live.has(k.split(':')[1]));
    this.devices = devices;
    this.changed();
  }

  private message(port: string, data: Uint8Array | null, time: number) {
    if (!data || data.length < 2) return;
    const kind = data[0] & 0xf0;
    const channel = data[0] & 0x0f;
    const source = `midi:${port}:${channel}:${data[1]}`;
    if (kind === 0x90 && data[2] > 0) this.noteOn(source, data[1], data[2], time);
    else if (kind === 0x80 || kind === 0x90) this.noteOff(source, time);
    else if (kind === 0xb0 && (data[1] === 123 || data[1] === 120)) this.releaseAll(k => k.startsWith(`midi:${port}:`));
    else if (kind === 0xb0 && data.length > 2) this.onControl?.(channel, data[1], data[2]);
  }
}
