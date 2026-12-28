import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';
import { uuidv7 } from 'uuidv7';

export const EMBEDDING_DIMENSIONS = 384;

const id = () => uuid().primaryKey().$defaultFn(uuidv7);
const time = () => timestamp({ withTimezone: true });
const createdAt = () => time().notNull().defaultNow();
/** Money in micro-USD. A JavaScript number holds this exactly up to about 9 billion USD. */
const micro = () => bigint({ mode: 'number' });

export const adminUsers = pgTable('admin_users', {
  id: id(),
  email: text().notNull().unique(),
  passwordHash: text().notNull(),
  createdAt: createdAt(),
  lastLoginAt: time(),
});

export const teams = pgTable('teams', {
  id: id(),
  name: text().notNull().unique(),
  /** Defaults for keys without their own limits. Null means unlimited. */
  rpmLimit: integer(),
  tpmLimit: integer(),
  dailyBudgetMicro: micro(),
  monthlyBudgetMicro: micro(),
  createdAt: createdAt(),
});

export const apiKeys = pgTable(
  'api_keys',
  {
    id: id(),
    teamId: uuid()
      .notNull()
      .references(() => teams.id),
    name: text().notNull(),
    prefix: text().notNull(),
    /** SHA-256 of the full key. The key itself is never stored. */
    keyHash: text().notNull().unique(),
    status: text({ enum: ['active', 'revoked'] })
      .notNull()
      .default('active'),
    /** Route aliases this key may use. Empty means all. */
    allowedRoutes: text()
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    rpmLimit: integer(),
    tpmLimit: integer(),
    dailyBudgetMicro: micro(),
    monthlyBudgetMicro: micro(),
    piiMode: text({ enum: ['off', 'mask', 'block'] })
      .notNull()
      .default('mask'),
    cacheMode: text({ enum: ['off', 'exact', 'semantic'] })
      .notNull()
      .default('semantic'),
    createdAt: createdAt(),
    lastUsedAt: time(),
    revokedAt: time(),
  },
  (t) => [index().on(t.teamId)],
);

export const providers = pgTable('providers', {
  id: id(),
  name: text().notNull().unique(),
  kind: text({ enum: ['openai_compatible', 'gemini', 'anthropic', 'mock'] }).notNull(),
  baseUrl: text().notNull(),
  /** Name of the secret, never the secret itself. */
  apiKeyRef: text(),
  enabled: boolean().notNull().default(true),
  timeoutMs: integer().notNull().default(30_000),
  ttftTimeoutMs: integer().notNull().default(4000),
  maxConcurrency: integer().notNull().default(64),
  createdAt: createdAt(),
});

export const providerModels = pgTable(
  'provider_models',
  {
    id: id(),
    providerId: uuid()
      .notNull()
      .references(() => providers.id, { onDelete: 'cascade' }),
    upstreamModel: text().notNull(),
    inputPriceMicroPerMtok: micro().notNull().default(0),
    outputPriceMicroPerMtok: micro().notNull().default(0),
    contextWindow: integer(),
    supportsStreaming: boolean().notNull().default(true),
    enabled: boolean().notNull().default(true),
  },
  (t) => [uniqueIndex().on(t.providerId, t.upstreamModel)],
);

export const routes = pgTable('routes', {
  id: id(),
  alias: text().notNull().unique(),
  strategy: text({ enum: ['priority', 'weighted', 'cheapest', 'lowest_latency'] })
    .notNull()
    .default('priority'),
  description: text().notNull().default(''),
  cacheable: boolean().notNull().default(true),
  /** Shares cached answers between teams. */
  globalCache: boolean().notNull().default(false),
  /** Overrides SEMANTIC_THRESHOLD for this route. */
  semanticThreshold: real(),
  createdAt: createdAt(),
});

