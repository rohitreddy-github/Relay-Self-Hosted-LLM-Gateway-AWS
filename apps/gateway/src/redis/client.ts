import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Redis } from 'ioredis';
import type { FastifyBaseLogger } from 'fastify';

/** Redis sits in the request path, so a slow or missing server must fail fast. */
const COMMAND_TIMEOUT_MS = 500;

export function connectRedis(url: string, logger: FastifyBaseLogger): Redis {
  const redis = new Redis(url, {
    connectTimeout: 2000,
    commandTimeout: COMMAND_TIMEOUT_MS,
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    retryStrategy: (attempt) => Math.min(attempt * 100, 2000),
  });
  // Without a listener, a lost connection would crash the process.
  redis.on('error', (err) => logger.warn({ err }, 'redis error'));
  return redis;
}

export type RedisScript = (keys: string[], args: (string | number)[]) => Promise<unknown>;

/**
 * Loads `scripts/<name>.lua`. Redis runs a script as one atomic step. Usually only the hash is
 * sent, and the source again when the server does not know it, for example after a restart.
 */
export function loadScript(
  redis: Redis,
  name: string,
  folder: URL = new URL('./scripts/', import.meta.url),
): RedisScript {
  const lua = readFileSync(new URL(`${name}.lua`, folder), 'utf8');
  const sha = createHash('sha1').update(lua).digest('hex');
  return async (keys, args) => {
    const params = [...keys, ...args.map(String)];
    try {
      return await redis.evalsha(sha, keys.length, ...params);
    } catch (error) {
      if (!(error instanceof Error && error.message.includes('NOSCRIPT'))) throw error;
      return redis.eval(lua, keys.length, ...params);
    }
  };
}
