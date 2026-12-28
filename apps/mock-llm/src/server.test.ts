import { chatChunkSchema, chatResponseSchema, type ChatChunk } from '@relay/shared';
import type { FastifyInstance } from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildMockServer, type MockOptions, type MockStats } from './server.js';

const fast = { ttft_ms: 0, tokens_per_s: 10_000 };
let app: FastifyInstance | undefined;
afterEach(() => app?.close());

async function start(options: MockOptions = {}) {
  app = buildMockServer({ ...options, scenario: { ...fast, ...options.scenario } });
  const url = await app.listen({ port: 0, host: '127.0.0.1' });
  const post = (path: string, body: unknown, init: RequestInit = {}) =>
    fetch(url + path, {
      ...init,
      method: 'POST',
      body: JSON.stringify(body),
      headers: { 'content-type': 'application/json', ...init.headers },
    });
  return {
    post,
    chat: (extra: object = {}, init?: RequestInit) =>
      post('/v1/chat/completions', { ...question, ...extra }, init),
    get: async (path: string): Promise<unknown> => (await fetch(url + path)).json(),
    stats: async () => (await (await fetch(`${url}/__stats`)).json()) as MockStats,
  };
}

const question = { model: 'mock-model', messages: [{ role: 'user', content: 'What is Relay?' }] };

/** Reads a stream, keeping what arrived even when the connection breaks. */
async function readStream(response: Response) {
  const chunks: ChatChunk[] = [];
  let done = false;
  let broken = false;
  let buffer = '';
  try {
    for await (const bytes of response.body!.pipeThrough(new TextDecoderStream())) {
      buffer += bytes;
      const events = buffer.split('\n\n');
      buffer = events.pop() ?? '';
      for (const event of events) {
        const data = event.replace('data: ', '');
        if (data === '[DONE]') done = true;
        else chunks.push(chatChunkSchema.parse(JSON.parse(data)));
      }
    }
  } catch {
    broken = true;
  }
  const text = chunks.map((chunk) => chunk.choices[0]?.delta.content ?? '').join('');
  return { chunks, text, done, broken };
}

describe('answers', () => {
  it('returns a valid completion with matching usage', async () => {
    const { chat } = await start();
    const body = chatResponseSchema.parse(await (await chat({ max_tokens: 12 })).json());
    expect(body.choices[0]?.message.content?.split(' ')).toHaveLength(12);
    expect(body.choices[0]?.finish_reason).toBe('length');
    expect(body.usage).toEqual({ prompt_tokens: 3, completion_tokens: 12, total_tokens: 15 });
  });

  it('is deterministic per prompt and differs between prompts', async () => {
    const { chat } = await start();
    const ask = async (content: string) =>
      chatResponseSchema.parse(await (await chat({ messages: [{ role: 'user', content }] })).json())
        .choices[0]?.message.content;
    const first = await ask('one');
    expect(first?.split(' ')).toHaveLength(60);
    expect(await ask('one')).toBe(first);
    expect(await ask('two')).not.toBe(first);
  });

  it('repeats placeholders from the prompt', async () => {
    const { chat } = await start();
    const messages = [{ role: 'user', content: 'Write to ⟦EMAIL_1⟧ and ⟦PHONE_1⟧' }];
    const { text } = await readStream(await chat({ messages, stream: true }));
    expect(text).toMatch(/^⟦EMAIL_1⟧ ⟦PHONE_1⟧ /);
  });

  it('streams the same text it returns without streaming', async () => {
    const { chat } = await start();
    const whole = chatResponseSchema.parse(await (await chat()).json());
    const streamed = await readStream(await chat({ stream: true }));
    expect(streamed.text).toBe(whole.choices[0]?.message.content);
    expect(streamed.done).toBe(true);
    expect(streamed.chunks.at(-1)?.choices[0]?.finish_reason).toBe('stop');
  });

  it('sends usage in the stream only when asked', async () => {
    const { chat } = await start();
    const without = await readStream(await chat({ stream: true, max_tokens: 5 }));
    expect(without.chunks.every((chunk) => chunk.usage == null)).toBe(true);
    const withUsage = await readStream(
      await chat({ stream: true, max_tokens: 5, stream_options: { include_usage: true } }),
    );
    expect(withUsage.chunks.at(-1)).toMatchObject({ choices: [], usage: { total_tokens: 8 } });
  });

  it('rejects an invalid request with 400', async () => {
    const { post } = await start();
    expect((await post('/v1/chat/completions', { model: 'm' })).status).toBe(400);
  });

  it('returns unit-length embeddings', async () => {
    const { post } = await start();
    const response = await post('/v1/embeddings', { model: 'm', input: ['a', 'b'] });
    const { data } = (await response.json()) as { data: { embedding: number[] }[] };
    expect(data).toHaveLength(2);
    expect(data[0]?.embedding).toHaveLength(384);
    expect(Math.hypot(...(data[0]?.embedding ?? []))).toBeCloseTo(1);
    expect(data[0]?.embedding).not.toEqual(data[1]?.embedding);
  });
});