export const routeTargets = pgTable(
  'route_targets',
  {
    routeId: uuid()
      .notNull()
      .references(() => routes.id, { onDelete: 'cascade' }),
    providerModelId: uuid()
      .notNull()
      .references(() => providerModels.id, { onDelete: 'cascade' }),
    position: integer().notNull().default(0),
    weight: integer().notNull().default(1),
    enabled: boolean().notNull().default(true),
  },
  (t) => [primaryKey({ columns: [t.routeId, t.providerModelId] })],
);

/** One row per request. Prompts and answers are deliberately not stored. */
export const requests = pgTable(
  'requests',
  {
    id: uuid().primaryKey(),
    apiKeyId: uuid().notNull(),
    teamId: uuid().notNull(),
    routeAlias: text().notNull(),
    providerName: text(),
    upstreamModel: text(),
    status: text({ enum: ['ok', 'error', 'rejected'] }).notNull(),
    errorCode: text(),
    httpStatus: integer().notNull(),
    stream: boolean().notNull(),
    cache: text({ enum: ['none', 'exact', 'semantic'] })
      .notNull()
      .default('none'),
    cacheSimilarity: real(),
    promptTokens: integer().notNull().default(0),
    completionTokens: integer().notNull().default(0),
    tokensEstimated: boolean().notNull().default(false),
    costMicro: micro().notNull().default(0),
    savedMicro: micro().notNull().default(0),
    latencyMs: real().notNull(),
    ttftMs: real(),
    upstreamMs: real(),
    overheadMs: real().notNull(),
    /** Milliseconds per pipeline stage, for the timing waterfall. */
    timings: jsonb().$type<Record<string, number>>().notNull().default({}),
    attempts: integer().notNull().default(0),
    failover: boolean().notNull().default(false),
    piiMaskedCount: integer().notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.createdAt),
    index().on(t.apiKeyId, t.createdAt),
    index().on(t.teamId, t.createdAt),
    index().on(t.providerName, t.createdAt),
  ],
);

export const usageDaily = pgTable(
  'usage_daily',
  {
    day: date().notNull(),
    teamId: uuid().notNull(),
    apiKeyId: uuid().notNull(),
    routeAlias: text().notNull(),
    /** Empty when no provider was called, because key columns cannot be null. */
    providerName: text().notNull().default(''),
    requests: integer().notNull().default(0),
    errors: integer().notNull().default(0),
    cacheHitsExact: integer().notNull().default(0),
    cacheHitsSemantic: integer().notNull().default(0),
    promptTokens: micro().notNull().default(0),
    completionTokens: micro().notNull().default(0),
    costMicro: micro().notNull().default(0),
    savedMicro: micro().notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.day, t.apiKeyId, t.routeAlias, t.providerName] }),
    index().on(t.teamId, t.day),
  ],
);

export const semanticCache = pgTable(
  'semantic_cache',
  {
    id: id(),
    /** A team id, or `global`. */
    namespace: text().notNull(),
    routeAlias: text().notNull(),
    contextHash: text().notNull(),
    /** The masked last user message. */
    queryText: text().notNull(),
    embedding: vector({ dimensions: EMBEDDING_DIMENSIONS }).notNull(),
    /** The masked answer. */
    responseJson: jsonb().notNull(),
    promptTokens: integer().notNull(),
    completionTokens: integer().notNull(),
    costMicro: micro().notNull(),
    hits: integer().notNull().default(0),
    createdAt: createdAt(),
    expiresAt: time().notNull(),
    lastHitAt: time(),
  },
  (t) => [
    index('semantic_cache_embedding_idx')
      .using('hnsw', t.embedding.op('vector_cosine_ops'))
      .with({ m: 16, ef_construction: 64 }),
    index().on(t.namespace, t.routeAlias, t.contextHash),
    index().on(t.expiresAt),
  ],
);

export const providerHealthEvents = pgTable(
  'provider_health_events',
  {
    id: id(),
    providerName: text().notNull(),
    state: text({ enum: ['closed', 'open', 'half_open'] }).notNull(),
    reason: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.providerName, t.createdAt)],
);
