import { purgeQuerySchema, type CacheStats, type PurgeResult } from '@relay/shared';
import { desc, eq, gt, gte, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { requests, semanticCache as entries, teams } from '../db/schema.js';
import { parseBody } from '../lib/validate.js';
import type { AdminDependencies } from './index.js';

const DAY_MS = 86_400_000;
const TOP_ENTRIES = 20;
const MAX_QUERY_CHARS = 300;

export function registerCache(
  app: FastifyInstance,
  { db, exactCache, semanticCache }: AdminDependencies,
): void {
  app.get('/cache/stats', async (): Promise<CacheStats> => {
    const number = (value: ReturnType<typeof sql>) => sql<number>`${value}`.mapWith(Number);
    const live = gt(entries.expiresAt, new Date());
    const [groups, top, [last24h]] = await Promise.all([
      db
        .select({
          namespace: entries.namespace,
          teamName: teams.name,
          routeAlias: entries.routeAlias,
          entries: number(sql`count(*)`),
          hits: number(sql`sum(${entries.hits})`),
        })
        .from(entries)
        .leftJoin(teams, eq(sql`${teams.id}::text`, entries.namespace))
        .where(live)
        .groupBy(entries.namespace, teams.name, entries.routeAlias)
        .orderBy(desc(sql`count(*)`)),
      db
        .select({
          id: entries.id,
          namespace: entries.namespace,
          teamName: teams.name,
          queryText: sql<string>`left(${entries.queryText}, ${MAX_QUERY_CHARS}::int)`,
          routeAlias: entries.routeAlias,
          hits: entries.hits,
          lastHitAt: entries.lastHitAt,
          expiresAt: entries.expiresAt,
        })
        .from(entries)
        .leftJoin(teams, eq(sql`${teams.id}::text`, entries.namespace))
        .where(live)
        .orderBy(desc(entries.hits), desc(entries.id))
        .limit(TOP_ENTRIES),
      db
        .select({
          requests: number(sql`count(*)`),
          exact: number(sql`count(*) filter (where ${requests.cache} = 'exact')`),
          semantic: number(sql`count(*) filter (where ${requests.cache} = 'semantic')`),
          savedMicro: number(sql`coalesce(sum(${requests.savedMicro}), 0)`),
        })
        .from(requests)
        .where(gte(requests.createdAt, new Date(Date.now() - DAY_MS))),
    ]);
    return {
      defaultThreshold: semanticCache.threshold,
      last24h: last24h!,
      groups,
      top: top.map((entry) => ({
        ...entry,
        lastHitAt: entry.lastHitAt?.toISOString() ?? null,
        expiresAt: entry.expiresAt.toISOString(),
      })),
    };
  });

  app.delete('/cache', async (request): Promise<PurgeResult> => {
    const { namespace, route } = parseBody(purgeQuerySchema, request.query);
    const [exact, semantic] = await Promise.all([
      exactCache.purge(namespace, route),
      semanticCache.purge(namespace, route),
    ]);
    return { exact, semantic };
  });
}
