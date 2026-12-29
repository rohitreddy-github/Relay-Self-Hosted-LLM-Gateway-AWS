import type {
  CacheStats,
  LiveRequest,
  ProviderHealth,
  PurgeResult,
  RequestPage,
  Timeseries,
  UsageSummary,
} from '@relay/shared';
import { uuidv7 } from 'uuidv7';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { apiKeys, requests, semanticCache } from '../db/schema.js';
import { startTestGateway, TEST_ADMIN, type TestGateway } from '../testing/gateway.js';
import { createRealDb, createRealRedis } from '../testing/real-services.js';

let gateway: TestGateway;
let cookie: string;
let web: typeof apiKeys.$inferSelect;
let support: typeof apiKeys.$inferSelect;

const DAY = '2026-01-15';
const at = (time: string) => new Date(`${DAY}T${time}Z`);

beforeAll(async () => {
  gateway = await startTestGateway({ createDb: createRealDb, createRedis: createRealRedis });
  const login = await call('/auth/login', { method: 'POST', body: JSON.stringify(TEST_ADMIN) });
  cookie = login.headers.getSetCookie()[0]!.split(';')[0]!;
  const keys = await gateway.db.select().from(apiKeys);
  web = keys.find((key) => key.name === 'web-demo')!;
  support = keys.find((key) => key.name === 'support-demo')!;

  const row = (time: string, values: Partial<typeof requests.$inferInsert> = {}) => ({
    id: uuidv7(),
    apiKeyId: web.id,
    teamId: web.teamId,
    routeAlias: 'relay/fast',
    providerName: 'mock-a',
    status: 'ok' as const,
    httpStatus: 200,
    stream: false,
    latencyMs: 100,
    overheadMs: 5,
    promptTokens: 10,
    completionTokens: 20,
    costMicro: 50,
    createdAt: at(time),
    ...values,
  });
  await gateway.db.insert(requests).values([
    row('10:00:00'),
    row('10:59:59', { latencyMs: 300, overheadMs: 15 }),
    row('11:00:00', { cache: 'exact', providerName: null, costMicro: 0, savedMicro: 50 }),
    row('11:30:00', {
      apiKeyId: support.id,
      teamId: support.teamId,
      cache: 'semantic',
      providerName: null,
      costMicro: 0,
      savedMicro: 70,
    }),
    row('12:00:00', { status: 'error', httpStatus: 503, latencyMs: 9000, providerName: 'mock-b' }),
    row('12:00:01', {
      status: 'rejected',
      httpStatus: 429,
      latencyMs: 1,
      costMicro: 0,
      providerName: null,
    }),
  ]);
});
afterAll(() => gateway.close());

const call = (path: string, init: RequestInit = {}) =>
  fetch(`${gateway.url}/admin${path}`, {
    ...init,
    headers: {
      cookie: cookie ?? '',
      'x-relay-admin': '1',
      ...(init.body && { 'content-type': 'application/json' }),
    },
  });
const get = async <T>(path: string, params: Record<string, string> = {}) => {
  const response = await call(`${path}?${new URLSearchParams(params).toString()}`);
  expect(response.status).toBe(200);
  return (await response.json()) as T;
};
const range = { from: `${DAY}T00:00:00Z`, to: `${DAY}T23:59:59Z` };
const chat = async (content: string) => {
  const response = await fetch(`${gateway.url}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${gateway.keys.web}`,
    },
    body: JSON.stringify({ model: 'relay/fast', messages: [{ role: 'user', content }] }),
  });
  await response.text();
  return response;
};

