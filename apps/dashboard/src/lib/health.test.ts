import type { HealthEvent } from '@relay/shared';
import { describe, expect, it } from 'vitest';
import { toHealthSegments } from './health.js';

const now = Date.parse('2026-01-01T10:00:00Z');
const HOUR = 3_600_000;
const event = (hoursAgo: number, state: HealthEvent['state']): HealthEvent => ({
  state,
  reason: '',
  createdAt: new Date(now - hoursAgo * HOUR).toISOString(),
});
const summary = (events: HealthEvent[], current: HealthEvent['state']) =>
  toHealthSegments(events, current, 10 * HOUR, now).map(({ state, share }) => [state, share]);

describe('health timeline', () => {
  it('is one piece when nothing changed', () => {
    expect(summary([], 'closed')).toEqual([['closed', 1]]);
  });

  it('shows the states between changes', () => {
    expect(summary([event(4, 'closed'), event(5, 'open')], 'closed')).toEqual([
      ['closed', 0.5],
      ['open', 0.1],
      ['closed', 0.4],
    ]);
  });

  it('starts with the state from before the shown time', () => {
    expect(summary([event(5, 'closed'), event(20, 'open')], 'closed')).toEqual([
      ['open', 0.5],
      ['closed', 0.5],
    ]);
  });
});
