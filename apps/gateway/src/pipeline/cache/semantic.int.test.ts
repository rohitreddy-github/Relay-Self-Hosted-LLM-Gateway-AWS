import { randomUUID } from 'node:crypto';
import { chatResponseSchema, type ChatMessage } from '@relay/shared';
import { eq } from 'drizzle-orm';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiKeys, semanticCache } from '../../db/schema.js';
import { LocalEmbedder } from '../../embeddings/local.js';
import { defaultModelDir } from '../../embeddings/model.js';
import { hashApiKey } from '../../lib/api-key.js';
import { startTestGateway, type TestGateway } from '../../testing/gateway.js';
import { createRealDb, createRealRedis } from '../../testing/real-services.js';
import { announceKeyChange } from '../auth.js';
import type { CachedAnswer } from './answer.js';
import type { CacheRequest } from './request.js';
import { SemanticCache, type SemanticCacheOptions } from './semantic.js';

const logger = pino({ level: 'silent' });
const embedder = new LocalEmbedder({ workers: 1, modelDir: defaultModelDir(), logger });
let gateway: TestGateway;
beforeAll(async () => {
  await embedder.start();
  gateway = await startTestGateway({
    createDb: createRealDb,
    createRedis: createRealRedis,
    embedder,
  });
});
afterAll(async () => {
  await gateway.close();
  await embedder.close();
});
beforeEach(() => gateway.reset());

const ask = async (messages: ChatMessage[], extra: object = {}) => {
  const response = await fetch(`${gateway.url}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${gateway.keys.web}`,
    },
    body: JSON.stringify({ model: 'relay/fast', messages, ...extra }),
  });
  const { choices } = chatResponseSchema.parse(await response.json());
  return {
    text: choices[0]?.message.content,
    cache: response.headers.get('x-relay-cache'),
    similarity: Number(response.headers.get('x-relay-cache-similarity')),
  };
};
const user = (content: string): ChatMessage => ({ role: 'user', content });
const stored = (count: number) =>
  vi.waitFor(async () => expect(await gateway.db.$count(semanticCache)).toBe(count));

describe('through the gateway', () => {
  it('answers a paraphrase from the cache', async () => {
    const first = await ask([user('What is the capital of France?')]);
    await stored(1);
    const second = await ask([user("Which city is France's capital?")]);
    expect(second).toMatchObject({ cache: 'semantic', text: first.text });
    expect(second.similarity).toBeGreaterThanOrEqual(0.9);
    expect((await gateway.stats('mock-a')).total).toBe(1);
    await vi.waitFor(() =>
      expect(gateway.records[1]).toMatchObject({
        cache: 'semantic',
        costMicro: 0,
        savedMicro: gateway.records[0]?.costMicro,
      }),
    );
    await vi.waitFor(async () => {
      const [row] = await gateway.db.select().from(semanticCache);
      expect(row).toMatchObject({ hits: 1, queryText: 'What is the capital of France?' });
      expect(row?.lastHitAt).toBeInstanceOf(Date);
    });
  });

  it('does not answer near-misses or questions in another context', async () => {
    const system = (content: string): ChatMessage => ({ role: 'system', content });
    await ask([system('Be brief.'), user('What is the capital of France?')]);
    await stored(1);
    const misses = [
      [system('Be brief.'), user('What is the capital of Germany?')],
      [system('Answer in French.'), user("Which city is France's capital?")],
      [user("Which city is France's capital?")],
      [system('Be brief.'), user('Hi'), user("Which city is France's capital?")],
    ];
    for (const messages of misses) expect((await ask(messages)).cache).toBe('none');
  });

  it('stores masked questions and restores values for each client', async () => {
    await ask([user('Please send an email to priya@example.com about the invoice')]);
    await stored(1);
    const [row] = await gateway.db.select().from(semanticCache);
    expect(JSON.stringify(row)).not.toContain('priya');
    const other = await ask([user('Please send an e-mail to rahul@example.com about the invoice')]);
    expect(other.cache).toBe('semantic');
    expect(other.text).toContain('rahul@example.com');
  });

  it('is not used by keys that allow only the exact cache', async () => {
    const key = hashApiKey(gateway.keys.web!);
    const setMode = async (cacheMode: 'exact' | 'semantic') => {
      await gateway.db.update(apiKeys).set({ cacheMode }).where(eq(apiKeys.keyHash, key));
      await announceKeyChange(gateway.redis, '*');
      await new Promise((resolve) => setTimeout(resolve, 100));
    };
    await setMode('exact');
    await ask([user('What is the capital of France?')]);
    expect((await ask([user("Which city is France's capital?")])).cache).toBe('none');
    expect(await gateway.db.$count(semanticCache)).toBe(0);
    await setMode('semantic');
  });
});

