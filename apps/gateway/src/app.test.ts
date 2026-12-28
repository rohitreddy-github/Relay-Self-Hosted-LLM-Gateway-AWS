import { errorResponseSchema } from '@relay/shared';
import { pino } from 'pino';
import { describe, expect, it } from 'vitest';
import { buildApp, type AppOptions } from './app.js';
import { RelayError } from './lib/errors.js';
import { closeGracefully } from './lib/shutdown.js';

const build = (options: Partial<AppOptions> = {}) =>
  buildApp({ logger: pino({ level: 'silent' }), ...options });

describe('health endpoints', () => {
  it('reports liveness', async () => {
    const response = await build().inject('/healthz');
    expect(response.json()).toEqual({ status: 'ok' });
  });

  it('is ready only when every check passes', async () => {
    const up = () => Promise.resolve();
    const down = () => Promise.reject(new Error('connection refused at 10.0.0.1'));
    expect((await build({ readyChecks: { redis: up } }).inject('/readyz')).statusCode).toBe(200);

    const response = await build({ readyChecks: { redis: up, database: down } }).inject('/readyz');
    expect(response.statusCode).toBe(503);
    expect(response.json()).toEqual({
      status: 'unavailable',
      checks: { redis: 'ok', database: 'failed' },
    });
  });

  it('fails a check that never answers', async () => {
    const app = build({ readyChecks: { database: () => new Promise(() => {}) } });
    expect((await app.inject('/readyz')).statusCode).toBe(503);
  });
});

describe('errors', () => {
  it('returns relay errors in the OpenAI shape with their headers', async () => {
    const app = build();
    app.get('/limited', () => {
      throw new RelayError('rate_limited', { headers: { 'retry-after': '3' } });
    });
    const response = await app.inject('/limited');
    expect(response.statusCode).toBe(429);
    expect(response.headers['retry-after']).toBe('3');
    const body = errorResponseSchema.parse(response.json());
    expect(body.error).toMatchObject({ code: 'rate_limited', type: 'rate_limit_error' });
    expect(body.relay_request_id).toBe(response.headers['x-relay-request-id']);
  });

  it('hides the details of unexpected errors', async () => {
    const app = build();
    app.get('/broken', () => {
      throw new Error('password is hunter2');
    });
    const response = await app.inject('/broken');
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain('hunter2');
    expect(errorResponseSchema.parse(response.json()).error.code).toBe('internal_error');
  });

  it('reports malformed JSON and unknown endpoints as invalid requests', async () => {
    const app = build();
    app.post('/echo', (request) => request.body);
    const headers = { 'content-type': 'application/json' };
    const malformed = await app.inject({ method: 'POST', url: '/echo', headers, payload: '{' });
    expect(malformed.statusCode).toBe(400);
    expect(errorResponseSchema.parse(malformed.json()).error.code).toBe('invalid_request');

    const unknown = await app.inject('/nope?key=secret');
    expect(unknown.statusCode).toBe(404);
    expect(unknown.body).not.toContain('secret');
  });
});

describe('closeGracefully', () => {
  async function withRunningRequest(durationMs: number, timeoutMs: number) {
    const app = build();
    let started = () => {};
    const running = new Promise<void>((resolve) => (started = resolve));
    app.get('/slow', async () => {
      started();
      await new Promise((resolve) => setTimeout(resolve, durationMs));
      return 'done';
    });
    const url = await app.listen({ port: 0, host: '127.0.0.1' });
    const answer = fetch(`${url}/slow`).then(
      (response) => response.text(),
      () => 'cut off',
    );
    await running;
    return { result: await closeGracefully(app, timeoutMs), answer: await answer };
  }

  it('lets running requests finish', async () => {
    expect(await withRunningRequest(100, 5000)).toEqual({ result: 'clean', answer: 'done' });
  });

  it('cuts requests that outlast the timeout', async () => {
    expect(await withRunningRequest(1500, 100)).toEqual({ result: 'forced', answer: 'cut off' });
  });
});
