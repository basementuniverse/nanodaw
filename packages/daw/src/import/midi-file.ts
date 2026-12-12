// A Standard MIDI File reader: just what importing needs. It reads every
// track, and turns note on/off pairs (with the sustain pedal applied) into
// notes, alongside tempo, meter, names, programs, volume and pan.

export interface MidiNote {
  tick: number;
  length: number;
  key: number;
  velocity: number;
  channel: number;
}

export interface MidiTrack {
  /** The track's name (meta event 3), if it has one */
  name: string;
  /** Instrument name (meta event 4), if any */
  instrument: string;
  notes: MidiNote[];
  /** The first program change per channel */
  programs: Map<number, number>;
  /** The first volume (CC 7) and pan (CC 10) per channel, 0 to 127 */
  volumes: Map<number, number>;
  pans: Map<number, number>;
}

export interface MidiFile {
  format: number;
  /** Ticks per quarter note */
  ppq: number;
  tracks: MidiTrack[];
  /** [tick, bpm], sorted; at least one */
  tempo: [number, number][];
  /** [tick, beats, unit], sorted; at least one */
  meter: [number, number, number][];
  /** Copyright and text events from the first track */
  text: string[];
  /** The last event's tick */
  end: number;
}

export class MidiError extends Error {}

class Reader {
  public pos = 0;
  public constructor(private readonly data: Uint8Array) {}

  public get done() {
    return this.pos >= this.data.length;
  }

  public byte(): number {
    if (this.pos >= this.data.length) throw new MidiError('The file ends in the middle of an event');
    return this.data[this.pos++];
  }

  public uint(bytes: number): number {
    let v = 0;
    for (let i = 0; i < bytes; i++) v = v * 256 + this.byte();
    return v;
  }

  /** A variable-length quantity: 7 bits per byte, high bit set on all but the last */
  public vlq(): number {
    let v = 0;
    for (let i = 0; i < 4; i++) {
      const b = this.byte();
      v = v * 128 + (b & 0x7f);
      if (!(b & 0x80)) return v;
    }
    throw new MidiError('A length in the file is too long');
  }

