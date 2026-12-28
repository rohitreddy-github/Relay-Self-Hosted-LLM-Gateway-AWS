import { verify } from '@node-rs/argon2';
import { cosineDistance, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { API_KEY_PATTERN, createApiKey, hashApiKey } from '../lib/api-key.js';
import { createTestDb } from '../testing/db.js';
import type { Db } from './client.js';
import {
  adminUsers,
  apiKeys,
  EMBEDDING_DIMENSIONS,
  providerModels,
  providers,
  routes,
  routeTargets,
  semanticCache,
  teams,
} from './schema.js';
import { seed } from './seed.js';

const options = {
  adminEmail: 'admin@relay.local',
  adminPassword: 'dev',
  mockUrls: { 'mock-a': 'http://a/v1', 'mock-b': 'http://b/v1' },
};

let db: Db;
let close: () => Promise<void>;
let keys: Record<string, string>;

beforeAll(async () => {
  ({ db, close } = await createTestDb());
  keys = await seed(db, options);
}, 30_000);
afterAll(() => close());

describe('createApiKey', () => {
  it('returns a well-formed key with matching prefix and hash', () => {
    const { key, prefix, keyHash } = createApiKey();
    expect(key).toMatch(API_KEY_PATTERN);
    expect(prefix).toMatch(/^rk_live_[0-9A-Za-z]{8}$/);
    expect(key.startsWith(prefix)).toBe(true);
    expect(keyHash).toBe(hashApiKey(key));
    expect(createApiKey().key).not.toBe(key);
  });
});

describe('seed', () => {
  it('creates an admin with a hashed password', async () => {
    const [admin] = await db.select().from(adminUsers);
    expect(admin?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(await verify(admin?.passwordHash ?? '', 'dev')).toBe(true);
  });

  it('returns one key per team and stores only hashes', async () => {
    expect(Object.keys(keys)).toEqual(['web', 'support', 'research']);
    const stored = await db.select().from(apiKeys);
    expect(stored.map((row) => row.keyHash).sort()).toEqual(
      Object.values(keys).map(hashApiKey).sort(),
    );
    for (const key of Object.values(keys)) expect(JSON.stringify(stored)).not.toContain(key);
    expect(stored[0]).toMatchObject({ piiMode: 'mask', cacheMode: 'semantic', allowedRoutes: [] });
  });

  it('enables only the mock providers', async () => {
    const enabled = await db.select().from(providers).where(eq(providers.enabled, true));
    expect(enabled.map((provider) => provider.name).sort()).toEqual(['mock-a', 'mock-b']);
  });

  it('orders route targets with mock-a first', async () => {
    const targets = await db
      .select({ provider: providers.name, weight: routeTargets.weight })
      .from(routeTargets)
      .innerJoin(routes, eq(routes.id, routeTargets.routeId))
      .innerJoin(providerModels, eq(providerModels.id, routeTargets.providerModelId))
      .innerJoin(providers, eq(providers.id, providerModels.providerId))
      .where(eq(routes.alias, 'relay/fast'))
      .orderBy(routeTargets.position);
    expect(targets).toEqual([
      { provider: 'mock-a', weight: 70 },
      { provider: 'mock-b', weight: 30 },
    ]);
  });

  it('changes nothing when run again', async () => {
    const count = async () => [
      await db.$count(teams),
      await db.$count(apiKeys),
      await db.$count(providers),
      await db.$count(routeTargets),
    ];
    const before = await count();
    expect(await seed(db, options)).toEqual({});
    expect(await count()).toEqual(before);
  });
});

describe('semantic_cache', () => {
  it('finds the nearest embedding by cosine distance', async () => {
    const axis = (i: number) => Array.from({ length: EMBEDDING_DIMENSIONS }, (_, j) => +(i === j));
    const row = (queryText: string, embedding: number[]) => ({
      namespace: 'global',
      routeAlias: 'relay/fast',
      contextHash: 'c',
      queryText,
      embedding,
      responseJson: {},
      promptTokens: 1,
      completionTokens: 1,
      costMicro: 1,
      expiresAt: new Date(Date.now() + 60_000),
    });
    await db.insert(semanticCache).values([row('x', axis(0)), row('y', axis(1))]);

    const distance = cosineDistance(semanticCache.embedding, axis(1));
    const [nearest] = await db
      .select({ queryText: semanticCache.queryText, similarity: sql<number>`1 - (${distance})` })
      .from(semanticCache)
      .orderBy(distance)
      .limit(1);
    expect(nearest).toEqual({ queryText: 'y', similarity: 1 });
  });
});
