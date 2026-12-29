import { describe, expect, it } from 'vitest';
import { toStages } from './waterfall.js';

const timings = { auth: 1, limits: 2, pii: 1, cache: 6 };
const request = { timings, ttftMs: 210, latencyMs: 600, providerName: 'a', cache: 'none' } as const;

const ends = (stages: ReturnType<typeof toStages>) =>
  stages.map(({ label, startMs, durationMs }) => [label, startMs, startMs + durationMs]);

describe('waterfall', () => {
  it('places the stages one after the other', () => {
    expect(ends(toStages(request))).toEqual([
      ['Check key', 0, 1],
      ['Limits and budgets', 1, 3],
      ['Mask personal data', 3, 4],
      ['Look up caches', 4, 10],
      ['Wait for first token', 10, 210],
      ['Receive answer', 210, 600],
    ]);
  });

  it('shows no provider for a cached answer', () => {
    const stages = toStages({ ...request, cache: 'semantic', providerName: null, latencyMs: 12 });
    expect(stages.some((stage) => stage.kind === 'provider')).toBe(false);
    expect(ends(stages).at(-1)).toEqual(['Send cached answer', 10, 12]);
  });

  it('shows the wait when no provider answered', () => {
    expect(ends(toStages({ ...request, ttftMs: null })).at(-1)).toEqual([
      'Wait for providers',
      10,
      600,
    ]);
  });

  it('stops at the check that refused the request', () => {
    const refused = { ...request, timings: { auth: 1, limits: 2 }, ttftMs: null, latencyMs: 3 };
    expect(ends(toStages({ ...refused, providerName: null }))).toEqual([
      ['Check key', 0, 1],
      ['Limits and budgets', 1, 3],
    ]);
  });
});