describe('usage', () => {
  it('sums up a time range', async () => {
    const summary = await get<UsageSummary>('/usage/summary', range);
    expect(summary).toMatchObject({
      requests: 6,
      errors: 1,
      rejected: 1,
      cacheHitsExact: 1,
      cacheHitsSemantic: 1,
      costMicro: 150,
      savedMicro: 120,
      latencyP50Ms: 100,
    });
    // Between the two slowest of the four successful requests: 100 + 0.85 * 200.
    expect(summary.latencyP95Ms).toBeCloseTo(270);
  });

  it('filters by key and team, and copes with no data', async () => {
    const one = await get<UsageSummary>('/usage/summary', { ...range, keyId: support.id });
    expect(one).toMatchObject({ requests: 1, savedMicro: 70 });
    const team = await get<UsageSummary>('/usage/summary', { ...range, teamId: web.teamId });
    expect(team.requests).toBe(5);
    const empty = await get<UsageSummary>('/usage/summary', {
      from: '2020-01-01T00:00:00Z',
      to: '2020-01-02T00:00:00Z',
    });
    expect(empty).toMatchObject({ requests: 0, costMicro: 0, latencyP95Ms: null });
  });

  it('groups values by time', async () => {
    const series = (metric: string, groupBy: string, interval = 'hour') =>
      get<Timeseries>('/usage/timeseries', { ...range, metric, groupBy, interval }).then(
        ({ points }) =>
          points.map(({ time, group, value }) => [time.slice(11, 16), group, value] as const),
      );
    expect(await series('requests', 'none')).toEqual([
      ['10:00', '', 2],
      ['11:00', '', 2],
      ['12:00', '', 2],
    ]);
    expect(await series('cost', 'provider', 'day')).toEqual([
      ['00:00', '', 0],
      ['00:00', 'mock-a', 100],
      ['00:00', 'mock-b', 50],
    ]);
    expect(await series('saved', 'key', 'day')).toEqual([
      ['00:00', 'support-demo', 70],
      ['00:00', 'web-demo', 50],
    ]);
    expect(await series('requests', 'cache', 'day')).toEqual([
      ['00:00', 'exact', 1],
      ['00:00', 'none', 4],
      ['00:00', 'semantic', 1],
    ]);
    // The hour with only failed requests has no duration.
    expect((await series('latency_p95', 'none')).map(([time]) => time)).toEqual(['10:00', '11:00']);
  });

  it.each([
    ['/usage/summary', { from: range.to, to: range.from }],
    ['/usage/summary', { from: 'yesterday' }],
    ['/usage/timeseries', { from: '2020-01-01T00:00:00Z', interval: 'minute' }],
    ['/usage/timeseries', { metric: 'secrets' }],
    ['/requests', { cursor: 'x' }],
  ])('refuses %s with %j', async (path, params) => {
    const query = new URLSearchParams(params as Record<string, string>).toString();
    expect((await call(`${path}?${query}`)).status).toBe(400);
  });
});

describe('the request log', () => {
  it('returns every request exactly once over several pages', async () => {
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: RequestPage = await get<RequestPage>('/requests', {
        ...range,
        limit: '2',
        ...(cursor && { cursor }),
      });
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor);
    expect(pages).toBe(3);
    expect(new Set(seen).size).toBe(6);
    expect(seen).toEqual(seen.toSorted().reverse());
  });

  it('filters and names keys and teams', async () => {
    const page = await get<RequestPage>('/requests', { ...range, cache: 'semantic' });
    expect(page.items).toMatchObject([
      { keyName: 'support-demo', keyPrefix: support.prefix, teamName: 'support', savedMicro: 70 },
    ]);
    const [item] = page.items;
    expect(await get(`/requests/${item?.id}`)).toEqual(item);
    expect((await call(`/requests/${uuidv7()}`)).status).toBe(404);
    const count = async (filter: Record<string, string>) =>
      (await get<RequestPage>('/requests', { ...range, ...filter })).items.length;
    expect(await count({ provider: 'mock-a' })).toBe(2);
    expect(await count({ status: 'error' })).toBe(1);
    expect(await count({ route: 'relay/other' })).toBe(0);
  });
});

