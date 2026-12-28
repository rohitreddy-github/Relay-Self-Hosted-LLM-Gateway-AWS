import { pino } from 'pino';
import { buildApp } from './app.js';
import { loadConfig, type Config } from './config.js';
import { closeGracefully } from './lib/shutdown.js';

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
const app = buildApp({ logger });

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

await app.listen({ port: config.PORT, host: '0.0.0.0' });