describe('scenarios', () => {
  it('waits for the first token and then keeps the configured speed', async () => {
    const { chat } = await start({ scenario: { ttft_ms: 200, tokens_per_s: 50 } });
    const startedAt = performance.now();
    const response = await chat({ stream: true, max_tokens: 16 });
    const reader = response.body!.getReader();
    await reader.read();
    const firstAt = performance.now() - startedAt;
    while (!(await reader.read()).done);
    const streaming = performance.now() - startedAt - firstAt;
    expect(firstAt).toBeGreaterThanOrEqual(190);
    // 15 gaps of 20 ms. The upper bound is loose because CI machines pause.
    expect(streaming).toBeGreaterThanOrEqual(250);
    expect(streaming).toBeLessThan(1500);
  });

  it('forces a status', async () => {
    const { chat, stats } = await start({ scenario: { status: 429 } });
    expect((await chat()).status).toBe(429);
    expect(await stats()).toMatchObject({ total: 1, ok: 0, failed: 1 });
  });

  it('fails the configured share of requests', async () => {
    // A successful request rolls twice: once for failure, once for jitter.
    const rolls = [0.1, 0.6, 0, 0.59];
    const { chat, stats } = await start({
      scenario: { fail_rate: 0.6 },
      random: () => rolls.shift() ?? 0.99,
    });
    const statuses = [];
    for (let i = 0; i < 3; i++) statuses.push((await chat({ max_tokens: 1 })).status);
    expect(statuses).toEqual([500, 200, 500]);
    expect(await stats()).toMatchObject({ total: 3, ok: 1, failed: 2 });
  });

  it('refuses connections while down and recovers', async () => {
    const { chat, post, stats } = await start();
    await post('/__control', { down: true });
    await expect(chat()).rejects.toThrow();
    await post('/__control', { down: false });
    expect((await chat()).status).toBe(200);
    expect(await stats()).toMatchObject({ refused: 1, ok: 1 });
  });

  it('drops the connection mid-stream', async () => {
    const { chat, stats } = await start({
      // Slow enough for fetch to hand over each token before it reports the broken connection.
      scenario: { drop_after_tokens: 5, tokens_per_s: 50 },
    });
    const result = await readStream(await chat({ stream: true }));
    expect(result.text.trim().split(' ')).toHaveLength(5);
    expect(result).toMatchObject({ broken: true, done: false });
    expect(await stats()).toMatchObject({ dropped: 1, cancelled: 0 });
  });

  it('stalls without closing, and counts the caller giving up as cancelled', async () => {
    const { chat, stats } = await start({ scenario: { stall_after_tokens: 3 } });
    const result = await readStream(
      await chat({ stream: true }, { signal: AbortSignal.timeout(300) }),
    );
    expect(result.text.trim().split(' ')).toHaveLength(3);
    expect(result).toMatchObject({ broken: true, done: false });
    await vi.waitFor(async () => expect(await stats()).toMatchObject({ cancelled: 1, ok: 0 }));
  });

  it('adds jitter to the first token', async () => {
    const { chat } = await start({ scenario: { latency_jitter_ms: 200 }, random: () => 0.99 });
    const startedAt = performance.now();
    await (await chat({ max_tokens: 1 })).text();
    expect(performance.now() - startedAt).toBeGreaterThanOrEqual(190);
  });

  it('reads overrides from headers only when allowed', async () => {
    const init = { headers: { 'x-mock-status': '503' } };
    const locked = await start();
    expect((await locked.chat({}, init)).status).toBe(200);
    await app?.close();
    const open = await start({ allowHeaderControl: true });
    expect((await open.chat({}, init)).status).toBe(503);
    expect((await open.chat()).status).toBe(200);
  });

  it('rejects unknown scenario settings and resets to the initial ones', async () => {
    const { post, get } = await start();
    expect((await post('/__control', { ttft: 1 })).status).toBe(400);
    await post('/__control', { ttft_ms: 900 });
    expect(await get('/__control')).toMatchObject({ ttft_ms: 900 });
    await post('/__reset', {});
    expect(await get('/__control')).toMatchObject({ ttft_ms: 0 });
  });

  it('records what it received', async () => {
    const { chat, get } = await start();
    await chat({ max_tokens: 1 });
    expect(await get('/__requests')).toEqual([{ ...question, max_tokens: 1 }]);
  });
});
