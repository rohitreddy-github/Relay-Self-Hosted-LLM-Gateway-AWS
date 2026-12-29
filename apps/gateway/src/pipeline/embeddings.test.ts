import { eq } from 'drizzle-orm';
import OpenAI from 'openai';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiKeys, EMBEDDING_DIMENSIONS } from '../db/schema.js';
import { hashApiKey } from '../lib/api-key.js';
import { startTestGateway, type TestGateway } from '../testing/gateway.js';
import { announceKeyChange } from './auth.js';

const embedded: string[] = [];
const vector = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, i) => (i === 0 ? 0.5 : 0));
let gateway: TestGateway;
let client: OpenAI;
beforeAll(async () => {
  gateway = await startTestGateway({
    embedder: {
      embed: (text) => {
        embedded.push(text);
        return Promise.resolve(vector);
      },
    },
  });
  client = new OpenAI({ baseURL: `${gateway.url}/v1`, apiKey: gateway.keys.web, maxRetries: 0 });
});
afterAll(() => gateway.close());
beforeEach(async () => {
  embedded.length = 0;
  await gateway.reset();
});
const lastRecord = () => vi.waitFor(() => gateway.records.at(-1) ?? expect.fail('no record'));

/** Lists by name what the web key may use, runs the test, and removes the limit again. */
async function allowing(allowedRoutes: string[], run: () => Promise<void>): Promise<void> {
  const allow = async (routes: string[]) => {
    await gateway.db
      .update(apiKeys)
      .set({ allowedRoutes: routes })
      .where(eq(apiKeys.keyHash, hashApiKey(gateway.keys.web!)));
    await announceKeyChange(gateway.redis);
  };
  await allow(allowedRoutes);
  try {
    await run();
  } finally {
    await allow([]);
  }
}

describe('POST /v1/embeddings', () => {
  it('uses the local model for the official SDK, which reads base64', async () => {
    const result = await client.embeddings.create({ model: 'relay/embed', input: ['one', 'two'] });
    expect(result.data.map((item) => item.index)).toEqual([0, 1]);
    expect(result.data[1]?.embedding).toHaveLength(EMBEDDING_DIMENSIONS);
    expect(result.data[1]?.embedding[0]).toBe(0.5);
    expect(result.usage.prompt_tokens).toBe(2);
    expect(await lastRecord()).toMatchObject({
      routeAlias: 'relay/embed',
      status: 'ok',
      providerName: null,
      promptTokens: 2,
      costMicro: 0,
    });
  });

  it('returns plain numbers on request', async () => {
    const result = await client.embeddings.create({
      model: 'relay/embed',
      input: 'one',
      encoding_format: 'float',
    });
    expect(result.data[0]?.embedding).toEqual(vector);
  });

  it('masks personal data', async () => {
    await client.embeddings.create({ model: 'relay/embed', input: ['mail a.b@example.com'] });
    expect(embedded).toEqual(['mail ⟦EMAIL_1⟧']);
    expect(await lastRecord()).toMatchObject({ piiMaskedCount: 1 });
  });

  it('calls a provider for other models', async () => {
    const result = await client.embeddings.create({
      model: 'relay/fast',
      input: ['one', 'two'],
      encoding_format: 'float',
    });
    expect(result.data).toHaveLength(2);
    expect(embedded).toEqual([]);
    const record = await lastRecord();
    expect(record).toMatchObject({ providerName: 'mock-a', attempts: 1, status: 'ok' });
    expect(record.upstreamMs).toBeGreaterThan(0);
  });

  it('lists the local model only for keys that may use it', async () => {
    const ids = async () => (await client.models.list()).data.map((model) => model.id);
    expect(await ids()).toContain('relay/embed');
    await allowing(['relay/fast'], async () => {
      expect(await ids()).toEqual(['relay/fast']);
      await expect(
        client.embeddings.create({ model: 'relay/embed', input: 'x' }),
      ).rejects.toMatchObject({ code: 'route_not_allowed' });
    });
  });

  it.each([
    [{ model: 'relay/embed', input: [] }, 400],
    [{ model: 'relay/embed', input: [1, 2] }, 400],
    [{ model: 'relay/embed', input: 'x', dimensions: 100 }, 400],
    [{ model: 'unknown', input: 'x' }, 404],
  ])('rejects %j', async (body, status) => {
    const response = await fetch(`${gateway.url}/v1/embeddings`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${gateway.keys.web}`,
      },
      body: JSON.stringify(body),
    });
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error: { code: 'invalid_request' } });
  });
});
