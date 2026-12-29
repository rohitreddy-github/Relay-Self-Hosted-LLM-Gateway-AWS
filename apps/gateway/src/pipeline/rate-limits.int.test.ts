import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import type { Redis } from 'ioredis';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RelayError } from '../lib/errors.js';
import { createRealRedis } from '../testing/real-services.js';
import type { AuthContext } from './auth.js';
import { RateLimiter } from './rate-limits.js';

let redis: Redis;
let limiter: RateLimiter;
beforeAll(() => {
  redis = createRealRedis();
  limiter = new RateLimiter(redis, pino({ level: 'silent' }));
});
afterAll(() => redis.disconnect());

type Limits = { rpmLimit?: number | null; tpmLimit?: number | null };
const auth = (key: Limits, team: Limits = {}) =>
  ({
    key: { id: randomUUID(), rpmLimit: null, tpmLimit: null, ...key },
    team: { rpmLimit: null, tpmLimit: null, ...team },
  }) as AuthContext;
const refusal = async (promise: Promise<unknown>) => {
  const error = await promise.then(
    () => expect.fail('expected a refusal'),
    (reason: unknown) => reason,
  );
  expect(error).toBeInstanceOf(RelayError);
  expect(error).toMatchObject({ code: 'rate_limited', status: 429 });
  return error as RelayError;
};

describe('RateLimiter', () => {
  it('allows exactly the limit, also for requests at the same moment', async () => {
    const context = auth({ rpmLimit: 10 });
    const results = await Promise.allSettled(
      Array.from({ length: 50 }, () => limiter.reserve(context, 1)),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(10);
  });

  it('reports the limits and when to try again', async () => {
    const context = auth({ rpmLimit: 2, tpmLimit: 1000 });
    const { headers } = await limiter.reserve(context, 100);
    expect(headers).toMatchObject({
      'x-ratelimit-limit-requests': '2',
      'x-ratelimit-remaining-requests': '1',
      'x-ratelimit-limit-tokens': '1000',
      'x-ratelimit-remaining-tokens': '900',
      'x-ratelimit-reset-requests': '30.000s',
    });
    await limiter.reserve(context, 100);
    const error = await refusal(limiter.reserve(context, 100));
    expect(Number(error.headers['retry-after'])).toBeGreaterThanOrEqual(29);
    expect(Number(error.headers['retry-after'])).toBeLessThanOrEqual(30);
  });

  it('refills over time', async () => {
    // Ten per second.
    const context = auth({ rpmLimit: 600 });
    await Promise.all(Array.from({ length: 600 }, () => limiter.reserve(context, 1)));
    await refusal(Promise.all(Array.from({ length: 20 }, () => limiter.reserve(context, 1))));
    await sleep(500);
    await limiter.reserve(context, 1);
  });

  it('takes nothing from either bucket when one refuses', async () => {
    const context = auth({ rpmLimit: 5, tpmLimit: 100 });
    await limiter.reserve(context, 90);
    await refusal(limiter.reserve(context, 50));
    const { headers } = await limiter.reserve(context, 5);
    expect(headers['x-ratelimit-remaining-requests']).toBe('3');
  });

  it('gives back tokens that were not used and charges extra ones', async () => {
    const context = auth({ tpmLimit: 1000 });
    const remaining = async () =>
      Number((await limiter.reserve(context, 0)).headers['x-ratelimit-remaining-tokens']);
    await (await limiter.reserve(context, 600)).settle(100);
    expect(await remaining()).toBeCloseTo(900, -1);
    await (await limiter.reserve(context, 100)).settle(2000);
    // The bucket is now in debt, so nothing fits until it has refilled.
    await refusal(limiter.reserve(context, 0));
  });

  it('explains a request that can never fit', async () => {
    const error = await refusal(limiter.reserve(auth({ tpmLimit: 100 }), 5000));
    expect(error.message).toContain('5000 tokens');
    expect(error.headers).not.toHaveProperty('retry-after');
  });

  it('uses the team limit unless the key has its own', async () => {
    const team = { rpmLimit: 1 };
    const inherited = await limiter.reserve(auth({}, team), 1);
    expect(inherited.headers['x-ratelimit-limit-requests']).toBe('1');
    const own = await limiter.reserve(auth({ rpmLimit: 7 }, team), 1);
    expect(own.headers['x-ratelimit-limit-requests']).toBe('7');
    expect((await limiter.reserve(auth({}), 1)).headers).toEqual({});
  });

  it('leaves no keys behind for idle clients', async () => {
    const context = auth({ rpmLimit: 6000 });
    await limiter.reserve(context, 1);
    expect(await redis.pttl(`rl:rpm:${context.key.id}`)).toBeLessThanOrEqual(1010);
  });

  it('allows requests while redis is down', async () => {
    const broken = createRealRedis();
    const failing = new RateLimiter(broken, pino({ level: 'silent' }));
    broken.disconnect();
    expect((await failing.reserve(auth({ rpmLimit: 1 }), 1)).headers).toEqual({});
  });
});