  public bytes(n: number): Uint8Array {
    if (this.pos + n > this.data.length) throw new MidiError('The file ends in the middle of an event');
    const out = this.data.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  public text(n: number): string {
    // Old files are mostly Latin-1; that decodes any bytes
    return new TextDecoder('latin1').decode(this.bytes(n)).replace(/\0/g, '').trim();
  }

  public tag(): string {
    return String.fromCharCode(...this.bytes(4));
  }
}

export function parseMidi(buffer: ArrayBuffer | Uint8Array): MidiFile {
  const data = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
  const r = new Reader(data);
  // Some files have a RIFF wrapper (.rmi); skip to the MIDI header
  const start = findTag(data, 'MThd');
  if (start < 0) throw new MidiError('This isn’t a MIDI file');
  r.pos = start + 4;
  const headerLength = r.uint(4);
  const format = r.uint(2);
  const trackCount = r.uint(2);
  const division = r.uint(2);
  r.pos = start + 8 + headerLength;
  if (division & 0x8000) throw new MidiError('This file uses SMPTE timing, which isn’t supported');
  const ppq = division;
  if (!ppq) throw new MidiError('The file’s timing (ticks per beat) is 0');

  const tempo: [number, number][] = [];
  const meter: [number, number, number][] = [];
  const text: string[] = [];
  const tracks: MidiTrack[] = [];
  let end = 0;

  for (let t = 0; t < trackCount && !r.done; t++) {
    // Skip anything that isn't a track chunk
    let tag = r.tag();
    let length = r.uint(4);
    while (tag !== 'MTrk') {
      r.pos += length;
      if (r.done) break;
      tag = r.tag();
      length = r.uint(4);
    }
    if (tag !== 'MTrk') break;
    const chunkEnd = Math.min(data.length, r.pos + length);
    const track: MidiTrack = { name: '', instrument: '', notes: [], programs: new Map(), volumes: new Map(), pans: new Map() };
    // Sounding notes by channel and key (a queue, for repeated overlapping keys)
    const open = new Map<number, { tick: number; velocity: number }[]>();
    // Released while the pedal was down: they end when it comes up
    const sustained = new Map<number, Set<number>>();
    const pedal = new Set<number>();
    let tick = 0;
    let status = 0;

    const close = (channel: number, key: number, at: number) => {
      const id = channel * 128 + key;
      const queue = open.get(id);
      const start = queue?.shift();
      if (!start) return;
      track.notes.push({ tick: start.tick, length: Math.max(1, at - start.tick), key, velocity: start.velocity, channel });
    };

    while (r.pos < chunkEnd) {
      tick += r.vlq();
      let byte = r.byte();
      if (byte < 0x80) {
        // Running status: this byte is data for the last status
        if (!status) throw new MidiError('The file has data with no event before it');
        r.pos--;
        byte = status;
      }
      if (byte === 0xff) {
        const type = r.byte();
        const len = r.vlq();
        const at = r.pos;
        if (type === 0x03 && !track.name) track.name = r.text(len);
        else if (type === 0x04 && !track.instrument) track.instrument = r.text(len);
        else if ((type === 0x01 || type === 0x02) && t === 0) {
          const s = r.text(len);
          if (s) text.push(s);
        } else if (type === 0x51 && len === 3) tempo.push([tick, 60_000_000 / r.uint(3)]);
        else if (type === 0x58 && len >= 2) {
          const [beats, power] = r.bytes(2);
          meter.push([tick, beats, 2 ** power]);
        }
        r.pos = at + len;
        if (type === 0x2f) break;
        continue;
      }
      if (byte === 0xf0 || byte === 0xf7) {
        // (Read the length first: `r.pos += r.vlq()` would add it to the position before the length)
        const len = r.vlq();
        r.pos += len;
        continue;
      }
      status = byte;
      const kind = byte & 0xf0;
      const channel = byte & 0x0f;
      const a = r.byte();
      const b = kind === 0xc0 || kind === 0xd0 ? 0 : r.byte();
      if (kind === 0x90 && b > 0) {
        const id = channel * 128 + a;
        // A key struck again while the pedal holds it: the old note ends here
        if (sustained.get(channel)?.delete(a)) close(channel, a, tick);
        const queue = open.get(id) ?? [];
        queue.push({ tick, velocity: b });
        open.set(id, queue);
      } else if (kind === 0x80 || kind === 0x90) {
        if (pedal.has(channel)) {
          const held = sustained.get(channel) ?? new Set();
          held.add(a);
          sustained.set(channel, held);
        } else close(channel, a, tick);
      } else if (kind === 0xb0) {
        if (a === 64) {
          if (b >= 64) pedal.add(channel);
          else if (pedal.delete(channel)) {
            for (const key of sustained.get(channel) ?? []) close(channel, key, tick);
            sustained.delete(channel);
          }
        } else if (a === 7 && !track.volumes.has(channel)) track.volumes.set(channel, b);
        else if (a === 10 && !track.pans.has(channel)) track.pans.set(channel, b);
      } else if (kind === 0xc0 && !track.programs.has(channel)) track.programs.set(channel, a);
    }
    // Notes still sounding at the end of the track end there
    for (const [id, queue] of open) for (let i = queue.length; i > 0; i--) close(id >> 7, id & 127, tick);
    r.pos = chunkEnd;
    end = Math.max(end, tick);
    track.notes.sort((x, y) => x.tick - y.tick || x.key - y.key);
    tracks.push(track);
  }

  return {
    format,
    ppq,
    tracks,
    tempo: dedupe(tempo.length ? tempo : [[0, 120]], ([tick, bpm]) => [tick, Math.round(bpm * 1000) / 1000]),
    meter: dedupe(meter.length ? meter : [[0, 4, 4]], m => m),
    text,
    end,
  };
}

/** Sort by tick, keep the last event at each tick, and start at 0 */
function dedupe<T extends [number, ...number[]]>(points: T[], map: (p: T) => T): T[] {
  const byTick = new Map<number, T>();
  for (const p of [...points].sort((a, b) => a[0] - b[0])) byTick.set(p[0], map(p));
  const out = [...byTick.values()];
  if (out[0][0] !== 0) out[0] = [0, ...out[0].slice(1)] as T;
  // Drop points that repeat the one before
  return out.filter((p, i) => i === 0 || p.slice(1).some((v, j) => v !== out[i - 1][j + 1]));
}

function findTag(data: Uint8Array, tag: string): number {
  const codes = [...tag].map(c => c.charCodeAt(0));
  for (let i = 0; i + 4 <= Math.min(data.length, 4096); i++) {
    if (codes.every((c, j) => data[i + j] === c)) return i;
  }
  return -1;
}
