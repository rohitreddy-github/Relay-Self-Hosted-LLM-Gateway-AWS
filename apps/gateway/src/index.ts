import { pino } from 'pino';
import { registerAdminRoutes } from './admin/index.js';
import { LiveFeed } from './admin/live.js';
import { buildApp } from './app.js';
import { loadConfig, providerSecret, type Config } from './config.js';
import { connectDb } from './db/client.js';
import { LocalEmbedder } from './embeddings/local.js';
import { defaultModelDir } from './embeddings/model.js';
import { ProviderEmbedder } from './embeddings/provider.js';
import { createMetricsServer, observeRequest } from './lib/metrics.js';
import { closeGracefully } from './lib/shutdown.js';
import { Authenticator } from './pipeline/auth.js';
import { BudgetGuard } from './pipeline/budgets.js';
import { ExactCache } from './pipeline/cache/exact.js';
import { SemanticCache } from './pipeline/cache/semantic.js';
import { registerPublicRoutes } from './pipeline/chat.js';
import { RateLimiter } from './pipeline/rate-limits.js';
import { UsageWriter } from './pipeline/usage.js';
import { ProviderRegistry } from './providers/registry.js';
import { connectRedis } from './redis/client.js';
import { CONFIG_CHANNEL, Events } from './redis/events.js';
import { Circuits } from './router/circuits.js';
import { Router } from './router/execute.js';
import { LatencyTracker } from './router/latency.js';

const SHUTDOWN_TIMEOUT_MS = 20_000;

function readConfig(): Config {
  try {
    return loadConfig(process.env);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }
}

const config = readConfig();
const logger = pino({ level: config.LOG_LEVEL });
const database = connectDb(config.DATABASE_URL);
const redis = connectRedis(config.REDIS_URL, logger);
const getSecret = (ref: string) => providerSecret(process.env, ref);
const registry = new ProviderRegistry({
  db: database.db,
  logger,
  getSecret,
});
const localEmbedder =
  config.EMBEDDINGS_MODE === 'local'
    ? new LocalEmbedder({ workers: config.EMBED_WORKERS, modelDir: defaultModelDir(), logger })
    : undefined;
const semanticCache = new SemanticCache({
  db: database.db,
  embedder: localEmbedder ?? new ProviderEmbedder(registry, config.EMBEDDINGS_MODEL ?? ''),
  logger,
  threshold: config.SEMANTIC_THRESHOLD,
  ttlSeconds: config.SEMANTIC_CACHE_TTL_S,
  maxRowsPerNamespace: config.SEMANTIC_CACHE_MAX_ROWS,
});
const app = buildApp({
  logger,
  trustProxy: config.TRUST_PROXY,
  readyChecks: {
    database: database.ping,
    redis: () => redis.ping(),
    ...(localEmbedder && { embeddings: () => localEmbedder.embed('ready') }),
  },
});
const authenticator = new Authenticator(database.db, logger);
const latency = new LatencyTracker();
const events = new Events(redis, logger);
const circuits = new Circuits({
  db: database.db,
  redis,
  logger,
  openMs: config.CIRCUIT_OPEN_MS,
});
const router = new Router({
  circuits,
  latency,
  maxAttempts: config.MAX_ATTEMPTS,
  budgetMs: config.TOTAL_RETRY_BUDGET_MS,
});
const exactCache = new ExactCache(redis, logger, config.EXACT_CACHE_TTL_S);
const live = new LiveFeed(events);
const metricsServer = createMetricsServer();
const usage = new UsageWriter(database.db, logger);
usage.start();
registerPublicRoutes(app, {
  authenticator,
  registry,
  router,
  rateLimiter: new RateLimiter(redis, logger),
  budgets: new BudgetGuard(redis, logger),
  piiSystemNote: config.PII_SYSTEM_NOTE,
  exactCache,
  semanticCache,
  localEmbedder,
  cacheMaxTemperature: config.CACHE_MAX_TEMPERATURE,
  onFinished: (record, auth) => {
    usage.add(record);
    live.publish(record, auth);
    observeRequest(record);
  },
});
registerAdminRoutes(app, {
  db: database.db,
  redis,
  events,
  logger,
  registry,
  circuits,
  latency,
  exactCache,
  semanticCache,
  live,
  getSecret,
  sessionSecret: config.SESSION_SECRET,
  secureCookie: config.NODE_ENV === 'production' && config.COOKIE_SECURE,
});
events.on(CONFIG_CHANNEL, () => {
  registry.reload().catch((err: unknown) => logger.warn({ err }, 'provider refresh failed'));
});
app.addHook('onClose', async () => {
  authenticator.close();
  events.close();
  semanticCache.close();
  latency.close();
  await localEmbedder?.close();
  await registry.close();
  await usage.close();
  redis.disconnect();
  metricsServer.close();
  await database.close();
});

let closing = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (closing) return;
    closing = true;
    logger.info({ signal }, 'shutting down');
    closeGracefully(app, SHUTDOWN_TIMEOUT_MS).then(
      (result) => logger.info({ result }, 'shut down'),
      (err: unknown) => {
        logger.error({ err }, 'shutdown failed');
        process.exitCode = 1;
      },
    );
  });
}

void authenticator.start(redis);
void events.start();
semanticCache.start();
latency.start(redis, logger);
await Promise.all([registry.start(), localEmbedder?.start()]);
metricsServer.listen(config.METRICS_PORT);
await app.listen({ port: config.PORT, host: '0.0.0.0' });
