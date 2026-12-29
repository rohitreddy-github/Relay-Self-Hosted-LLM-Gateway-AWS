import { chatChunkSchema, chatResponseSchema, errorResponseSchema } from '@relay/shared';
import { eq } from 'drizzle-orm';
import OpenAI from 'openai';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { apiKeys } from '../db/schema.js';
import { hashApiKey } from '../lib/api-key.js';
import { announceKeyChange } from './auth.js';
import { startTestGateway, type TestGateway } from '../testing/gateway.js';

let gateway: TestGateway;
beforeAll(async () => {
  gateway = await startTestGateway();
}, 30_000);
afterAll(() => gateway.close());
beforeEach(() => gateway.reset());

const messages = [{ role: 'user' as const, content: 'What is Relay?' }];

function post(body: unknown, options: { key?: string | null; signal?: AbortSignal } = {}) {
  const key = options.key === undefined ? gateway.keys.web : options.key;
  return fetch(`${gateway.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(key && { authorization: `Bearer ${key}` }) },
    body: typeof body === 'string' ? body : JSON.stringify(body),
    ...(options.signal && { signal: options.signal }),
  });
}
const chat = (extra: object = {}, options?: Parameters<typeof post>[1]) =>
  post({ model: 'relay/fast', messages, ...extra }, options);
const errorCode = async (response: Response) =>
  errorResponseSchema.parse(await response.json()).error.code;
const sseData = (text: string) =>
  text
    .split('\n\n')
    .filter(Boolean)
    .map((event) => event.replace('data: ', ''));
const lastRecord = () => vi.waitFor(() => gateway.records.at(-1) ?? expect.fail('no record yet'));

describe('with the official OpenAI SDK', () => {
  const client = () =>
    new OpenAI({ baseURL: `${gateway.url}/v1`, apiKey: gateway.keys.web, maxRetries: 0 });

  it('answers without streaming', async () => {
    const completion = await client().chat.completions.create({
      model: 'relay/fast',
      messages,
      max_tokens: 20,
    });
    expect(completion.choices[0]?.message.content?.split(' ')).toHaveLength(20);
    expect(completion.usage).toMatchObject({ prompt_tokens: 3, completion_tokens: 20 });
  });

  it('streams the same answer', async () => {
    const whole = await client().chat.completions.create({ model: 'relay/fast', messages });
    const stream = await client().chat.completions.create({
      model: 'relay/fast',
      messages,
      stream: true,
      stream_options: { include_usage: true },
    });
    let text = '';
    let usage;
    for await (const chunk of stream) {
      text += chunk.choices[0]?.delta.content ?? '';
      usage = chunk.usage ?? usage;
    }
    expect(text).toBe(whole.choices[0]?.message.content);
    expect(usage).toEqual(whole.usage);
  });

  it('lists the routes as models', async () => {
    const { data } = await client().models.list();
    expect(data.map((model) => model.id)).toEqual(['relay/balanced', 'relay/cheap', 'relay/fast']);
  });

  it('raises typed errors', async () => {
    const wrong = new OpenAI({ baseURL: `${gateway.url}/v1`, apiKey: 'wrong', maxRetries: 0 });
    await expect(
      wrong.chat.completions.create({ model: 'relay/fast', messages }),
    ).rejects.toBeInstanceOf(OpenAI.AuthenticationError);
  });
});

describe('responses', () => {
  it('match the OpenAI schema and carry the relay headers', async () => {
    const response = await chat({ max_tokens: 5 });
    const body = chatResponseSchema.parse(await response.json());
    const requestId = response.headers.get('x-relay-request-id');
    expect(body).toMatchObject({ id: `chatcmpl-relay-${requestId}`, model: 'relay/fast' });
    expect(Object.fromEntries(response.headers)).toMatchObject({
      'x-relay-provider': 'mock-a',
      'x-relay-upstream-model': 'mock-model',
      'x-relay-cache': 'none',
      'x-relay-attempts': '1',
    });
  });

  it('match the chunk schema when streamed, and end with [DONE]', async () => {
    const response = await chat({ stream: true, max_tokens: 5 });
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('x-relay-provider')).toBe('mock-a');
    const data = sseData(await response.text());
    expect(data.pop()).toBe('[DONE]');
    const chunks = data.map((item) => chatChunkSchema.parse(JSON.parse(item)));
    expect(chunks[0]?.choices[0]?.delta.role).toBe('assistant');
    expect(chunks.slice(1).every((chunk) => !chunk.choices[0]?.delta.role)).toBe(true);
    expect(chunks.at(-1)?.choices[0]?.finish_reason).toBe('length');
    expect(chunks.every((chunk) => chunk.usage == null)).toBe(true);
  });

  it('arrive while the provider is still writing', async () => {
    await gateway.control('mock-a', { tokens_per_s: 20 });
    const reader = (await chat({ stream: true, max_tokens: 10 })).body!.getReader();
    const startedAt = performance.now();
    await reader.read();
    const first = performance.now() - startedAt;
    while (!(await reader.read()).done);
    expect(performance.now() - startedAt - first).toBeGreaterThan(300);
  });
});

describe('rejections', () => {
  it.each([
    ['no key', null, 'missing_api_key'],
    ['a malformed key', 'sk-123', 'invalid_api_key'],
    ['an unknown key', `rk_live_${'a'.repeat(32)}`, 'invalid_api_key'],
  ])('%s', async (_name, key, code) => {
    const response = await chat({}, { key });
    expect(response.status).toBe(401);
    expect(await errorCode(response)).toBe(code);
    expect(gateway.records).toEqual([]);
  });

  it('a revoked key', async () => {
    const where = eq(apiKeys.keyHash, hashApiKey(gateway.keys.research!));
    await gateway.db.update(apiKeys).set({ status: 'revoked' }).where(where);
    await announceKeyChange(gateway.redis);
    expect((await chat({}, { key: gateway.keys.research! })).status).toBe(401);
  });

  it.each([
    ['malformed JSON', '{', 400, 'invalid_request'],
    ['a missing field', { model: 'relay/fast' }, 400, 'invalid_request'],
    ['an unknown model', { model: 'relay/nope', messages }, 404, 'invalid_request'],
    ['a direct model name', { model: 'mock-a/mock-model', messages }, 403, 'route_not_allowed'],
    [
      'an image',
      {
        model: 'relay/fast',
        messages: [{ role: 'user', content: [{ type: 'image_url', image_url: { url: 'x' } }] }],
      },
      400,
      'unsupported_content',
    ],
  ])('%s', async (_name, body, status, code) => {
    const response = await post(body);
    expect(response.status).toBe(status);
    expect(await errorCode(response)).toBe(code);
    expect((await gateway.stats('mock-a')).total).toBe(0);
  });

  it('a route the key may not use, which is also hidden from the model list', async () => {
    const key = gateway.keys.support!;
    const allow = async (allowedRoutes: string[]) => {
      await gateway.db
        .update(apiKeys)
        .set({ allowedRoutes })
        .where(eq(apiKeys.keyHash, hashApiKey(key)));
      await announceKeyChange(gateway.redis);
    };
    await allow(['relay/cheap', 'mock-b/mock-model']);
    expect(await errorCode(await chat({}, { key }))).toBe('route_not_allowed');
    const direct = await chat({ model: 'mock-b/mock-model' }, { key });
    expect(direct.headers.get('x-relay-provider')).toBe('mock-b');
    const models = await fetch(`${gateway.url}/v1/models`, {
      headers: { authorization: `Bearer ${key}` },
    });
    expect(await models.json()).toMatchObject({ data: [{ id: 'relay/cheap' }] });
    await allow([]);
  });
});

describe('provider failures', () => {
  it.each([
    [500, 503, 'upstream_unavailable'],
    [400, 502, 'upstream_error'],
  ])('turns a provider %i into %i', async (upstream, status, code) => {
    await gateway.control('mock-a', { status: upstream });
    await gateway.control('mock-b', { status: upstream });
    const response = await chat({ stream: true });
    expect(response.status).toBe(status);
    expect(await errorCode(response)).toBe(code);
    expect(await lastRecord()).toMatchObject({
      status: 'error',
      errorCode: code,
      httpStatus: status,
    });
  });

  it('reports an interrupted stream inside the stream', async () => {
    await gateway.control('mock-a', { drop_after_tokens: 5, tokens_per_s: 50 });
    const response = await chat({ stream: true });
    const data = sseData(await response.text());
    expect(data).toHaveLength(7);
    expect(data.pop()).toBe('[DONE]');
    const error = errorResponseSchema.parse(JSON.parse(data.pop()!));
    expect(error.error.code).toBe('upstream_interrupted');
    expect(await lastRecord()).toMatchObject({
      status: 'error',
      errorCode: 'upstream_interrupted',
      tokensEstimated: true,
    });
    expect((await lastRecord()).completionTokens).toBeGreaterThan(0);
  });

  it.each([true, false])(
    'cancels the provider when the client leaves (stream: %s)',
    async (stream) => {
      await gateway.control('mock-a', { tokens_per_s: 20 });
      const signal = AbortSignal.timeout(300);
      await expect(chat({ stream }, { signal }).then((r) => r.text())).rejects.toThrow();
      await vi.waitFor(async () => {
        expect(await gateway.stats('mock-a')).toMatchObject({ cancelled: 1, ok: 0 });
      });
      const record = await lastRecord();
      expect(record).toMatchObject({ status: 'error', errorCode: 'client_closed' });
      expect(record.completionTokens).toBeGreaterThan(0);
    },
  );
});

describe('request records', () => {
  it('contain tokens and timings but no text', async () => {
    await gateway.control('mock-a', { ttft_ms: 100 });
    await (await chat({ max_tokens: 7 })).text();
    const record = await lastRecord();
    expect(record).toMatchObject({
      status: 'ok',
      httpStatus: 200,
      routeAlias: 'relay/fast',
      providerName: 'mock-a',
      promptTokens: 3,
      completionTokens: 7,
      // 3 tokens at $0.50 and 7 at $1.50 per million.
      costMicro: 12,
      tokensEstimated: false,
    });
    expect(record.ttftMs).toBeGreaterThanOrEqual(95);
    expect(record.upstreamMs).toBeGreaterThanOrEqual(95);
    expect(record.overheadMs).toBeLessThan(record.latencyMs - 90);
    expect(JSON.stringify(record)).not.toContain('What is Relay');
  });
});

describe('personal data', () => {
  const values = {
    email: 'priya@example.com',
    phone: '+91 98765 43210',
    card: '4111 1111 1111 1111',
    aadhaar: '5016 6131 8603',
    pan: 'ABCPE1234F',
  };
  const personal = {
    messages: [
      { role: 'system', content: `Support for ${values.email}` },
      { role: 'user', content: Object.values(values).join(' | ') },
    ],
  };
  const upstream = async () => JSON.stringify(await gateway.received('mock-a'));
  const setMode = async (key: string, piiMode: 'off' | 'mask' | 'block') => {
    await gateway.db
      .update(apiKeys)
      .set({ piiMode })
      .where(eq(apiKeys.keyHash, hashApiKey(key)));
    await announceKeyChange(gateway.redis);
  };

  it.each([false, true])(
    'never reaches the provider but returns to the client (stream: %s)',
    async (stream) => {
      const response = await chat({ ...personal, stream });
      const body = await response.text();
      const text = stream
        ? sseData(body)
            .filter((item) => item !== '[DONE]')
            .map((item) => chatChunkSchema.parse(JSON.parse(item)).choices[0]?.delta.content ?? '')
            .join('')
        : chatResponseSchema.parse(JSON.parse(body)).choices[0]?.message.content;
      // The mock provider repeats every placeholder it receives.
      expect(text?.startsWith(Object.values(values).join(' '))).toBe(true);
      expect(text).not.toContain('⟦');

      const received = await upstream();
      for (const value of Object.values(values)) expect(received).not.toContain(value);
      expect(received).toContain('⟦CARD_1⟧');
      expect(received).toContain('Keep placeholders exactly as written');
      expect(await lastRecord()).toMatchObject({ status: 'ok', piiMaskedCount: 5 });
      expect(JSON.stringify(gateway.records)).not.toContain(values.email);
    },
  );

  it('is refused in block mode and passed on in off mode', async () => {
    const key = gateway.keys.support!;
    await setMode(key, 'block');
    const refused = await chat(personal, { key });
    expect(refused.status).toBe(400);
    const body = await refused.text();
    expect(errorResponseSchema.parse(JSON.parse(body)).error.code).toBe('pii_detected');
    expect(body).not.toContain(values.email);
    expect((await gateway.stats('mock-a')).total).toBe(0);
    expect(await lastRecord()).toMatchObject({ status: 'rejected', errorCode: 'pii_detected' });

    await setMode(key, 'off');
    await chat(personal, { key });
    expect(await upstream()).toContain(values.email);
    await setMode(key, 'mask');
  });

  it('gets no system note when nothing was masked', async () => {
    await chat();
    expect(await gateway.received('mock-a')).toMatchObject([{ messages }]);
  });
});
