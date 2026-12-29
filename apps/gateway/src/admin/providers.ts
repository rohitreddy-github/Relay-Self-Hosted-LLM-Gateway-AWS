import {
  modelInputSchema,
  providerInputSchema,
  type ProviderTestResult,
  type ProviderView,
} from '@relay/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { providerModels, providers } from '../db/schema.js';
import { RelayError } from '../lib/errors.js';
import { parseBody, parseId } from '../lib/validate.js';
import { createAdapter, createAgent, type ProviderRow } from '../providers/registry.js';
import { ProviderError } from '../providers/types.js';
import { explainConflicts, found } from './errors.js';
import type { AdminDependencies } from './index.js';

const TEST_TIMEOUT_MS = 10_000;

/** Without `apiKeyRef` the stored name stays, because the API never shows it. */
const providerUpdateSchema = providerInputSchema.extend({
  apiKeyRef: providerInputSchema.shape.apiKeyRef.unwrap().optional(),
});
const testSchema = z.object({ modelId: z.uuid().optional() }).default({});
const DUPLICATE_PROVIDER = { duplicate: 'There is already a provider with this name.' };
const DUPLICATE_MODEL = {
  duplicate: 'This provider already has this model.',
  missing: 'This provider does not exist.',
};

export function registerProviders(app: FastifyInstance, deps: AdminDependencies): void {
  const { db, circuits, getSecret, configChanged } = deps;

  const list = async (): Promise<ProviderView[]> => {
    const [providerRows, modelRows] = await Promise.all([
      db.select().from(providers).orderBy(asc(providers.name)),
      db.select().from(providerModels).orderBy(asc(providerModels.upstreamModel)),
    ]);
    return providerRows.map(({ apiKeyRef, createdAt: _createdAt, ...provider }) => ({
      ...provider,
      secretPresent: apiKeyRef === null ? null : getSecret(apiKeyRef) !== undefined,
      circuit: circuits.get(provider.name).state,
      models: modelRows
        .filter((model) => model.providerId === provider.id)
        .map(({ id, upstreamModel, inputPriceMicroPerMtok, outputPriceMicroPerMtok, enabled }) => ({
          id,
          upstreamModel,
          inputPriceMicroPerMtok,
          outputPriceMicroPerMtok,
          enabled,
        })),
    }));
  };
  const get = async (id: string) => found((await list()).find((provider) => provider.id === id));

  app.get('/providers', list);

  app.post('/providers', async (request, reply) => {
    const input = parseBody(providerInputSchema, request.body);
    const [created] = await explainConflicts(
      db.insert(providers).values(input).returning({ id: providers.id }),
      DUPLICATE_PROVIDER,
    );
    await configChanged();
    return reply.code(201).send(await get(found(created).id));
  });

  app.put('/providers/:id', async (request) => {
    const id = parseId(request.params);
    const { apiKeyRef, ...input } = parseBody(providerUpdateSchema, request.body);
    const [updated] = await explainConflicts(
      db
        .update(providers)
        .set({ ...input, ...(apiKeyRef !== undefined && { apiKeyRef }) })
        .where(eq(providers.id, id))
        .returning({ id: providers.id }),
      DUPLICATE_PROVIDER,
    );
    found(updated);
    await configChanged();
    return get(id);
  });

  app.delete('/providers/:id', async (request, reply) => {
    const id = parseId(request.params);
    const [deleted] = await db
      .delete(providers)
      .where(eq(providers.id, id))
      .returning({ id: providers.id });
    found(deleted);
    await configChanged();
    return reply.code(204).send();
  });

  app.post('/providers/:id/models', async (request, reply) => {
    const providerId = parseId(request.params);
    const input = parseBody(modelInputSchema, request.body);
    await explainConflicts(
      db.insert(providerModels).values({ ...input, providerId }),
      DUPLICATE_MODEL,
    );
    await configChanged();
    return reply.code(201).send(await get(providerId));
  });

  app.put('/models/:id', async (request) => {
    const id = parseId(request.params);
    const input = parseBody(modelInputSchema, request.body);
    const [updated] = await explainConflicts(
      db
        .update(providerModels)
        .set(input)
        .where(eq(providerModels.id, id))
        .returning({ providerId: providerModels.providerId }),
      DUPLICATE_MODEL,
    );
    const { providerId } = found(updated);
    await configChanged();
    return get(providerId);
  });

  app.delete('/models/:id', async (request, reply) => {
    const id = parseId(request.params);
    const [deleted] = await db
      .delete(providerModels)
      .where(eq(providerModels.id, id))
      .returning({ id: providerModels.id });
    found(deleted);
    await configChanged();
    return reply.code(204).send();
  });

  /** Also works for disabled providers, so that they can be tried before they get traffic. */
  app.post('/providers/:id/test', async (request) => {
    const id = parseId(request.params);
    const { modelId } = parseBody(testSchema, request.body ?? undefined);
    const [provider] = await db.select().from(providers).where(eq(providers.id, id));
    const [model] = await db
      .select()
      .from(providerModels)
      .where(
        and(
          eq(providerModels.providerId, found(provider).id),
          modelId ? eq(providerModels.id, modelId) : undefined,
        ),
      )
      .orderBy(asc(providerModels.upstreamModel))
      .limit(1);
    if (!model) {
      throw new RelayError('invalid_request', { message: 'Add a model to this provider first.' });
    }
    return testProvider(found(provider), model.upstreamModel, getSecret);
  });
}

/** Asks for a single token. */
async function testProvider(
  provider: ProviderRow,
  model: string,
  getSecret: AdminDependencies['getSecret'],
): Promise<ProviderTestResult> {
  const result = (ok: boolean, latencyMs: number, error: string | null) => ({
    ok,
    model,
    latencyMs: Math.round(latencyMs),
    error,
  });
  const apiKey = provider.apiKeyRef ? getSecret(provider.apiKeyRef) : undefined;
  if (provider.apiKeyRef && !apiKey) {
    return result(false, 0, 'The API key of this provider is not set in the environment.');
  }
  const agent = createAgent(provider);
  const signal = AbortSignal.timeout(TEST_TIMEOUT_MS);
  const startedAt = performance.now();
  try {
    const events = createAdapter(provider, apiKey, agent).chatStream(
      { model, messages: [{ role: 'user', content: 'Hi' }], maxTokens: 1 },
      { signal },
    );
    for await (const _event of events) break;
    return result(true, performance.now() - startedAt, null);
  } catch (error) {
    const elapsed = performance.now() - startedAt;
    if (signal.aborted) return result(false, elapsed, 'No answer within 10 seconds.');
    if (error instanceof ProviderError) return result(false, elapsed, error.message);
    throw error;
  } finally {
    await agent.destroy();
  }
}
