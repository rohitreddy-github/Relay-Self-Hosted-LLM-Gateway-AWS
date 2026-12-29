import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import { redisFailures } from '../../lib/metrics.js';
import { withTimeout } from '../../lib/time.js';
import { cachedAnswerSchema, fitsLimit, type CachedAnswer } from './answer.js';
import { hashRequest, type CacheRequest } from './request.js';

/** A cache that answers late is worse than none. */
const LOOKUP_TIMEOUT_MS = 50;

/** Answers for requests that were asked before in the same words. */
export class ExactCache {
  constructor(
    private readonly redis: Redis,
    private readonly logger: FastifyBaseLogger,
    private readonly ttlSeconds: number,
  ) {}

  async find(request: CacheRequest): Promise<CachedAnswer | undefined> {
    try {
      const stored = await withTimeout(this.redis.get(keyOf(request)), LOOKUP_TIMEOUT_MS);
      if (stored === null) return undefined;
      const { data } = cachedAnswerSchema.safeParse(JSON.parse(stored));
      return data && fitsLimit(data, request) ? data : undefined;
    } catch (err) {
      this.#failed(err, 'exact cache lookup failed');
      return undefined;
    }
  }

  async store(request: CacheRequest, answer: CachedAnswer): Promise<void> {
    try {
      await this.redis.set(keyOf(request), JSON.stringify(answer), 'EX', this.ttlSeconds);
    } catch (err) {
      this.#failed(err, 'exact cache write failed');
    }
  }

  #failed(err: unknown, message: string): void {
    redisFailures.inc({ purpose: 'exact_cache' });
    this.logger.warn({ err }, message);
  }
}

function keyOf({ namespace, routeAlias, messages, params }: CacheRequest): string {
  return `ec:${namespace}:${routeAlias}:${hashRequest(messages, params)}`;
}
