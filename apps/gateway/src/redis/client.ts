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
 * Loads `scripts/<name>.lua`. Redis runs a script as one atomic step. ioredis sends only the
 * script's hash, and the source again if the server has forgotten it.
 */
export function loadScript(
  redis: Redis,
  name: string,
  numberOfKeys: number,
  folder: URL = new URL('./scripts/', import.meta.url),
): RedisScript {
  const lua = readFileSync(new URL(`${name}.lua`, folder), 'utf8');
  redis.defineCommand(name, { lua, numberOfKeys });
  const command = (redis as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>)[
    name
  ];
  if (!command) throw new Error(`Redis script ${name} was not registered`);
  return (keys, args) => command.call(redis, ...keys, ...args.map(String));
}
