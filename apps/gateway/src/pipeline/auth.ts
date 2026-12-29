import { and, eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import { LRUCache } from 'lru-cache';
import type { Db } from '../db/client.js';
import { apiKeys, teams } from '../db/schema.js';
import { API_KEY_PATTERN, hashApiKey } from '../lib/api-key.js';
import { RelayError } from '../lib/errors.js';

export interface AuthContext {
  key: typeof apiKeys.$inferSelect;
  team: typeof teams.$inferSelect;
}

/** Carries the hash of a key that was changed or revoked, or `*` for all keys. */
export const KEYS_CHANGED_CHANNEL = 'keys:revoked';
const ALL_KEYS = '*';

const CACHE_SIZE = 1000;
const CACHE_TTL_MS = 60_000;

/** Tells every gateway instance to load a key again. */
export async function announceKeyChange(redis: Redis, keyHash: string = ALL_KEYS): Promise<void> {
  await redis.publish(KEYS_CHANGED_CHANNEL, keyHash);
}

export class Authenticator {
  readonly #cache = new LRUCache<string, AuthContext>({ max: CACHE_SIZE, ttl: CACHE_TTL_MS });
  #subscriber: Redis | undefined;
  /** Counts invalidations, to notice one that happens while a key is being loaded. */
  #generation = 0;

  constructor(
    private readonly db: Db,
    private readonly logger: FastifyBaseLogger,
  ) {}

  /** Listens for changed keys. While Redis is away, a change takes effect after the cache TTL. */
  async start(redis: Redis): Promise<void> {
    const subscriber = redis.duplicate({ enableOfflineQueue: true, commandTimeout: undefined });
    this.#subscriber = subscriber;
    subscriber.on('error', (err) => this.logger.warn({ err }, 'key change listener failed'));
    subscriber.on('message', (_channel, keyHash) => this.#invalidate(keyHash));
    // Messages sent while the connection was down are lost.
    subscriber.on('ready', () => this.#invalidate(ALL_KEYS));
    try {
      await subscriber.subscribe(KEYS_CHANGED_CHANNEL);
    } catch (err) {
      this.logger.warn({ err }, 'not listening for key changes yet');
    }
  }

  close(): void {
    this.#subscriber?.disconnect();
  }

  async authenticate(authorization: string | undefined): Promise<AuthContext> {
    const key = /^Bearer\s+(\S+)\s*$/i.exec(authorization ?? '')?.[1];
    if (!key) throw new RelayError('missing_api_key');
    // Saves a query for keys that cannot exist, such as a provider's own key sent by mistake.
    if (!API_KEY_PATTERN.test(key)) throw new RelayError('invalid_api_key');

    const keyHash = hashApiKey(key);
    const found = this.#cache.get(keyHash) ?? (await this.#load(keyHash));
    if (!found) throw new RelayError('invalid_api_key');
    return found;
  }

  async #load(keyHash: string): Promise<AuthContext | undefined> {
    const generation = this.#generation;
    const [found] = await this.db
      .select({ key: apiKeys, team: teams })
      .from(apiKeys)
      .innerJoin(teams, eq(teams.id, apiKeys.teamId))
      .where(and(eq(apiKeys.keyHash, keyHash), eq(apiKeys.status, 'active')));
    if (!found) return undefined;
    // If the key was revoked during the query, this result may already be outdated.
    if (generation === this.#generation) this.#cache.set(keyHash, found);

    // A key is loaded at most once per cache lifetime, which also limits these writes.
    this.db
      .update(apiKeys)
      .set({ lastUsedAt: new Date() })
      .where(eq(apiKeys.id, found.key.id))
      .then(undefined, (err: unknown) => this.logger.warn({ err }, 'last use was not saved'));
    return found;
  }

  #invalidate(keyHash: string): void {
    this.#generation += 1;
    if (keyHash === ALL_KEYS) this.#cache.clear();
    else this.#cache.delete(keyHash);
  }
}
