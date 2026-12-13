import { describe, expect, it } from 'vitest';
import type { AutoPoint } from '../src/format/types';
import { LaneScheduler, valueAt } from '../src/time/automation';
import { barBeatAt, barToTick, nextBoundary, TempoMap } from '../src/time/tempo-map';

describe('TempoMap', () => {
  it('converts at a steady tempo', () => {
    const map = new TempoMap(480, [[0, 120]]);
    expect(map.tickToSeconds(480)).toBeCloseTo(0.5);
    expect(map.secondsToTick(2)).toBeCloseTo(1920);
  });

  it('handles steps', () => {
    const map = new TempoMap(100, [[0, 60], [400, 120]]);
    expect(map.tickToSeconds(400)).toBeCloseTo(4);
    expect(map.tickToSeconds(600)).toBeCloseTo(5);
    expect(map.bpmAt(399)).toBe(60);
    expect(map.bpmAt(400)).toBe(120);
  });

  it('integrates linear ramps exactly, and inverts them', () => {
    const map = new TempoMap(480, [[0, 60], [1920, 120, 'lin'], [3840, 120]]);
    // Four beats ramping 60 → 120 bpm: t = (60 / (ppq·slope)) · ln(2), slope = 60/1920 bpm per tick
    const expected = (60 / (480 * (60 / 1920))) * Math.log(2);
    expect(map.tickToSeconds(1920)).toBeCloseTo(expected, 9);
    expect(map.bpmAt(960)).toBeCloseTo(90);
    // A numerical check of the same integral
    let t = 0;
    for (let tick = 0; tick < 1920; tick++) t += 60 / (480 * map.bpmAt(tick + 0.5));
    expect(map.tickToSeconds(1920)).toBeCloseTo(t, 5);
    for (const tick of [0, 100, 960, 1919, 1920, 2500, 3840, 5000]) {
      expect(map.secondsToTick(map.tickToSeconds(tick))).toBeCloseTo(tick, 6);
    }
  });

  it('resolves synced durations and rates at the local tempo', () => {
    const map = new TempoMap(480, [[0, 120], [1920, 60]]);
    expect(map.durationAt('1/8.', 0)).toBeCloseTo(0.375);
    expect(map.durationAt('1/8.', 2000)).toBeCloseTo(0.75);
    expect(map.durationAt(0.2, 0)).toBe(0.2);
    expect(map.rateAt('1/4', 0)).toBeCloseTo(2);
    expect(map.rateAt(5, 0)).toBe(5);
  });
});

describe('bars and beats', () => {
  const meter: [number, number, number][] = [[0, 4, 4], [1920 * 2, 3, 4]];
  it('counts through meter changes', () => {
    expect(barBeatAt(0, 480, meter)).toEqual({ bar: 0, beat: 0, tick: 0 });
    expect(barBeatAt(1920 + 480 * 2 + 10, 480, meter)).toEqual({ bar: 1, beat: 2, tick: 10 });
    expect(barBeatAt(3840 + 1440 + 480, 480, meter)).toEqual({ bar: 3, beat: 1, tick: 0 });
    expect(barToTick(3, 480, meter)).toBe(3840 + 1440);
    expect(barToTick(1, 480, [[0, 2, 2]])).toBe(1920);
  });
});

describe('automation', () => {
  const lane: AutoPoint[] = [[100, 10], [200, 20], [300, 40, 'exp'], [400, 0, 'step']];

  it('interpolates each curve', () => {
    expect(valueAt(lane, 0)).toBe(10);
    expect(valueAt(lane, 150)).toBe(15);
    expect(valueAt(lane, 250)).toBeCloseTo(20 * Math.SQRT2);
    expect(valueAt(lane, 399)).toBe(40);
    expect(valueAt(lane, 400)).toBe(0);
    expect(valueAt(lane, 1000)).toBe(0);
  });

  // A stand-in AudioParam that records calls
  const recorder = () => {
    const calls: string[] = [];
    const param = {
      cancelAndHoldAtTime: (t: number) => calls.push(`hold ${t}`),
      setValueAtTime: (v: number, t: number) => calls.push(`set ${v} @${t}`),
      linearRampToValueAtTime: (v: number, t: number) => calls.push(`lin ${v} @${t}`),
      exponentialRampToValueAtTime: (v: number, t: number) => calls.push(`exp ${v} @${t}`),
    } as unknown as AudioParam;
    return { calls, param };
  };

  it('schedules the ramp that is under way, and each point before its segment starts', () => {
    const { calls, param } = recorder();
    const s = new LaneScheduler(lane, [param]);
    s.begin(150, 1, tick => tick / 100);
    expect(calls).toEqual(['hold 1', 'set 15 @1']);
    s.advance(160);
    expect(calls.slice(2)).toEqual(['lin 20 @2']);
    s.advance(201);
    expect(calls.slice(3)).toEqual(['exp 40 @3']);
    s.advance(10000);
    expect(calls.slice(4)).toEqual(['set 0 @4']);
  });

  it('starts again on a loop wrap', () => {
    const { calls, param } = recorder();
    const s = new LaneScheduler(lane, [param]);
    s.begin(0, 0, tick => tick / 100);
    s.advance(250);
    calls.length = 0;
    s.begin(100, 5, tick => 5 + (tick - 100) / 100);
    expect(calls).toEqual(['hold 5', 'set 10 @5']);
    s.advance(150);
    expect(calls.slice(2)).toEqual(['lin 20 @6']);
  });
});

describe('nextBoundary', () => {
  it('finds the next bar line or beat, through meter changes', () => {
    // 4/4 for two bars, then 3/8
    const meter: [number, number, number][] = [[0, 4, 4], [768, 3, 8]];
    expect(nextBoundary(0, 'bar', 96, meter)).toBe(0);
    expect(nextBoundary(1, 'bar', 96, meter)).toBe(384);
    expect(nextBoundary(500, 'bar', 96, meter)).toBe(768);
    expect(nextBoundary(769, 'bar', 96, meter)).toBe(768 + 144);
    expect(nextBoundary(100, 'beat', 96, meter)).toBe(192);
    expect(nextBoundary(192, 'beat', 96, meter)).toBe(192);
    // Eighth-note beats in 3/8
    expect(nextBoundary(770, 'beat', 96, meter)).toBe(816);
  });
});
