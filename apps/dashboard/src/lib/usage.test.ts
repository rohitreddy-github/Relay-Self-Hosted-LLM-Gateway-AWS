import type { ProviderView, Timeseries } from '@relay/shared';
import { describe, expect, it } from 'vitest';
import { providerColors, toParams, toRows, totalsByGroup } from './usage.js';

const series: Timeseries = {
  from: '2026-01-01T10:20:00.000Z',
  to: '2026-01-01T13:05:00.000Z',
  interval: 'hour',
  points: [
    { time: '2026-01-01T11:00:00.000Z', group: 'a', value: 3 },
    { time: '2026-01-01T13:00:00.000Z', group: 'a', value: 1 },
    { time: '2026-01-01T13:00:00.000Z', group: 'b', value: 2 },
  ],
};

describe('usage', () => {
  it('fills intervals without traffic with zeros', () => {
    expect(toRows(series, ['a', 'b'])).toEqual([
      { time: '2026-01-01T10:00:00.000Z', a: 0, b: 0 },
      { time: '2026-01-01T11:00:00.000Z', a: 3, b: 0 },
      { time: '2026-01-01T12:00:00.000Z', a: 0, b: 0 },
      { time: '2026-01-01T13:00:00.000Z', a: 1, b: 2 },
    ]);
  });

  it('adds up each group', () => {
    expect([...totalsByGroup(series)]).toEqual([
      ['a', 4],
      ['b', 2],
    ]);
  });

  it('asks for the time up to now', () => {
    expect(toParams('hour', Date.parse('2026-01-01T12:00:00Z'))).toEqual({
      from: '2026-01-01T11:00:00.000Z',
      to: '2026-01-01T12:00:00.000Z',
    });
  });

  it('never gives two providers the same colour, except the ones beyond the palette', () => {
    const names = ['unused', 'a', 'b', 'c', 'd', 'e'];
    const providers = names.map(
      (name) => ({ name, models: name === 'unused' ? [] : [{}] }) as unknown as ProviderView,
    );
    const color = providerColors(providers);
    expect(new Set(names.map(color)).size).toBe(6);
    expect(color('unused')).toBe('var(--neutral)');
    expect(color('deleted')).toBe('var(--neutral)');
  });
});
