import type { ServerResponse } from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';
import { chatRequestSchema, messageText, type ChatRequest } from '@relay/shared';
import Fastify, { type FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  defaultScenario,
  scenarioFromHeaders,
  scenarioSchema,
  type Scenario,
} from './scenarios.js';
import { fakeEmbedding, generateTokens, tokenize } from './text.js';

export interface MockOptions {
  name?: string;
  scenario?: Partial<Scenario>;
  allowHeaderControl?: boolean;
  /** Replaces the dice roll behind `fail_rate` and jitter in tests. */
  random?: () => number;
}

export interface MockStats {
  name: string;
  total: number;
  ok: number;
  failed: number;
  refused: number;
  dropped: number;
  /** The caller went away before the answer was complete. */
  cancelled: number;
}

const DEFAULT_TOKENS = 60;
const MAX_RECORDED_REQUESTS = 100;

const embeddingsSchema = z.object({
  model: z.string(),
  input: z.union([z.string(), z.array(z.string()).min(1)]),
});

const errorBody = (message: string, type: string) => ({
  error: { message, type, code: null, param: null },
});

export function buildMockServer(options: MockOptions = {}): FastifyInstance {
  const { name = 'mock', allowHeaderControl = false, random = Math.random } = options;
  const initial: Scenario = { ...defaultScenario, ...options.scenario };
  let scenario = initial;
  let recorded: unknown[] = [];
  const emptyStats = (): MockStats => ({
    name,
    total: 0,
    ok: 0,
    failed: 0,
    refused: 0,
    dropped: 0,
    cancelled: 0,
  });
  let stats = emptyStats();
  let nextId = 1;

  // Open streams and stalled requests must not keep the process alive on shutdown.
  const app = Fastify({ forceCloseConnections: true });

  app.setErrorHandler((error, _request, reply) => {
    const status = error instanceof z.ZodError ? 400 : 500;
    const message = error instanceof Error ? error.message : 'Unknown error';
    return reply.code(status).send(errorBody(message, 'invalid_request_error'));
  });

  app.addHook('onRequest', async (request, reply) => {
    if (scenario.down && request.url.startsWith('/v1/')) {
      stats.total += 1;
      stats.refused += 1;
      reply.hijack();
      request.raw.socket.destroy();
    }
    return Promise.resolve();
  });

  app.get('/healthz', () => ({ status: 'ok', name }));
  app.get('/__stats', () => stats);
  app.get('/__requests', () => recorded);
  app.get('/__control', () => scenario);
  app.post('/__control', (request) => {
    scenario = { ...scenario, ...scenarioSchema.partial().parse(request.body) };
    return scenario;
  });
  app.post('/__reset', () => {
    scenario = initial;
    recorded = [];
    stats = emptyStats();
    return scenario;
  });

  app.get('/v1/models', () => ({
    object: 'list',
    data: [{ id: 'mock-model', object: 'model', created: 0, owned_by: name }],
  }));

  app.post('/v1/embeddings', (request) => {
    const { model, input } = embeddingsSchema.parse(request.body);
    const inputs = typeof input === 'string' ? [input] : input;
    const tokens = inputs.reduce((sum, text) => sum + tokenize(text).length, 0);
    return {
      object: 'list',
      model,
      data: inputs.map((text, index) => ({
        object: 'embedding',
        index,
        embedding: fakeEmbedding(text),
      })),
      usage: { prompt_tokens: tokens, total_tokens: tokens },
    };
  });

  app.post('/v1/chat/completions', async (request, reply) => {
    stats.total += 1;
    recorded = [...recorded, request.body].slice(-MAX_RECORDED_REQUESTS);

    const body = chatRequestSchema.parse(request.body);
    const active = allowHeaderControl
      ? { ...scenario, ...scenarioFromHeaders(request.headers) }
      : scenario;

    const forced = active.status ?? (random() < active.fail_rate ? 500 : null);
    if (forced !== null) {
      stats.failed += 1;
      return reply.code(forced).send(errorBody(`Simulated ${forced} from ${name}`, 'mock_error'));
    }

    reply.hijack();
    const outcome = await answer(reply.raw, body, active, {
      id: `chatcmpl-${name}-${nextId++}`,
      jitterMs: random() * active.latency_jitter_ms,
    });
    stats[outcome] += 1;
  });

  return app;
}

type Outcome = 'ok' | 'dropped' | 'cancelled';

/** Writes one answer at the configured speed and reports how the request ended. */
async function answer(
  res: ServerResponse,
  body: ChatRequest,
  scenario: Scenario,
  { id, jitterMs }: { id: string; jitterMs: number },
): Promise<Outcome> {
  const closed = new AbortController();
  res.once('close', () => closed.abort());

  const lastUser = body.messages.findLast((message) => message.role === 'user');
  const limit = body.max_completion_tokens ?? body.max_tokens;
  const tokens = generateTokens(lastUser ? messageText(lastUser) : '', limit ?? DEFAULT_TOKENS);
  const finishReason = limit ? 'length' : 'stop';
  const promptTokens = body.messages.reduce((sum, m) => sum + tokenize(messageText(m)).length, 0);
  const usage = {
    prompt_tokens: promptTokens,
    completion_tokens: tokens.length,
    total_tokens: promptTokens + tokens.length,
  };
  const base = { id, created: Math.floor(Date.now() / 1000), model: body.model };

  const send = (choices: unknown[], extra: object = {}) =>
    res.write(
      `data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices, ...extra })}\n\n`,
    );

  const firstTokenAt = performance.now() + scenario.ttft_ms + jitterMs;
  const waitUntil = async (time: number) => {
    const delay = time - performance.now();
    if (delay > 0) await sleep(delay, undefined, { signal: closed.signal });
    else closed.signal.throwIfAborted();
  };

  try {
    if (body.stream) {
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.flushHeaders();
    }
    for (const [i, token] of tokens.entries()) {
      // Scheduling from the start keeps the average speed right despite coarse timers.
      await waitUntil(firstTokenAt + (i * 1000) / scenario.tokens_per_s);
      if (i === scenario.drop_after_tokens) {
        // Ends the socket, not the response: sent tokens arrive, the final chunk never does.
        res.socket?.end();
        return 'dropped';
      }
      if (i === scenario.stall_after_tokens) {
        await sleep(2 ** 31 - 1, undefined, { signal: closed.signal });
      }
      if (body.stream) {
        const delta = i === 0 ? { role: 'assistant', content: token } : { content: token };
        send([{ index: 0, delta, finish_reason: null }]);
      }
    }
  } catch (error) {
    if (closed.signal.aborted) return 'cancelled';
    throw error;
  }

  if (body.stream) {
    send([{ index: 0, delta: {}, finish_reason: finishReason }]);
    if (body.stream_options?.include_usage) send([], { usage });
    res.end('data: [DONE]\n\n');
  } else {
    const message = { role: 'assistant', content: tokens.join('') };
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(
      JSON.stringify({
        ...base,
        object: 'chat.completion',
        choices: [{ index: 0, message, finish_reason: finishReason }],
        usage,
      }),
    );
  }
  return 'ok';
}