describe('provider health', () => {
  it('shows circuits, measurements and events', async () => {
    await gateway.control('mock-a', { down: true });
    for (let i = 0; i < 5; i += 1) await chat(`question ${i}`);
    await vi.waitFor(async () => {
      const providers = await get<ProviderHealth[]>('/health/providers');
      const a = providers.find((provider) => provider.provider === 'mock-a');
      expect(a).toMatchObject({ circuit: 'open', failureRate: 1, enabled: true });
      expect(a?.retryAt).not.toBeNull();
      expect(a?.events[0]).toMatchObject({ state: 'open' });
      const b = providers.find((provider) => provider.provider === 'mock-b');
      expect(b).toMatchObject({ circuit: 'closed', models: [{ samples: 5 }] });
      expect(b?.models[0]?.averageTtftMs).toBeGreaterThan(0);
    });
    await gateway.reset();
  });
});

describe('the cache', () => {
  it('can be inspected and emptied per team and route', async () => {
    const entry = (namespace: string, routeAlias: string, hits: number) => ({
      namespace,
      routeAlias,
      contextHash: 'x',
      queryText: `${routeAlias} question`,
      embedding: Array.from({ length: 384 }, () => 0.05),
      responseJson: {},
      promptTokens: 1,
      completionTokens: 1,
      costMicro: 1,
      hits,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await gateway.db
      .insert(semanticCache)
      .values([
        entry(web.teamId, 'relay/fast', 3),
        entry(web.teamId, 'relay/cheap', 1),
        entry('global', 'relay/fast', 9),
      ]);
    const stats = await get<CacheStats>('/cache/stats');
    expect(stats.defaultThreshold).toBe(0.9);
    expect(stats.groups).toHaveLength(3);
    expect(stats.groups).toContainEqual({
      namespace: 'global',
      teamName: null,
      routeAlias: 'relay/fast',
      entries: 1,
      hits: 9,
    });
    expect(stats.groups.filter((group) => group.teamName === 'web')).toHaveLength(2);
    expect(stats.top.map((item) => item.hits)).toEqual([9, 3, 1]);

    expect((await chat('cached question')).headers.get('x-relay-cache')).toBe('none');
    await vi.waitFor(async () =>
      expect((await chat('cached question')).headers.get('x-relay-cache')).toBe('exact'),
    );
    const purge = async (params: Record<string, string>) => {
      const response = await call(`/cache?${new URLSearchParams(params).toString()}`, {
        method: 'DELETE',
      });
      return (await response.json()) as PurgeResult;
    };
    expect(await purge({ route: 'relay/cheap' })).toEqual({ exact: 0, semantic: 1 });
    expect(await purge({ namespace: web.teamId })).toEqual({ exact: 1, semantic: 1 });
    expect((await chat('cached question')).headers.get('x-relay-cache')).toBe('none');
    expect((await purge({})).semantic).toBe(1);
  });
});

describe('the live stream', () => {
  it('shows finished requests without their text', async () => {
    const response = await call('/live');
    expect(response.headers.get('content-type')).toBe('text/event-stream');
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    let received = '';
    await chat('a very private question');
    // Redis channels are shared, so requests of other test files show up as well.
    const own = new RegExp(`event: request\\ndata: (.*${web.prefix}.*)\\n`);
    while (!own.test(received)) {
      received += (await reader.read()).value ?? expect.fail('the stream ended');
    }
    await reader.cancel();
    const data = own.exec(received)?.[1];
    expect(JSON.parse(data!) as LiveRequest).toMatchObject({
      keyPrefix: web.prefix,
      routeAlias: 'relay/fast',
      status: 'ok',
    });
    expect(received).not.toContain('private');
  });

  it('needs a session and does not hold up the shutdown', async () => {
    const denied = await fetch(`${gateway.url}/admin/live`);
    expect(denied.status).toBe(401);

    const other = await startTestGateway({ createDb: createRealDb, createRedis: createRealRedis });
    const login = await fetch(`${other.url}/admin/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-relay-admin': '1' },
      body: JSON.stringify(TEST_ADMIN),
    });
    const stream = await fetch(`${other.url}/admin/live`, {
      headers: { cookie: login.headers.getSetCookie()[0]!.split(';')[0]! },
    });
    const text = stream.text();
    const startedAt = performance.now();
    await other.close();
    expect(await text).toContain('connected');
    expect(performance.now() - startedAt).toBeLessThan(3000);
  });
});
