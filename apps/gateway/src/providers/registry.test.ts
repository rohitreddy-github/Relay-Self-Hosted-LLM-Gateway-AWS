import { eq } from 'drizzle-orm';
import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Db } from '../db/client.js';
import { providerModels, providers, routes, routeTargets } from '../db/schema.js';
import { seed } from '../db/seed.js';
import { createTestDb } from '../testing/db.js';
import { ProviderRegistry } from './registry.js';

const logger = pino({ level: 'silent' });
let db: Db;
let closeDb: () => Promise<void>;
let registry: ProviderRegistry;
let secrets: Record<string, string>;

const targets = (model: string) => registry.resolve(model)?.targets.map((t) => t.provider);
const setProvider = async (name: string, values: Partial<typeof providers.$inferInsert>) => {
  await db.update(providers).set(values).where(eq(providers.name, name));
  await registry.refresh();
};

beforeAll(async () => {
  ({ db, close: closeDb } = await createTestDb());
  await seed(db, {
    adminEmail: 'a@b.c',
    adminPassword: 'dev',
    mockUrls: { 'mock-a': 'http://a/v1', 'mock-b': 'http://b/v1' },
  });
  secrets = {};
  registry = new ProviderRegistry({ db, logger, getSecret: (ref) => secrets[ref] });
  await registry.start();
}, 30_000);
afterAll(async () => {
  await registry.close();
  await closeDb();
});

describe('ProviderRegistry', () => {
  it('loads the seeded routes with prices and weights', () => {
    expect(registry.listRoutes().map((route) => route.alias)).toEqual([
      'relay/balanced',
      'relay/cheap',
      'relay/fast',
    ]);
    expect(registry.resolve('relay/fast')).toMatchObject({
      strategy: 'priority',
      direct: false,
      targets: [
        {
          provider: 'mock-a',
          upstreamModel: 'mock-model',
          weight: 70,
          inputPriceMicroPerMtok: 500_000,
        },
        {
          provider: 'mock-b',
          upstreamModel: 'mock-model',
          weight: 30,
          inputPriceMicroPerMtok: 100_000,
        },
      ],
    });
  });

  it('resolves provider/model names and marks them as direct', () => {
    expect(registry.resolve('mock-b/mock-model')).toMatchObject({ direct: true });
    expect(targets('mock-b/mock-model')).toEqual(['mock-b']);
    expect(registry.resolve('mock-b/other')).toBeUndefined();
  });

  it('leaves out disabled providers and brings them back', async () => {
    await setProvider('mock-a', { enabled: false });
    expect(targets('relay/fast')).toEqual(['mock-b']);
    expect(registry.resolve('mock-a/mock-model')).toBeUndefined();
    await setProvider('mock-a', { enabled: true });
    expect(targets('relay/fast')).toEqual(['mock-a', 'mock-b']);
  });

  it('keeps the connection pool until the settings change', async () => {
    const adapter = () => registry.resolve('mock-a/mock-model')?.targets[0]?.adapter;
    const before = adapter();
    await registry.refresh();
    expect(adapter()).toBe(before);
    await setProvider('mock-a', { baseUrl: 'http://moved/v1' });
    expect(adapter()).not.toBe(before);
  });

  it('skips a provider until its key is set', async () => {
    const [groq] = await db.select().from(providers).where(eq(providers.name, 'groq'));
    const [model] = await db
      .insert(providerModels)
      .values({ providerId: groq!.id, upstreamModel: 'llama' })
      .returning();
    const [route] = await db.insert(routes).values({ alias: 'relay/groq' }).returning();
    await db.insert(routeTargets).values({ routeId: route!.id, providerModelId: model!.id });

    await setProvider('groq', { enabled: true });
    expect(targets('relay/groq')).toEqual([]);
    secrets.GROQ_API_KEY = 'k';
    await registry.refresh();
    expect(targets('relay/groq')).toEqual(['groq']);
  });

  it('keeps the last state when the database fails', async () => {
    const select = vi.spyOn(db, 'select').mockImplementation(() => {
      throw new Error('connection lost');
    });
    await expect(registry.refresh()).rejects.toThrow('connection lost');
    select.mockRestore();
    expect(targets('relay/fast')).toEqual(['mock-a', 'mock-b']);
    await registry.refresh();
  });
});
