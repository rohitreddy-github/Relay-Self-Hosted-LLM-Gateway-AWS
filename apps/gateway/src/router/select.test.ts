import RedisMock from 'ioredis-mock';
import { describe, expect, it } from 'vitest';
import { fakeRoute, fakeTarget } from '../testing/targets.js';
import { LatencyTracker } from './latency.js';
import { orderTargets } from './select.js';

const estimate = { promptTokens: 1000, completionTokens: 1000 };
const names = (...args: Parameters<typeof orderTargets>) =>
  orderTargets(...args).map((target) => target.provider);
const measure = (latency: LatencyTracker, target: ReturnType<typeof fakeTarget>, ms: number) => {
  for (let i = 0; i < 10; i += 1) latency.observe(target, ms);
};

describe('orderTargets', () => {
  const latency = new LatencyTracker();

  it('priority follows the position', () => {
    const route = fakeRoute('priority', [
      fakeTarget('b', { position: 2 }),
      fakeTarget('a', { position: 1 }),
    ]);
    expect(names(route, estimate, latency)).toEqual(['a', 'b']);
  });

  it('weighted draws the first target and sorts the others by weight', () => {
    const route = fakeRoute('weighted', [
      fakeTarget('a', { weight: 10 }),
      fakeTarget('b', { weight: 20, position: 1 }),
      fakeTarget('c', { weight: 70, position: 2 }),
    ]);
    expect(names(route, estimate, latency, () => 0)).toEqual(['a', 'c', 'b']);
    expect(names(route, estimate, latency, () => 0.1)).toEqual(['b', 'c', 'a']);
    expect(names(route, estimate, latency, () => 0.999)).toEqual(['c', 'b', 'a']);

    let first = 0;
    for (let i = 0; i < 1000; i += 1) {
      if (names(route, estimate, latency, () => i / 1000)[0] === 'c') first += 1;
    }
    expect(first).toBe(700);
  });

  it('weighted never starts with a target of weight 0', () => {
    const route = fakeRoute('weighted', [
      fakeTarget('a', { weight: 0 }),
      fakeTarget('b', { position: 1 }),
    ]);
    expect(names(route, estimate, latency, () => 0)).toEqual(['b', 'a']);
  });

  it('cheapest depends on the lengths of question and answer', () => {
    const route = fakeRoute('cheapest', [
      fakeTarget('cheap input', { inputPriceMicroPerMtok: 1e6, outputPriceMicroPerMtok: 9e6 }),
      fakeTarget('cheap output', { inputPriceMicroPerMtok: 5e6, outputPriceMicroPerMtok: 2e6 }),
    ]);
    const long = { promptTokens: 9000, completionTokens: 100 };
    expect(names(route, long, latency)[0]).toBe('cheap input');
    expect(names(route, estimate, latency)[0]).toBe('cheap output');
  });

  it('lowest_latency measures unknown targets first, then prefers the fastest', () => {
    const [a, b, c] = [fakeTarget('a'), fakeTarget('b'), fakeTarget('c')];
    const route = fakeRoute('lowest_latency', [a, b, c]);
    const tracker = new LatencyTracker();
    measure(tracker, a, 300);
    measure(tracker, b, 100);
    expect(names(route, estimate, tracker)).toEqual(['c', 'b', 'a']);
    measure(tracker, c, 200);
    expect(names(route, estimate, tracker)).toEqual(['b', 'c', 'a']);
  });
});

describe('LatencyTracker', () => {
  it('moves the average by a fifth of the difference', () => {
    const tracker = new LatencyTracker();
    const target = fakeTarget('a');
    tracker.observe(target, 100);
    tracker.observe(target, 200);
    expect(tracker.get(target)).toEqual({ averageMs: 120, samples: 2 });
    expect(tracker.averageMs(target)).toBeUndefined();
  });

  it('survives a restart through Redis', async () => {
    const redis = new RedisMock();
    const target = fakeTarget('a');
    const before = new LatencyTracker();
    measure(before, target, 50);
    await before.save(redis);
    const after = new LatencyTracker();
    await after.load(redis);
    expect(after.averageMs(target)).toBe(50);
  });
});
