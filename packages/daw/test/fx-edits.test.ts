import { validateSong, type Song } from '@basementuniverse/song-runtime';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MidiLearn } from '../src/audio/midi-learn';
import { newSong } from '../src/state/edits';
import { addEdge, addFx, edgeProblem, freeNodeId, NEW_FX, removeEdge, removeFx, setFxValue, setLane } from '../src/state/fx-edits';
import { Store } from '../src/state/store';
import { paramInfo, patchParamName, songParams } from '../src/view/params';

// newSong: t1 → master, t1 → delay (0.15), t1 → reverb (0.3), delay → master (0.5), reverb → master

describe('effect and routing edits', () => {
  it('inserts an effect into a track’s path to master, and takes it out again', () => {
    const song = newSong();
    const id = freeNodeId(song, 'filter');
    expect(id).toBe('filter');
    const added = addFx(song, id, NEW_FX.filter, { after: 't1', position: [100, 50] });
    expect(added.edges).toContainEqual(['t1', 'filter']);
    expect(added.edges).toContainEqual(['filter', 'master']);
    expect(added.edges).not.toContainEqual(['t1', 'master']);
    expect((added.ui as { graph: Record<string, unknown> }).graph.filter).toEqual([100, 50]);
    expect(validateSong(added).errors).toEqual([]);
    expect(freeNodeId(added, 'filter')).toBe('filter2');

    // Removing it reconnects what fed it to what it fed, and drops its automation
    const automated = setLane(added, 'filter.cutoff', [[0, 400], [1920, 4000, 'exp']]);
    const removed = removeFx(automated, 'filter');
    expect(removed.nodes.filter).toBeUndefined();
    expect(removed.edges).toContainEqual(['t1', 'master']);
    expect(removed.automation).toBeUndefined();
    expect(validateSong(removed).errors).toEqual([]);
  });

  it('removing a send effect keeps levels through it', () => {
    const removed = removeFx(newSong(), 'delay');
    // t1 → delay at 0.15 and delay → master at 0.5; t1 → master already exists, so nothing is added
    expect(removed.edges.filter(([a, b]) => a === 't1' && b === 'master')).toHaveLength(1);
    const song: Song = { ...newSong(), edges: [['t1', 'delay', 0.5], ['delay', 'reverb', 0.5], ['reverb', 'master']] };
    expect(removeFx(song, 'delay').edges).toContainEqual(['t1', 'reverb', 0.25]);
  });

  it('refuses loops, duplicates and inputs to tracks', () => {
    const song = newSong();
    expect(edgeProblem(song, 'reverb', 'delay')).toBeNull();
    const chained = addEdge(song, 'reverb', 'delay');
    expect(edgeProblem(chained, 'delay', 'reverb')).toMatch(/loop/);
    expect(edgeProblem(song, 't1', 'master')).toMatch(/already/);
    expect(edgeProblem(song, 'delay', 't1')).toMatch(/no input/);
    expect(edgeProblem(song, 'master', 'delay')).toMatch(/end/);
    expect(addEdge(chained, 'delay', 'reverb')).toBe(chained);
    expect(edgeProblem(song, 'gone', 'reverb')).toMatch(/no gone/);
  });

  it('never leaves an edge from an effect that’s gone', () => {
    // A bus added, removed, then an effect added "after" it (it was still selected)
    const removed = removeFx(addFx(newSong(), 'bus', NEW_FX.bus), 'bus');
    const next = addFx(removed, 'reverb2', NEW_FX.reverb, { after: 'bus' });
    expect(next.edges.some(([from]) => from === 'bus')).toBe(false);
    expect(validateSong(next).errors).toEqual([]);
  });

  it('forgets the routing selection when its node goes', () => {
    const store = new Store(addFx(newSong(), 'bus', NEW_FX.bus), { node: 'bus' });
    store.edit('Remove bus', s => removeFx(s, 'bus'));
    expect(store.view.node).toBeNull();
    store.setView({ node: 't1' });
    store.edit('Add filter', s => addFx(s, 'filter', NEW_FX.filter));
    expect(store.view.node).toBe('t1');
  });

  it('removing a connection removes its automation', () => {
    const song = setLane(newSong(), 't1>reverb', [[0, 0.3]]);
    const next = removeEdge(song, 't1', 'reverb');
    expect(next.edges.some(([a, b]) => a === 't1' && b === 'reverb')).toBe(false);
    expect(next.automation).toBeUndefined();
  });

  it('sets nested effect values and sorts lanes', () => {
    const song = setFxValue(newSong(), 'delay', 'wow.rate', 0.7);
    expect((song.nodes.delay as { wow: { rate: number } }).wow.rate).toBe(0.7);
    const laned = setLane(song, 'reverb.mix', [[960, 0.5], [0, 1]]);
    expect(laned.automation!['reverb.mix']).toEqual([[0, 1], [960, 0.5]]);
    expect(setLane(laned, 'reverb.mix', []).automation).toBeUndefined();
  });
});

