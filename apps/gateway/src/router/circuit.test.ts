import { beforeEach, describe, expect, it } from 'vitest';
import { CircuitBreaker, type CircuitChange } from './circuit.js';

let now = 0;
let changes: CircuitChange[] = [];
let breaker: CircuitBreaker;
beforeEach(() => {
  now = 1_000_000;
  changes = [];
  breaker = new CircuitBreaker('p', {
    openMs: 15_000,
    now: () => now,
    onChange: (change) => changes.push(change),
  });
});

const succeed = () => breaker.acquire()!.success();
const fail = () => breaker.acquire()!.failure('HTTP 500');
const times = (count: number, action: () => void) => Array.from({ length: count }, action);
const states = () => changes.map((change) => change.state);

describe('a closed circuit', () => {
  it('opens after 5 failures in a row', () => {
    times(4, fail);
    expect(breaker.state).toBe('closed');
    fail();
    expect(breaker.state).toBe('open');
    expect(breaker.acquire()).toBeUndefined();
    expect(changes).toEqual([
      {
        provider: 'p',
        state: 'open',
        reason: '5 failures in a row, last: HTTP 500',
        retryAt: now + 15_000,
      },
    ]);
  });

  it('opens when half of at least 10 requests fail', () => {
    times(4, () => {
      succeed();
      fail();
    });
    succeed();
    expect(breaker.state).toBe('closed');
    fail();
    expect(breaker.state).toBe('open');
  });

  it('stays closed below that rate', () => {
    times(20, () => {
      succeed();
      succeed();
      fail();
    });
    expect(breaker.state).toBe('closed');
    expect(breaker.failureRate).toBeCloseTo(1 / 3);
  });

  it('forgets results after 30 seconds', () => {
    times(4, () => {
      succeed();
      fail();
    });
    now += 30_000;
    succeed();
    fail();
    expect(breaker.state).toBe('closed');
    expect(breaker.failureRate).toBe(0.5);
  });

  it('ignores cancelled calls and second reports', () => {
    times(10, () => breaker.acquire()!.release());
    const permit = breaker.acquire()!;
    permit.success();
    times(10, () => permit.failure('late'));
    expect(breaker.state).toBe('closed');
    expect(breaker.failureRate).toBe(0);
  });

  it('counts answers that break off', () => {
    times(5, () => {
      succeed();
      breaker.reportInterruption();
    });
    expect(breaker.state).toBe('open');
  });

  it('opens at once on request', () => {
    breaker.open('HTTP 401');
    expect(breaker.state).toBe('open');
  });
});

describe('an open circuit', () => {
  beforeEach(() => {
    times(5, fail);
  });

  it('allows one trial at a time after the pause and closes after two successes', () => {
    now += 14_999;
    expect(breaker.available).toBe(false);
    now += 1;
    const trial = breaker.acquire()!;
    expect(breaker.state).toBe('half_open');
    expect(breaker.acquire()).toBeUndefined();
    trial.success();
    expect(breaker.state).toBe('half_open');
    succeed();
    expect(breaker.state).toBe('closed');
    expect(states()).toEqual(['open', 'half_open', 'closed']);
    fail();
    expect(breaker.state).toBe('closed');
  });

  it('allows another trial when the first one was cancelled', () => {
    now += 15_000;
    breaker.acquire()!.release();
    expect(breaker.available).toBe(true);
  });

  it('doubles the pause after each failed trial, up to 2 minutes', () => {
    const pauses = times(5, () => {
      const pause = breaker.retryAt! - now;
      now = breaker.retryAt!;
      fail();
      return pause;
    });
    expect(pauses).toEqual([15_000, 30_000, 60_000, 120_000, 120_000]);
  });

  it('starts with the short pause again once it was closed', () => {
    now = breaker.retryAt!;
    fail();
    now = breaker.retryAt!;
    succeed();
    succeed();
    times(5, fail);
    expect(breaker.retryAt).toBe(now + 15_000);
  });

  it('ignores calls that started before it opened', () => {
    now += 15_000;
    succeed();
    succeed();
    const old = breaker.acquire()!;
    times(5, fail);
    now += 15_000;
    const trial = breaker.acquire()!;
    old.failure('late');
    expect(breaker.state).toBe('half_open');
    trial.release();
  });

  it('is shortened by a successful last-resort request but not prolonged by a failed one', () => {
    const { retryAt } = breaker;
    breaker.acquireLastResort().failure('HTTP 500');
    expect(breaker.retryAt).toBe(retryAt);
    breaker.acquireLastResort().success();
    expect(breaker.state).toBe('half_open');
    succeed();
    expect(breaker.state).toBe('closed');
  });
});
