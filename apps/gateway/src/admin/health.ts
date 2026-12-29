import type { ProviderHealth } from '@relay/shared';
import { and, asc, desc, eq, gte, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { providerHealthEvents, providerModels, providers, requests } from '../db/schema.js';
import type { AdminDependencies } from './index.js';

const RECENT_MS = 5 * 60_000;
const EVENTS_PER_PROVIDER = 20;

export function registerHealth(
  app: FastifyInstance,
  { db, circuits, latency }: AdminDependencies,
): void {
  app.get('/health/providers', async (): Promise<ProviderHealth[]> => {
    const [providerRows, modelRows, recent] = await Promise.all([
      db.select().from(providers).orderBy(asc(providers.name)),
      db.select().from(providerModels).orderBy(asc(providerModels.upstreamModel)),
      db
        .select({
          provider: requests.providerName,
          requests: sql<number>`count(*)`.mapWith(Number),
          errors: sql<number>`count(*) filter (where ${requests.status} = 'error')`.mapWith(Number),
        })
        .from(requests)
        .where(
          and(
            gte(requests.createdAt, new Date(Date.now() - RECENT_MS)),
            eq(requests.cache, 'none'),
          ),
        )
        .groupBy(requests.providerName),
    ]);
    return Promise.all(
      providerRows.map(async ({ id, name, enabled }) => {
        const events = await db
          .select()
          .from(providerHealthEvents)
          .where(eq(providerHealthEvents.providerName, name))
          .orderBy(desc(providerHealthEvents.id))
          .limit(EVENTS_PER_PROVIDER);
        const breaker = circuits.get(name);
        const usage = recent.find((row) => row.provider === name);
        return {
          provider: name,
          enabled,
          circuit: breaker.state,
          retryAt: breaker.retryAt === null ? null : new Date(breaker.retryAt).toISOString(),
          failureRate: breaker.failureRate,
          requests5m: usage?.requests ?? 0,
          errors5m: usage?.errors ?? 0,
          models: modelRows
            .filter((model) => model.providerId === id)
            .map(({ upstreamModel }) => {
              const stats = latency.get({ provider: name, upstreamModel });
              return {
                upstreamModel,
                averageTtftMs: stats?.averageMs ?? null,
                samples: stats?.samples ?? 0,
              };
            }),
          events: events.map(({ state, reason, createdAt }) => ({
            state,
            reason,
            createdAt: createdAt.toISOString(),
          })),
        };
      }),
    );
  });
}