describe('the param catalogue', () => {
  it('lists track, patch, effect, send and master values, with paths the validator accepts', () => {
    let song = newSong();
    song = addFx(song, 'phaser', NEW_FX.phaser, { after: 't1' });
    const paths = songParams(song).map(p => p.path);
    expect(paths).toEqual(expect.arrayContaining(['t1.gain', 't1.pan', 't1.filter.cutoff', 't1.osc2.detune', 'delay.feedback', 'reverb.mix', 'phaser.rate', 't1>reverb', 'master.gain']));
    // Every one of them can carry a lane
    const automation = Object.fromEntries(paths.map(p => [p, [[0, paramInfo(song, p)!.default]]]));
    expect(validateSong({ ...song, automation } as Song).errors).toEqual([]);
  });

  it('reads and writes through a param', () => {
    const song = newSong();
    const cutoff = paramInfo(song, 't1.filter.cutoff')!;
    expect(cutoff.read(song)).toBe(1200);
    const next = cutoff.write(song, 3000);
    expect(next.patches.basic).toMatchObject({ filter: { cutoff: 3000 } });
    expect(cutoff.read(next)).toBe(3000);
    // Tempo-synced values read as NaN: there's no number to show
    expect(paramInfo(song, 'delay.time')!.read(song)).toBeNaN();
    const send = paramInfo(song, 't1>delay')!;
    expect(send.read(send.write(song, 0.5))).toBe(0.5);
    expect(patchParamName(song.patches.basic as never, ['filter', 'cutoff'])).toBe('filter.cutoff');
    expect(patchParamName(song.patches.basic as never, ['filter', 'keyTrack'])).toBe('filter.keyTrack');
    expect(patchParamName(song.patches.basic as never, ['voices'])).toBeNull();
  });

  it('lists the values each note reads as it starts, for automation, macros and MIDI learn', () => {
    const song = newSong();
    const decay = paramInfo(song, 't1.amp.decay')!;
    expect(decay.note).toBe(true);
    const next = decay.write(song, 1.5);
    expect(next.patches.basic).toMatchObject({ amp: { decay: 1.5 } });
    expect(decay.read(next)).toBe(1.5);
    expect(paramInfo(song, 't1.filter.cutoff')!.note).toBeUndefined();
    // The filter envelope's values, once it has one
    const withEnv = paramInfo(song, 't1.filter.cutoff')!.write(song, 1000);
    const patched = { ...withEnv, patches: { ...withEnv.patches, basic: { ...withEnv.patches.basic, filter: { type: 'lowpass', cutoff: 1000, env: { amount: 2, attack: 0, decay: 0.4, sustain: 0.2, release: 0.3 } } } } } as Song;
    expect(paramInfo(patched, 't1.filter.env.decay')?.label).toBe('Filter env decay');
    // A macro can set one: the validator knows the path
    const macro = { ...patched, macros: [{ id: 'm', value: 0.5, to: [['t1.filter.env.decay', 0.1, 2, 'exp']] }] } as Song;
    expect(validateSong(macro).warnings).toEqual([]);
  });
});

describe('MIDI learn', () => {
  /** Frames wait until `nextFrame`, as in a browser */
  let frames: (() => void)[] = [];
  const nextFrame = () => {
    const run = frames;
    frames = [];
    for (const f of run) f();
  };
  beforeEach(() => {
    const data = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => data.set(k, v) });
    vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f));
  });

  it('maps the next CC to a param, then drives it across its range', () => {
    const store = new Store(newSong());
    const learn = new MidiLearn(store);
    learn.learn('reverb.mix');
    learn.control(0, 21, 127);
    nextFrame();
    expect(learn.learning).toBeNull();
    expect(learn.mappingFor('reverb.mix')).toBe('0:21');
    expect((store.song.nodes.reverb as { mix: number }).mix).toBe(1);
    learn.control(0, 21, 30);
    learn.control(0, 21, 0);
    nextFrame();
    expect((store.song.nodes.reverb as { mix: number }).mix).toBe(0);
    // The whole run of moves is one undo step (the new song's reverb leaves mix at its default)
    store.undo();
    expect((store.song.nodes.reverb as { mix?: number }).mix).toBeUndefined();
    // Kept for next time
    expect(new MidiLearn(store).mappingFor('reverb.mix')).toBe('0:21');
    // Learning the same CC for another param moves it there: a CC drives one param
    learn.learn('master.gain');
    learn.control(0, 21, 64);
    nextFrame();
    expect(learn.mappingFor('master.gain')).toBe('0:21');
    expect(learn.mappingFor('reverb.mix')).toBeNull();
    learn.learn('reverb.mix');
    learn.control(1, 22, 64);
    learn.forget('master.gain');
    expect(learn.mappings).toEqual([['1:22', 'reverb.mix']]);
  });
});
