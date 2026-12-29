import { asc, eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { providerHealthEvents, providers } from '../db/schema.js';
import { startTestGateway, type TestGateway } from '../testing/gateway.js';
import { createRealDb, createRealRedis } from '../testing/real-services.js';
import type { CircuitChange } from './circuit.js';
import { CIRCUIT_CHANNEL } from './circuits.js';

const OPEN_MS = 400;
const TTFT_TIMEOUT_MS = 300;

let gateway: TestGateway;
let subscriber: Redis;
const announced: CircuitChange[] = [];
beforeAll(async () => {
  gateway = await startTestGateway({
    createDb: createRealDb,
    createRedis: createRealRedis,
    circuitOpenMs: OPEN_MS,
  });
  await gateway.db.update(providers).set({ ttftTimeoutMs: TTFT_TIMEOUT_MS });
  await gateway.registry.refresh();
  subscriber = createRealRedis();
  if (subscriber.status !== 'ready') await new Promise((ready) => subscriber.once('ready', ready));
  await subscriber.subscribe(CIRCUIT_CHANNEL);
  subscriber.on('message', (_channel, message) => {
    announced.push(JSON.parse(message) as CircuitChange);
  });
});
afterAll(async () => {
  subscriber.disconnect();
  await gateway.close();
});
beforeEach(() => gateway.reset());

const ask = (extra: object = {}, signal?: AbortSignal) =>
  fetch(`${gateway.url}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${gateway.keys.web}`,
    },
    // A seed keeps the request out of the caches.
    body: JSON.stringify({
      model: 'relay/fast',
      seed: 1,
      messages: [{ role: 'user', content: 'Hi' }],
      ...extra,
    }),
    ...(signal && { signal }),
  });
const served = async () => {
  const response = await ask();
  await response.text();
  expect(response.status).toBe(200);
  return [response.headers.get('x-relay-provider'), response.headers.get('x-relay-attempts')];
};
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

it('serves requests from the next provider and returns to the first once it has recovered', async () => {
  await gateway.db.delete(providerHealthEvents);
  announced.length = 0;
  await gateway.control('mock-a', { down: true });
  for (let i = 0; i < 5; i += 1) expect(await served()).toEqual(['mock-b', '2']);
  expect(gateway.circuits.get('mock-a').state).toBe('open');
  expect(await served()).toEqual(['mock-b', '1']);
  expect(gateway.records[0]).toMatchObject({ attempts: 2, failover: true, status: 'ok' });
  expect(gateway.records[5]).toMatchObject({ attempts: 1, failover: false });

  await gateway.control('mock-a', { down: false });
  await pause(OPEN_MS);
  expect(await served()).toEqual(['mock-a', '1']);
  expect(gateway.circuits.get('mock-a').state).toBe('half_open');
  expect(await served()).toEqual(['mock-a', '1']);
  expect(gateway.circuits.get('mock-a').state).toBe('closed');

  const expected = ['open', 'half_open', 'closed'];
  await vi.waitFor(async () => {
    const events = await gateway.db
      .select()
      .from(providerHealthEvents)
      .where(eq(providerHealthEvents.providerName, 'mock-a'))
      .orderBy(asc(providerHealthEvents.createdAt), asc(providerHealthEvents.id));
    expect(events.map((event) => event.state)).toEqual(expected);
    expect(announced.map((change) => change.state)).toEqual(expected);
  });
});

it('races a second provider when the first token is late, and cancels the slow one', async () => {
  await gateway.control('mock-a', { ttft_ms: 6000 });
  const startedAt = performance.now();
  expect(await served()).toEqual(['mock-b', '2']);
  const elapsed = performance.now() - startedAt;
  expect(elapsed).toBeGreaterThanOrEqual(TTFT_TIMEOUT_MS - 5);
  expect(elapsed).toBeLessThan(2000);
  await vi.waitFor(async () =>
    expect(await gateway.stats('mock-a')).toMatchObject({ cancelled: 1, ok: 0 }),
  );
});

it('does not switch providers once the client has received text', async () => {
  await gateway.control('mock-a', { drop_after_tokens: 5 });
  const body = await (await ask({ stream: true })).text();
  expect(body).toContain('upstream_interrupted');
  expect(body.trimEnd().endsWith('data: [DONE]')).toBe(true);
  expect((await gateway.stats('mock-b')).total).toBe(0);
  await vi.waitFor(() =>
    expect(gateway.records[0]).toMatchObject({
      status: 'error',
      errorCode: 'upstream_interrupted',
      providerName: 'mock-a',
    }),
  );
});

it('cancels both running calls when the client leaves', async () => {
  await gateway.control('mock-a', { ttft_ms: 6000 });
  await gateway.control('mock-b', { ttft_ms: 6000 });
  await expect(ask({}, AbortSignal.timeout(TTFT_TIMEOUT_MS + 200))).rejects.toThrow();
  await vi.waitFor(async () => {
    expect((await gateway.stats('mock-a')).cancelled).toBe(1);
    expect((await gateway.stats('mock-b')).cancelled).toBe(1);
  });
  await vi.waitFor(() =>
    expect(gateway.records[0]).toMatchObject({ errorCode: 'client_closed', attempts: 2 }),
  );
});

it('names the providers that failed, without their messages', async () => {
  await gateway.control('mock-a', { status: 500 });
  await gateway.control('mock-b', { down: true });
  const response = await ask();
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({
    error: {
      code: 'upstream_unavailable',
      message: 'No provider could answer (mock-a: HTTP 500, mock-b: network error).',
    },
  });
  await vi.waitFor(() =>
    expect(gateway.records[0]).toMatchObject({ attempts: 2, providerName: 'mock-b' }),
  );
});

it('hides failures of single requests from clients', async () => {
  await gateway.control('mock-a', { fail_rate: 0.6 });
  const responses = await Promise.all(Array.from({ length: 40 }, () => ask()));
  expect(responses.map((response) => response.status)).toEqual(Array(40).fill(200));
  await Promise.all(responses.map((response) => response.text()));
});
