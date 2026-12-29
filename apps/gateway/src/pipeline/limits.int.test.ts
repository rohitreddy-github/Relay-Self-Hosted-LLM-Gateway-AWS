import { randomUUID } from 'node:crypto';
import { errorResponseSchema } from '@relay/shared';
import { eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiKeys } from '../db/schema.js';
import { hashApiKey } from '../lib/api-key.js';
import { startTestGateway, type TestGateway } from '../testing/gateway.js';
import { createRealDb, createRealRedis } from '../testing/real-services.js';
import { announceKeyChange, Authenticator, type AuthContext } from './auth.js';
import { BudgetGuard } from './budgets.js';

const logger = pino({ level: 'silent' });

describe('BudgetGuard', () => {
  let redis: Redis;
  beforeAll(() => {
    redis = createRealRedis();
  });
  afterAll(() => redis.disconnect());

  type Budgets = { dailyBudgetMicro?: number; monthlyBudgetMicro?: number };
  const auth = (key: Budgets, team: Budgets = {}) => {
    const none = { dailyBudgetMicro: null, monthlyBudgetMicro: null };
    return {
      key: { id: randomUUID(), ...none, ...key },
      team: { id: randomUUID(), ...none, ...team },
    } as AuthContext;
  };
  const guard = (now?: () => Date) => new BudgetGuard(redis, logger, now);
  const exceeded = (name: string) => ({
    code: 'budget_exceeded',
    message: expect.stringContaining(name) as string,
  });

  it('never lets requests at the same moment spend more than the budget', async () => {
    const context = auth({ dailyBudgetMicro: 100 });
    const results = await Promise.allSettled(
      Array.from({ length: 40 }, () => guard().reserve(context, 10)),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(10);
  });

  it('frees what a request did not use', async () => {
    const context = auth({ dailyBudgetMicro: 100 });
    const reservation = await guard().reserve(context, 100);
    await expect(guard().reserve(context, 1)).rejects.toMatchObject(exceeded('daily key'));
    await reservation.settle(30);
    await guard().reserve(context, 70);
    await expect(guard().reserve(context, 1)).rejects.toMatchObject(exceeded('daily key'));
  });

  it('starts again on the next day while the month goes on', async () => {
    const context = auth({ dailyBudgetMicro: 60, monthlyBudgetMicro: 100 });
    const on = (day: string) => guard(() => new Date(`${day}T12:00:00Z`));
    await on('2027-01-05').reserve(context, 60);
    await expect(on('2027-01-05').reserve(context, 1)).rejects.toMatchObject(exceeded('daily key'));
    await on('2027-01-06').reserve(context, 40);
    await expect(on('2027-01-06').reserve(context, 1)).rejects.toMatchObject(
      exceeded('monthly key'),
    );
    await on('2027-02-01').reserve(context, 60);
  });

  it('shares a team budget between keys and leaves other counters untouched', async () => {
    const first = auth({ dailyBudgetMicro: 1000 }, { dailyBudgetMicro: 50 });
    const second = { ...auth({ dailyBudgetMicro: 1000 }), team: first.team };
    await guard().reserve(first, 40);
    await expect(guard().reserve(second, 20)).rejects.toMatchObject(exceeded('daily team'));
    expect(await redis.keys(`budget:day:${second.key.id}:*`)).toEqual([]);
  });

  it('refuses keys with a budget while redis is down, and only those', async () => {
    const broken = createRealRedis();
    const failing = new BudgetGuard(broken, logger);
    broken.disconnect();
    await expect(failing.reserve(auth({ dailyBudgetMicro: 100 }), 1)).rejects.toMatchObject({
      status: 503,
    });
    await failing.reserve(auth({}), 1);
  });
});

describe('gateway with real services', () => {
  let gateway: TestGateway;
  beforeAll(async () => {
    gateway = await startTestGateway({ createDb: createRealDb, createRedis: createRealRedis });
  });
  afterAll(() => gateway.close());
  beforeEach(() => gateway.reset());

  const chat = (key: string, extra: object = {}) =>
    fetch(`${gateway.url}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({
        model: 'relay/fast',
        messages: [{ role: 'user', content: 'What is Relay?' }],
        max_tokens: 10,
        // Keeps the answers out of the cache, so that every request reaches the provider.
        seed: 1,
        ...extra,
      }),
    });
  const errorCode = async (response: Response) =>
    errorResponseSchema.parse(await response.json()).error.code;
  const setKey = async (key: string, values: Partial<typeof apiKeys.$inferInsert>) => {
    await gateway.db
      .update(apiKeys)
      .set(values)
      .where(eq(apiKeys.keyHash, hashApiKey(key)));
    await announceKeyChange(gateway.redis, hashApiKey(key));
  };

  it('refuses the request after the limit, with headers on both', async () => {
    const key = gateway.keys.web!;
    await setKey(key, { rpmLimit: 3 });
    await vi.waitFor(async () =>
      expect(
        (await chat(key, { model: 'relay/fast', stream: true })).headers.get(
          'x-ratelimit-limit-requests',
        ),
      ).toBe('3'),
    );
    let last = await chat(key);
    while (last.status === 200) last = await chat(key);
    expect(last.status).toBe(429);
    expect(await errorCode(last)).toBe('rate_limited');
    expect(last.headers.get('retry-after')).toMatch(/^\d+$/);
    expect(last.headers.get('x-ratelimit-remaining-requests')).toBe('0');
    expect((await gateway.stats('mock-a')).total).toBe(3);
    await setKey(key, { rpmLimit: null });
  });

  it('answers 402 once a budget of $0.000050 is used up', async () => {
    const key = gateway.keys.support!;
    await setKey(key, { dailyBudgetMicro: 50 });
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) {
      const response = await chat(key);
      await response.text();
      statuses.push(response.status);
      // The correction from estimated to real cost happens right after the answer.
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    // Each answer costs 17 micro-USD. After two of them, 16 are left, which is less than the
    // estimate for a third.
    expect(statuses).toEqual([200, 200, 402, 402, 402]);
  });

  it('stops a revoked key on another instance within a second', async () => {
    const key = gateway.keys.research!;
    const other = new Authenticator(gateway.db, logger);
    await other.start(gateway.redis);
    const accepted = () =>
      other.authenticate(`Bearer ${key}`).then(
        () => true,
        () => false,
      );
    expect(await accepted()).toBe(true);
    expect((await chat(key)).status).toBe(200);

    await setKey(key, { status: 'revoked' });
    await vi.waitFor(async () => {
      expect(await accepted()).toBe(false);
      expect((await chat(key)).status).toBe(401);
    }, 1000);
    other.close();
  });

  it('remembers keys, so a slow database does not slow down every request', async () => {
    const key = gateway.keys.web!;
    await chat(key);
    const select = vi.spyOn(gateway.db, 'select');
    expect((await chat(key)).status).toBe(200);
    expect(select).not.toHaveBeenCalled();
    select.mockRestore();
    const [row] = await gateway.db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.keyHash, hashApiKey(key)));
    expect(row?.lastUsedAt).toBeInstanceOf(Date);
  });
});
