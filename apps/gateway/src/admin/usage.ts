import {
  requestQuerySchema,
  summaryQuerySchema,
  timeseriesQuerySchema,
  type RequestPage,
  type RequestView,
  type Timeseries,
  type UsageSummary,
} from '@relay/shared';
import { and, desc, eq, getTableColumns, gte, lt, sql, type SQL } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import type { z } from 'zod';
import { apiKeys, requests, teams } from '../db/schema.js';
import { RelayError } from '../lib/errors.js';
import { parseBody, parseId } from '../lib/validate.js';
import { found } from './errors.js';
import type { AdminDependencies } from './index.js';

const DAY_MS = 86_400_000;
const INTERVAL_MS = { minute: 60_000, hour: 3_600_000, day: DAY_MS };
const MAX_INTERVALS = 1500;

const count = (condition?: SQL) =>
  sql<number>`count(*)${condition ? sql` filter (where ${condition})` : sql``}`.mapWith(Number);
const total = (column: SQL) => sql<number>`coalesce(sum(${column}), 0)`.mapWith(Number);
/** Failed requests would distort the durations, for example by ending at once. */
const percentile = (share: number, column: SQL) =>
  sql<
    number | null
  >`percentile_cont(${share}) within group (order by ${column}) filter (where ${requests.status} = 'ok')`;

const METRIC_VALUES = {
  requests: count(),
  errors: count(sql`${requests.status} = 'error'`),
  cost: total(sql`${requests.costMicro}`),
  saved: total(sql`${requests.savedMicro}`),
  tokens: total(sql`${requests.promptTokens} + ${requests.completionTokens}`),
  latency_p95: percentile(0.95, sql`${requests.latencyMs}`),
  overhead_p95: percentile(0.95, sql`${requests.overheadMs}`),
};

const GROUP_VALUES = {
  none: sql<string>`''`,
  provider: sql<string>`coalesce(${requests.providerName}, '')`,
  route: sql<string>`${requests.routeAlias}`,
  team: sql<string>`coalesce(${teams.name}, '')`,
  key: sql<string>`coalesce(${apiKeys.name}, '')`,
  cache: sql<string>`${requests.cache}`,
};

export function registerUsage(app: FastifyInstance, { db }: AdminDependencies): void {
  app.get('/usage/summary', async (request): Promise<UsageSummary> => {
    const query = parseBody(summaryQuerySchema, request.query);
    const range = toRange(query);
    const [row] = await db
      .select({
        requests: count(),
        errors: count(sql`${requests.status} = 'error'`),
        rejected: count(sql`${requests.status} = 'rejected'`),
        cacheHitsExact: count(sql`${requests.cache} = 'exact'`),
        cacheHitsSemantic: count(sql`${requests.cache} = 'semantic'`),
        promptTokens: total(sql`${requests.promptTokens}`),
        completionTokens: total(sql`${requests.completionTokens}`),
        costMicro: total(sql`${requests.costMicro}`),
        savedMicro: total(sql`${requests.savedMicro}`),
        latencyP50Ms: percentile(0.5, sql`${requests.latencyMs}`),
        latencyP95Ms: percentile(0.95, sql`${requests.latencyMs}`),
        overheadP50Ms: percentile(0.5, sql`${requests.overheadMs}`),
        overheadP95Ms: percentile(0.95, sql`${requests.overheadMs}`),
      })
      .from(requests)
      .where(matching(query, range));
    return { from: range.from.toISOString(), to: range.to.toISOString(), ...row! };
  });

  app.get('/usage/timeseries', async (request): Promise<Timeseries> => {
    const query = parseBody(timeseriesQuerySchema, request.query);
    const range = toRange(query);
    const { interval } = query;
    if ((range.to.getTime() - range.from.getTime()) / INTERVAL_MS[interval] > MAX_INTERVALS) {
      throw new RelayError('invalid_request', {
        message: 'This range is too long for the interval. Choose a longer interval.',
      });
    }
    const rows = await db
      .select({
        time: sql`date_trunc(${interval}, ${requests.createdAt}, 'UTC')`.mapWith(
          requests.createdAt,
        ),
        group: GROUP_VALUES[query.groupBy],
        value: METRIC_VALUES[query.metric],
      })
      .from(requests)
      .leftJoin(apiKeys, eq(apiKeys.id, requests.apiKeyId))
      .leftJoin(teams, eq(teams.id, requests.teamId))
      .where(matching(query, range))
      // By position, because the interval is a parameter and would count as another expression.
      .groupBy(sql`1`, sql`2`)
      .orderBy(sql`1`, sql`2`);
    return {
      from: range.from.toISOString(),
      to: range.to.toISOString(),
      interval,
      points: rows.flatMap(({ time, group, value }) =>
        value === null ? [] : [{ time: time.toISOString(), group, value }],
      ),
    };
  });

  const { apiKeyId: _apiKeyId, teamId: _teamId, ...columns } = getTableColumns(requests);
  const selectRequests = () =>
    db
      .select({
        ...columns,
        keyPrefix: apiKeys.prefix,
        keyName: apiKeys.name,
        teamName: teams.name,
      })
      .from(requests)
      .leftJoin(apiKeys, eq(apiKeys.id, requests.apiKeyId))
      .leftJoin(teams, eq(teams.id, requests.teamId));

  /** Requests are saved in batches, so a new one shows up after about half a second. */
  app.get('/requests/:id', async (request): Promise<RequestView> => {
    const [row] = await selectRequests().where(eq(requests.id, parseId(request.params)));
    const { createdAt, ...rest } = found(row);
    return { ...rest, createdAt: createdAt.toISOString() };
  });

  app.get('/requests', async (request): Promise<RequestPage> => {
    const query = parseBody(requestQuerySchema, request.query);
    const rows = await selectRequests()
      .where(
        and(
          matching(query, toRange(query)),
          query.route ? eq(requests.routeAlias, query.route) : undefined,
          query.provider ? eq(requests.providerName, query.provider) : undefined,
          query.status ? eq(requests.status, query.status) : undefined,
          query.cache ? eq(requests.cache, query.cache) : undefined,
          // Ids start with the time, so they sort like the requests came in.
          query.cursor ? lt(requests.id, query.cursor) : undefined,
        ),
      )
      .orderBy(desc(requests.id))
      .limit(query.limit + 1);
    const items = rows
      .slice(0, query.limit)
      .map((row) => ({ ...row, createdAt: row.createdAt.toISOString() }));
    return { items, nextCursor: rows.length > query.limit ? (items.at(-1)?.id ?? null) : null };
  });
}

type Filter = z.output<typeof summaryQuerySchema>;
interface Range {
  from: Date;
  to: Date;
}

function toRange(query: Filter): Range {
  const to = query.to ? new Date(query.to) : new Date();
  const from = query.from ? new Date(query.from) : new Date(to.getTime() - DAY_MS);
  if (from >= to) throw new RelayError('invalid_request', { message: 'from: must be before to' });
  return { from, to };
}

function matching({ teamId, keyId }: Filter, { from, to }: Range): SQL | undefined {
  return and(
    gte(requests.createdAt, from),
    lt(requests.createdAt, to),
    teamId ? eq(requests.teamId, teamId) : undefined,
    keyId ? eq(requests.apiKeyId, keyId) : undefined,
  );
}
