import type { UnifiedStreamEvent } from '@relay/shared';
import RedisMock from 'ioredis-mock';
import { pino } from 'pino';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Db } from '../db/client.js';
import { RelayError } from '../lib/errors.js';
import type { Target } from '../providers/registry.js';
import { ProviderError } from '../providers/types.js';
import { createTestDb } from '../testing/db.js';
import { answer, fakeRoute, fakeTarget } from '../testing/targets.js';
import { Circuits } from './circuits.js';
import { Router, type AttemptLog, type RouterOptions } from './execute.js';
import { LatencyTracker } from './latency.js';

let db: Db;
let closeDb: () => Promise<void>;
beforeAll(async () => {
  ({ db, close: closeDb } = await createTestDb());
});
afterAll(() => closeDb());

let circuits: Circuits;
let attempts: AttemptLog[];
let aborted: string[];
beforeEach(() => {
  circuits = new Circuits({
    db,
    redis: new RedisMock(),
    logger: pino({ level: 'silent' }),
    openMs: 15_000,
  });
  attempts = [];
  aborted = [];
});

type Behaviour = 'ok' | 'hang' | 'break' | number | ProviderError;

/** A number is the time to the first token in milliseconds. */
function target(provider: string, behaviour: Behaviour, values: Partial<Target> = {}): Target {
  async function* chatStream(
    _request: unknown,
    { signal }: { signal: AbortSignal },
  ): AsyncGenerator<UnifiedStreamEvent> {
    if (behaviour instanceof ProviderError) throw behaviour;
    if (typeof behaviour === 'number' || behaviour === 'hang') {
      await new Promise<void>((resolve, reject) => {
        if (typeof behaviour === 'number') setTimeout(resolve, behaviour);
        signal.addEventListener('abort', () => {
          aborted.push(provider);
          reject(signal.reason as Error);
        });
      });
    }
    if (behaviour === 'break') {
      yield { type: 'delta', text: provider };
      throw new ProviderError('network', 'broken');
    }
    yield* answer(provider);
  }
  return fakeTarget(provider, { adapter: { chatStream }, ttftTimeoutMs: 40, ...values });
}

const http = (status: number) => new ProviderError('http', 'secret text', { status });
const run = (
  targets: Target[],
  {
    signal = new AbortController().signal,
    ...options
  }: Partial<RouterOptions> & {
    signal?: AbortSignal;
  } = {},
) =>
  new Router({
    circuits,
    latency: new LatencyTracker(),
    maxAttempts: 3,
    budgetMs: 2000,
    ...options,
  }).execute(
    fakeRoute(
      'priority',
      targets.map((item, position) => ({ ...item, position })),
    ),
    { messages: [] },
    { estimate: { promptTokens: 1, completionTokens: 1 }, signal, attempts: (attempts = []) },
  );
const failed = (promise: Promise<unknown>) =>
  promise.then(
    () => expect.fail('should have failed'),
    (error: unknown) => error as RelayError,
  );
const read = async (source: { events: AsyncIterable<UnifiedStreamEvent> }) => {
  const events = [];
  for await (const event of source.events) events.push(event);
  return events;
};
const tried = () => attempts.map((attempt) => attempt.provider);

describe('failover', () => {
  it.each([
    ['a server error', http(500)],
    ['too many requests', http(429)],
    ['a broken connection', new ProviderError('network', 'x')],
    ['a wrong key', http(401)],
    ['a missing feature', new ProviderError('unsupported', 'x')],
  ])('uses the next provider after %s', async (_name, error) => {
    const source = await run([target('a', error), target('b', 'ok')]);
    expect(source.provider).toBe('b');
    expect(await read(source)).toHaveLength(2);
    expect(tried()).toEqual(['a', 'b']);
  });

  it('does not repeat a request that is wrong', async () => {
    const error = await failed(run([target('a', http(400)), target('b', 'ok')]));
    expect(error.code).toBe('upstream_error');
    expect(tried()).toEqual(['a']);
  });

  it('stops after the allowed attempts and names them without details', async () => {
    const targets = ['a', 'b', 'c', 'd'].map((name) => target(name, http(500)));
    const error = await failed(run(targets));
    expect(error).toMatchObject({ code: 'upstream_unavailable', status: 503 });
    expect(error.message).toBe('No provider could answer (a: HTTP 500, b: HTTP 500, c: HTTP 500).');
  });

  it('stops when the time is over and cancels what is running', async () => {
    const error = await failed(run([target('a', 'hang'), target('b', 'hang')], { budgetMs: 100 }));
    expect(error.code).toBe('upstream_unavailable');
    expect(aborted.toSorted()).toEqual(['a', 'b']);
  });

  it('reports a route without targets', async () => {
    expect((await failed(run([]))).code).toBe('no_healthy_provider');
  });

  it('moves on when all slots of a provider stay taken', async () => {
    const router = new Router({
      circuits,
      latency: new LatencyTracker(),
      maxAttempts: 3,
      budgetMs: 5000,
    });
    const route = fakeRoute('priority', [
      target('a', 'ok', { maxConcurrency: 1 }),
      target('b', 'ok', { position: 1 }),
    ]);
    const call = () =>
      router.execute(
        route,
        { messages: [] },
        {
          estimate: { promptTokens: 1, completionTokens: 1 },
          signal: new AbortController().signal,
          attempts: [],
        },
      );
    const first = await call();
    const second = await call();
    expect([first.provider, second.provider]).toEqual(['a', 'b']);
    expect(circuits.get('a').failureRate).toBe(0);
    await read(first);
    expect((await call()).provider).toBe('a');
  });
});