describe('SemanticCache', () => {
  const answer: CachedAnswer = {
    text: 'Paris',
    finish: 'stop',
    maxTokens: null,
    promptTokens: 1,
    completionTokens: 1,
    costMicro: 1,
    upstreamModel: 'm',
  };
  const request = (question: string, namespace = 'team'): CacheRequest => ({
    namespace,
    routeAlias: 'r',
    messages: [user(question)],
    params: { temperature: null, topP: null, stop: [], maxTokens: 'unset' },
    maxTokens: null,
  });
  const create = (options: Partial<SemanticCacheOptions> = {}) =>
    new SemanticCache({
      db: gateway.db,
      embedder,
      logger,
      threshold: 0.9,
      ttlSeconds: 60,
      maxRowsPerNamespace: 1000,
      ...options,
    });

  it('respects the threshold of the route', async () => {
    const cache = create();
    await cache.store(request('What is the capital of France?'), answer);
    const paraphrase = request("Which city is France's capital?");
    expect(await cache.find(paraphrase, null)).toMatchObject({ answer });
    expect(await cache.find(paraphrase, 0.99)).toBeUndefined();
  });

  it('stores near-duplicates only when they mean something else', async () => {
    const cache = create();
    await cache.store(request('How do I read a file in C#?'), answer);
    await cache.store(request('How do I read a file in C#'), answer);
    expect(await gateway.db.$count(semanticCache)).toBe(1);
    await cache.store(request('How do I read a file in C++?'), answer);
    expect(await gateway.db.$count(semanticCache)).toBe(2);
  });

  it('ignores expired entries and removes them', async () => {
    const cache = create({ ttlSeconds: 0 });
    await cache.store(request('hello'), answer);
    expect(await cache.find(request('hello'), null)).toBeUndefined();
    await cache.cleanUp();
    expect(await gateway.db.$count(semanticCache)).toBe(0);
  });

  it('keeps the most recently used entries of a namespace that is too big', async () => {
    const cache = create({ maxRowsPerNamespace: 2 });
    for (const text of ['apples', 'train times', 'tax rules']) {
      await cache.store(request(text), answer);
    }
    await cache.store(request('other team', 'team-2'), answer);
    expect(await cache.find(request('apples'), null)).toBeDefined();
    await vi.waitFor(async () => {
      const [hit] = await gateway.db.select().from(semanticCache).where(eq(semanticCache.hits, 1));
      expect(hit?.queryText).toBe('apples');
    });
    await cache.cleanUp();
    const rows = await gateway.db.select().from(semanticCache);
    expect(rows.map((row) => row.queryText).sort()).toEqual(['apples', 'other team', 'tax rules']);
  });

  it('counts as a miss when the embedding takes too long', async () => {
    const slow = create({ embedder: { embed: () => new Promise(() => {}) } });
    const startedAt = performance.now();
    expect(await slow.find(request('hello'), null)).toBeUndefined();
    expect(performance.now() - startedAt).toBeLessThan(200);
  });

  it('finds an entry of a small team among many entries of others', async () => {
    const vector = (seed: number) => {
      const values = Array.from({ length: 384 }, (_, i) => Math.sin(seed * (i + 1)));
      const norm = Math.hypot(...values);
      return values.map((value) => value / norm);
    };
    const target = await embedder.embed('What is the capital of France?');
    // The neighbours are even closer to the question, but belong to another team.
    const rows = Array.from({ length: 1500 }, (_, i) => ({
      id: randomUUID(),
      namespace: 'big-team',
      routeAlias: 'r',
      contextHash: 'x',
      queryText: 'noise',
      embedding: vector(i + 1).map((value, j) => (target[j] ?? 0) + value * 0.01),
      responseJson: {},
      promptTokens: 0,
      completionTokens: 0,
      costMicro: 0,
      expiresAt: new Date(Date.now() + 60_000),
    }));
    for (let i = 0; i < rows.length; i += 500) {
      await gateway.db.insert(semanticCache).values(rows.slice(i, i + 500));
    }
    const cache = create();
    await cache.store(request("Which city is France's capital?"), answer);
    await gateway.db.execute('analyze semantic_cache');
    expect(await cache.find(request('What is the capital of France?'), null)).toBeDefined();
  });
});
