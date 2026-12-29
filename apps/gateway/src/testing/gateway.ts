import { buildMockServer, type MockStats } from '@relay/mock-llm/server';
import type { FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import RedisMock from 'ioredis-mock';
import { pino } from 'pino';
import { registerAdminRoutes } from '../admin/index.js';
import { LiveFeed } from '../admin/live.js';
import { buildApp } from '../app.js';
import type { Db } from '../db/client.js';
import { semanticCache as semanticCacheTable } from '../db/schema.js';
import { seed } from '../db/seed.js';
import type { Embedder } from '../embeddings/local.js';
import { Authenticator } from '../pipeline/auth.js';
import { BudgetGuard } from '../pipeline/budgets.js';
import { ExactCache } from '../pipeline/cache/exact.js';
import { SemanticCache } from '../pipeline/cache/semantic.js';
import { registerPublicRoutes } from '../pipeline/chat.js';
import { RateLimiter } from '../pipeline/rate-limits.js';
import type { RequestRecord } from '../pipeline/record.js';
import { ProviderRegistry } from '../providers/registry.js';
import { Events } from '../redis/events.js';
import { Circuits } from '../router/circuits.js';
import { Router } from '../router/execute.js';
import { LatencyTracker } from '../router/latency.js';
import { createTestDb } from './db.js';

export const TEST_ADMIN = { email: 'admin@example.com', password: 'correct horse' };

type MockName = 'mock-a' | 'mock-b';

export interface TestGateway {
  url: string;
  db: Db;
  redis: Redis;
  keys: Record<string, string>;
  registry: ProviderRegistry;
  circuits: Circuits;
  records: RequestRecord[];
  /** Changes a mock provider's behaviour until `reset` is called. */
  control: (mock: MockName, scenario: object) => Promise<void>;
  stats: (mock: MockName) => Promise<MockStats>;
  received: (mock: MockName) => Promise<unknown[]>;
  reset: () => Promise<void>;
  close: () => Promise<void>;
}

export interface TestServices {
  createDb?: () => Promise<{ db: Db; close: () => Promise<void> }>;
  createRedis?: () => Redis;
  /** How long a circuit stays open. */
  circuitOpenMs?: number;
  /** Without it, the semantic cache never finds anything. */
  embedder?: Embedder;
}

/** A gateway on a real port with an in-process database and two mock providers. */
export async function startTestGateway(services: TestServices = {}): Promise<TestGateway> {
  const { db, close: closeDb } = await (services.createDb ?? createTestDb)();
  const redis = services.createRedis?.() ?? new RedisMock();
  const scenario = { ttft_ms: 5, tokens_per_s: 2000 };
  const mocks: Record<MockName, FastifyInstance> = {
    'mock-a': buildMockServer({ name: 'mock-a', scenario }),
    'mock-b': buildMockServer({ name: 'mock-b', scenario }),
  };
  const listen = (app: FastifyInstance) => app.listen({ port: 0, host: '127.0.0.1' });
  const mockUrls = {
    'mock-a': `${await listen(mocks['mock-a'])}/v1`,
    'mock-b': `${await listen(mocks['mock-b'])}/v1`,
  };
  const keys = await seed(db, {
    adminEmail: TEST_ADMIN.email,
    adminPassword: TEST_ADMIN.password,
    mockUrls,
  });

  const logger = pino({ level: 'silent' });
  const registry = new ProviderRegistry({ db, logger, getSecret: () => undefined });
  await registry.start();
  const authenticator = new Authenticator(db, logger);
  await authenticator.start(redis);
  const semanticCache = new SemanticCache({
    db,
    embedder: services.embedder ?? { embed: () => Promise.reject(new Error('no embedder')) },
    logger,
    threshold: 0.9,
    ttlSeconds: 60,
    maxRowsPerNamespace: 1000,
  });
  let skippedMs = 0;
  const circuits = new Circuits({
    db,
    redis,
    logger,
    openMs: services.circuitOpenMs ?? 15_000,
    now: () => Date.now() + skippedMs,
  });
  const latency = new LatencyTracker();
  const events = new Events(redis, logger);
  const exactCache = new ExactCache(redis, logger, 60);
  const live = new LiveFeed(events);
  const records: RequestRecord[] = [];
  const app = buildApp({ logger });
  registerPublicRoutes(app, {
    authenticator,
    registry,
    router: new Router({
      circuits,
      latency,
      maxAttempts: 3,
      budgetMs: 20_000,
    }),
    rateLimiter: new RateLimiter(redis, logger),
    budgets: new BudgetGuard(redis, logger),
    piiSystemNote: true,
    exactCache,
    semanticCache,
    localEmbedder: services.embedder,
    cacheMaxTemperature: 0.3,
    onFinished: (record, auth) => {
      records.push(record);
      live.publish(record, auth);
    },
  });
  registerAdminRoutes(app, {
    db,
    redis,
    events,
    logger,
    registry,
    circuits,
    latency,
    exactCache,
    semanticCache,
    live,
    getSecret: (ref) => (ref === 'PRESENT_API_KEY' ? 'dummy' : undefined),
    sessionSecret: 'test-only-secret-test-only-secret',
    secureCookie: false,
  });
  await events.start();
  const url = await listen(app);

  const control = async (mock: MockName, payload: object) => {
    const response = await mocks[mock].inject({ method: 'POST', url: '/__control', payload });
    if (response.statusCode !== 200) throw new Error(response.body);
  };
  return {
    url,
    db,
    redis,
    keys,
    registry,
    circuits,
    records,
    control,
    stats: async (mock) => (await mocks[mock].inject('/__stats')).json<MockStats>(),
    received: async (mock) => (await mocks[mock].inject('/__requests')).json<unknown[]>(),
    reset: async () => {
      for (const mock of Object.values(mocks))
        await mock.inject({ method: 'POST', url: '/__reset' });
      const cached = await redis.keys('ec:*');
      if (cached.length > 0) await redis.del(cached);
      await db.delete(semanticCacheTable);
      // Moves the clock forward until open circuits accept trials and old failures are forgotten.
      for (const mock of Object.keys(mocks)) {
        skippedMs += 600_000;
        circuits.get(mock).acquire()?.success();
        circuits.get(mock).acquire()?.success();
      }
      skippedMs += 600_000;
      records.length = 0;
    },
    close: async () => {
      await app.close();
      await registry.close();
      await Promise.all(Object.values(mocks).map((mock) => mock.close()));
      authenticator.close();
      events.close();
      redis.disconnect();
      await closeDb();
    },
  };
}