describe('hedging', () => {
  it('starts a second call when the first token is late, and cancels the slower one', async () => {
    const source = await run([target('a', 'hang'), target('b', 'ok')]);
    expect(source.provider).toBe('b');
    expect(tried()).toEqual(['a', 'b']);
    expect(aborted).toEqual(['a']);
    expect(source.waitedMs()).toBeGreaterThanOrEqual(35);
    expect(circuits.get('a').failureRate).toBe(1);
  });

  it('lets the first call win if it answers after all', async () => {
    const source = await run([target('a', 80), target('b', 'hang')]);
    expect(source.provider).toBe('a');
    expect(aborted).toEqual(['b']);
  });

  it('happens only once per request', async () => {
    const source = await run([target('a', 200), target('b', 'hang'), target('c', 'ok')]);
    expect(source.provider).toBe('a');
    expect(tried()).toEqual(['a', 'b']);
  });

  it('replaces a hedge that fails', async () => {
    const source = await run([target('a', 'hang'), target('b', http(500)), target('c', 'ok')]);
    expect(source.provider).toBe('c');
  });

  it('keeps waiting when there is no other provider', async () => {
    expect((await run([target('a', 80)])).provider).toBe('a');
  });
});

describe('circuits', () => {
  const failFiveTimes = async (item: Target) => {
    for (let i = 0; i < 5; i += 1) await failed(run([item]));
  };

  it('leaves out a provider that keeps failing', async () => {
    const a = target('a', http(500));
    await failFiveTimes(a);
    expect((await run([a, target('b', 'ok')])).provider).toBe('b');
    expect(tried()).toEqual(['b']);
  });

  it('opens at once for a wrong key', async () => {
    await run([target('a', http(403)), target('b', 'ok')]);
    expect(circuits.get('a').state).toBe('open');
  });

  it('stays closed for wrong requests and missing features', async () => {
    for (let i = 0; i < 6; i += 1) {
      await failed(run([target('a', http(422))]));
      await failed(run([target('a', new ProviderError('unsupported', 'x'))]));
    }
    expect(circuits.get('a').state).toBe('closed');
  });

  it('tries the provider that failed first when all circuits are open', async () => {
    circuits.get('b').open('test');
    await new Promise((resolve) => setTimeout(resolve, 5));
    circuits.get('a').open('test');
    const down = [target('a', http(500)), target('b', http(500))];
    expect((await failed(run(down))).code).toBe('no_healthy_provider');
    expect(tried()).toEqual(['b']);
    expect((await run([target('a', 'ok'), target('b', 'ok')])).provider).toBe('b');
    expect(circuits.get('b').state).toBe('half_open');
  });

  it('counts answers that break off', async () => {
    for (let i = 0; i < 5; i += 1) {
      await expect(run([target('a', 'break')]).then(read)).rejects.toThrow('broken');
    }
    expect(circuits.get('a').state).toBe('open');
  });

  it('does not count a client that leaves', async () => {
    const client = new AbortController();
    const gone = new RelayError('client_closed');
    const waiting = failed(run([target('a', 'hang')], { signal: client.signal }));
    await new Promise((resolve) => setTimeout(resolve, 10));
    client.abort(gone);
    expect(await waiting).toBe(gone);
    expect(aborted).toEqual(['a']);
    expect(circuits.get('a').failureRate).toBe(0);
  });
});
