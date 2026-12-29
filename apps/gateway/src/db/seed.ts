import { hash } from '@node-rs/argon2';
import { eq } from 'drizzle-orm';
import { createApiKey } from '../lib/api-key.js';
import type { Db } from './client.js';
import {
  adminUsers,
  apiKeys,
  providerModels,
  providers,
  routes,
  routeTargets,
  teams,
} from './schema.js';

export interface SeedOptions {
  adminEmail: string;
  adminPassword: string;
  mockUrls: { 'mock-a': string; 'mock-b': string };
}

/** Real providers start disabled and without models, because their prices must be verified first. */
const PROVIDER_TEMPLATES = [
  ['openai', 'openai_compatible', 'https://api.openai.com/v1', 'OPENAI_API_KEY'],
  ['groq', 'openai_compatible', 'https://api.groq.com/openai/v1', 'GROQ_API_KEY'],
  ['gemini', 'gemini', 'https://generativelanguage.googleapis.com/v1beta', 'GEMINI_API_KEY'],
  ['anthropic', 'anthropic', 'https://api.anthropic.com', 'ANTHROPIC_API_KEY'],
  ['ollama', 'openai_compatible', 'http://localhost:11434/v1', null],
] as const;

/** Made-up prices in micro-USD per million tokens. */
const MOCK_PRICES = {
  'mock-a': { inputPriceMicroPerMtok: 500_000, outputPriceMicroPerMtok: 1_500_000 },
  'mock-b': { inputPriceMicroPerMtok: 100_000, outputPriceMicroPerMtok: 300_000 },
};

const ROUTES = [
  { alias: 'relay/fast', strategy: 'priority', description: 'mock-a first, then mock-b' },
  { alias: 'relay/cheap', strategy: 'cheapest', description: 'Lowest estimated cost first' },
  { alias: 'relay/balanced', strategy: 'weighted', description: '70% mock-a, 30% mock-b' },
] as const;

const TEAMS = ['web', 'support', 'research'];

/**
 * Fills an empty database with demo data. Running it again changes nothing, and returns no
 * keys because only their hashes are stored.
 */
export async function seed(db: Db, options: SeedOptions): Promise<Record<string, string>> {
  const passwordHash = await hash(options.adminPassword);

  return db.transaction(async (tx) => {
    await tx
      .insert(adminUsers)
      .values({ email: options.adminEmail.toLowerCase(), passwordHash })
      .onConflictDoNothing();

    await tx
      .insert(providers)
      .values(
        PROVIDER_TEMPLATES.map(([name, kind, baseUrl, apiKeyRef]) => ({
          name,
          kind,
          baseUrl,
          apiKeyRef,
          enabled: false,
        })),
      )
      .onConflictDoNothing();

    const modelIds: string[] = [];
    for (const name of ['mock-a', 'mock-b'] as const) {
      await tx
        .insert(providers)
        .values({ name, kind: 'mock', baseUrl: options.mockUrls[name] })
        .onConflictDoNothing();
      const [provider] = await tx.select().from(providers).where(eq(providers.name, name));
      if (!provider) throw new Error(`Provider ${name} was not created`);
      await tx
        .insert(providerModels)
        .values({ providerId: provider.id, upstreamModel: 'mock-model', ...MOCK_PRICES[name] })
        .onConflictDoNothing();
      const [model] = await tx
        .select()
        .from(providerModels)
        .where(eq(providerModels.providerId, provider.id));
      if (!model) throw new Error(`The model for ${name} was not created`);
      modelIds.push(model.id);
    }

    for (const route of ROUTES) {
      const [created] = await tx.insert(routes).values(route).onConflictDoNothing().returning();
      if (!created) continue;
      await tx.insert(routeTargets).values(
        modelIds.map((providerModelId, position) => ({
          routeId: created.id,
          providerModelId,
          position,
          weight: position === 0 ? 70 : 30,
        })),
      );
    }

    const keys: Record<string, string> = {};
    for (const name of TEAMS) {
      const [team] = await tx.insert(teams).values({ name }).onConflictDoNothing().returning();
      if (!team) continue;
      const { key, prefix, keyHash } = createApiKey();
      await tx.insert(apiKeys).values({ teamId: team.id, name: `${name}-demo`, prefix, keyHash });
      keys[name] = key;
    }
    return keys;
  });
}
