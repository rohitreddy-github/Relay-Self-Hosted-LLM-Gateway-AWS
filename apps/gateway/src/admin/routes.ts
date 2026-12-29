import {
  previewInputSchema,
  routeInputSchema,
  type PreviewTarget,
  type RouteView,
} from '@relay/shared';
import { asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import type { Db } from '../db/client.js';
import { providerModels, providers, routes, routeTargets } from '../db/schema.js';
import { parseBody, parseId } from '../lib/validate.js';
import { costMicro } from '../pricing/cost.js';
import { orderTargets } from '../router/select.js';
import { explainConflicts, found } from './errors.js';
import type { AdminDependencies } from './index.js';

const routeUpdateSchema = routeInputSchema.omit({ alias: true });
const CONFLICTS = {
  duplicate: 'There is already a route with this name.',
  missing: 'One of the models does not exist.',
};

export function registerRoutes(app: FastifyInstance, deps: AdminDependencies): void {
  const { db, registry, circuits, latency, configChanged } = deps;

  const list = async (): Promise<RouteView[]> => {
    const [routeRows, targetRows] = await Promise.all([
      db.select().from(routes).orderBy(asc(routes.alias)),
      db
        .select({
          routeId: routeTargets.routeId,
          modelId: routeTargets.providerModelId,
          provider: providers.name,
          upstreamModel: providerModels.upstreamModel,
          weight: routeTargets.weight,
          enabled: routeTargets.enabled,
        })
        .from(routeTargets)
        .innerJoin(providerModels, eq(providerModels.id, routeTargets.providerModelId))
        .innerJoin(providers, eq(providers.id, providerModels.providerId))
        .orderBy(asc(routeTargets.position)),
    ]);
    return routeRows.map((route) => ({
      ...route,
      createdAt: route.createdAt.toISOString(),
      targets: targetRows
        .filter((target) => target.routeId === route.id)
        .map(({ routeId: _routeId, ...target }) => target),
    }));
  };
  const get = async (id: string) => found((await list()).find((route) => route.id === id));

  app.get('/routes', list);

  app.post('/routes', async (request, reply) => {
    const { targets, ...input } = parseBody(routeInputSchema, request.body);
    const id = await explainConflicts(
      db.transaction(async (tx) => {
        const [route] = await tx.insert(routes).values(input).returning({ id: routes.id });
        await saveTargets(tx, found(route).id, targets);
        return found(route).id;
      }),
      CONFLICTS,
    );
    await configChanged();
    return reply.code(201).send(await get(id));
  });

  app.put('/routes/:id', async (request) => {
    const id = parseId(request.params);
    const { targets, ...input } = parseBody(routeUpdateSchema, request.body);
    await explainConflicts(
      db.transaction(async (tx) => {
        const [route] = await tx
          .update(routes)
          .set(input)
          .where(eq(routes.id, id))
          .returning({ id: routes.id });
        found(route);
        await saveTargets(tx, id, targets);
      }),
      CONFLICTS,
    );
    await configChanged();
    return get(id);
  });

  app.delete('/routes/:id', async (request, reply) => {
    const id = parseId(request.params);
    const [deleted] = await db.delete(routes).where(eq(routes.id, id)).returning({ id: routes.id });
    found(deleted);
    await configChanged();
    return reply.code(204).send();
  });

  /** Shows in which order the targets would be tried right now. */
  app.post('/routes/:id/preview', async (request): Promise<PreviewTarget[]> => {
    const { alias } = await get(parseId(request.params));
    const estimate = parseBody(previewInputSchema, request.body ?? {});
    const route = found(registry.resolve(alias));
    return orderTargets(route, estimate, latency).map((target) => {
      const breaker = circuits.get(target.provider);
      return {
        provider: target.provider,
        upstreamModel: target.upstreamModel,
        estimatedCostMicro: costMicro(target, estimate.promptTokens, estimate.completionTokens),
        averageTtftMs: latency.averageMs(target) ?? null,
        circuit: breaker.state,
        available: breaker.available,
      };
    });
  });
}

type Transaction = Parameters<Parameters<Db['transaction']>[0]>[0];

async function saveTargets(
  tx: Transaction,
  routeId: string,
  targets: z.output<typeof routeInputSchema>['targets'],
): Promise<void> {
  await tx.delete(routeTargets).where(eq(routeTargets.routeId, routeId));
  if (targets.length === 0) return;
  await tx.insert(routeTargets).values(
    targets.map(({ modelId, weight, enabled }, position) => ({
      routeId,
      providerModelId: modelId,
      position,
      weight,
      enabled,
    })),
  );
}
