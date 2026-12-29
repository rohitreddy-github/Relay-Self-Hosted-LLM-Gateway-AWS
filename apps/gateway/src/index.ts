import { pino } from 'pino';
import { buildApp } from './app.js';
import { loadConfig, providerSecret, type Config } from './config.js';
import { connectDb } from './db/client.js';
import { closeGracefully } from './lib/shutdown.js';
import { Authenticator } from './pipeline/auth.js';
import { BudgetGuard } from './pipeline/budgets.js';
import { ExactCache } from './pipeline/cache/exact.js';
import { registerPublicRoutes } from './pipeline/chat.js';
import { RateLimiter } from './pipeline/rate-limits.js';
import { UsageWriter } from './pipeline/usage.js';
import { ProviderRegistry } from './providers/registry.js';
import { connectRedis } from './redis/client.js';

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
const registry = new ProviderRegistry({
  db: database.db,
  logger,
  getSecret: (ref) => providerSecret(process.env, ref),
});
const app = buildApp({
  logger,
  readyChecks: { database: database.ping, redis: () => redis.ping() },
});
const authenticator = new Authenticator(database.db, logger);
const usage = new UsageWriter(database.db, logger);
usage.start();
registerPublicRoutes(app, {
  authenticator,
  registry,
  rateLimiter: new RateLimiter(redis, logger),
  budgets: new BudgetGuard(redis, logger),
  piiSystemNote: config.PII_SYSTEM_NOTE,
  exactCache: new ExactCache(redis, logger, config.EXACT_CACHE_TTL_S),
  cacheMaxTemperature: config.CACHE_MAX_TEMPERATURE,
  onFinished: (record) => usage.add(record),
});
app.addHook('onClose', async () => {
  authenticator.close();
  await registry.close();
  await usage.close();
  redis.disconnect();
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
await registry.start();
await app.listen({ port: config.PORT, host: '0.0.0.0' });
