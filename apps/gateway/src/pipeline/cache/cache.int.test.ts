import { chatChunkSchema, chatResponseSchema } from '@relay/shared';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiKeys, routes } from '../../db/schema.js';
import { hashApiKey } from '../../lib/api-key.js';
import { startTestGateway, type TestGateway } from '../../testing/gateway.js';
import { createRealDb, createRealRedis } from '../../testing/real-services.js';
import { announceKeyChange } from '../auth.js';

let gateway: TestGateway;
beforeAll(async () => {
  gateway = await startTestGateway({ createDb: createRealDb, createRedis: createRealRedis });
});
afterAll(() => gateway.close());
beforeEach(() => gateway.reset());

const ask = async (content: string, extra: object = {}, key = gateway.keys.web!) => {
  const response = await fetch(`${gateway.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      model: 'relay/fast',
      messages: [{ role: 'user', content }],
      ...extra,
    }),
  });
  const body = await response.text();
  return { headers: response.headers, body, cache: response.headers.get('x-relay-cache') };
};
/** The entry is written right after the answer, so the next request has to wait for it. */
const askAndStore = async (...args: Parameters<typeof ask>) => {
  const result = await ask(...args);
  await vi.waitFor(async () => expect(await gateway.redis.keys('ec:*')).not.toEqual([]));
  return result;
};
const providerCalls = async () => (await gateway.stats('mock-a')).total;
const textOf = (body: string) =>
  chatResponseSchema.parse(JSON.parse(body)).choices[0]?.message.content;

describe('exact cache', () => {
  it('answers the same request without calling the provider again', async () => {
    const first = await askAndStore('What is Relay?');
    const second = await ask('  What is   Relay? ');
    expect([first.cache, second.cache]).toEqual(['none', 'exact']);
    expect(textOf(second.body)).toBe(textOf(first.body));
    expect(chatResponseSchema.parse(JSON.parse(second.body)).usage).toEqual(
      chatResponseSchema.parse(JSON.parse(first.body)).usage,
    );
    expect(second.headers.get('x-relay-provider')).toBe('cache');
    expect(await providerCalls()).toBe(1);

    await vi.waitFor(() => expect(gateway.records).toHaveLength(2));
    const [miss, hit] = gateway.records;
    expect(miss?.costMicro).toBeGreaterThan(0);
    expect(hit).toMatchObject({
      status: 'ok',
      cache: 'exact',
      providerName: null,
      attempts: 0,
      costMicro: 0,
      savedMicro: miss?.costMicro,
      upstreamMs: 0,
    });
    expect(hit?.overheadMs).toBe(hit?.latencyMs);
  });

  it('streams a cached answer as valid chunks', async () => {
    const first = await askAndStore('What is Relay?');
    const { cache, body } = await ask('What is Relay?', { stream: true });
    expect(cache).toBe('exact');
    const data = body.split('\n\n').filter(Boolean);
    expect(data.pop()).toBe('data: [DONE]');
    const chunks = data.map((item) => chatChunkSchema.parse(JSON.parse(item.slice(6))));
    expect(chunks.length).toBeGreaterThan(10);
    expect(chunks.map((chunk) => chunk.choices[0]?.delta.content ?? '').join('')).toBe(
      textOf(first.body),
    );
  });

  it('stores masked text and gives each client its own values back', async () => {
    const first = await askAndStore('Write to priya@example.com');
    const second = await ask('Write to rahul@example.com');
    expect(second.cache).toBe('exact');
    expect(textOf(first.body)).toContain('priya@example.com');
    expect(textOf(second.body)).toContain('rahul@example.com');
    expect(second.body).not.toContain('priya');
    const [key] = await gateway.redis.keys('ec:*');
    expect(await gateway.redis.get(key!)).toContain('⟦EMAIL_1⟧');
    expect(await gateway.redis.get(key!)).not.toContain('example.com');
  });

  it('keeps teams apart unless the route is global', async () => {
    const { support } = gateway.keys;
    await askAndStore('What is Relay?');
    expect((await ask('What is Relay?', {}, support)).cache).toBe('none');

    const setGlobal = async (globalCache: boolean) => {
      await gateway.db.update(routes).set({ globalCache }).where(eq(routes.alias, 'relay/fast'));
      await gateway.registry.refresh();
    };
    await setGlobal(true);
    await ask('Shared question');
    await vi.waitFor(async () => {
      expect((await ask('Shared question', {}, support)).cache).toBe('exact');
    });
    await setGlobal(false);
  });

  it('is skipped when the request or the key asks for it', async () => {
    await askAndStore('What is Relay?');
    expect((await ask('What is Relay?', { temperature: 1 })).cache).toBe('none');
    const setMode = async (cacheMode: 'off' | 'semantic') => {
      const key = hashApiKey(gateway.keys.web!);
      await gateway.db.update(apiKeys).set({ cacheMode }).where(eq(apiKeys.keyHash, key));
      await announceKeyChange(gateway.redis, key);
    };
    await setMode('off');
    await vi.waitFor(async () => expect((await ask('What is Relay?')).cache).toBe('none'));
    await setMode('semantic');
  });

  it('does not store failed or interrupted answers', async () => {
    await gateway.control('mock-a', { drop_after_tokens: 3 });
    await ask('What is Relay?', { stream: true });
    await gateway.control('mock-a', { drop_after_tokens: null });
    expect((await ask('What is Relay?')).cache).toBe('none');
  });
});
