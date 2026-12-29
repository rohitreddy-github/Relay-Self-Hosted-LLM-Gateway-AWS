import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import { RelayError } from '../lib/errors.js';
import { redisFailures } from '../lib/metrics.js';
import { loadScript, type RedisScript } from '../redis/client.js';
import type { AuthContext } from './auth.js';

export interface RateLimitReservation {
  headers: Record<string, string>;
  /** Replaces the estimated number of tokens with the real one. */
  settle: (tokens: number) => Promise<void>;
}

interface Bucket {
  unit: 'requests' | 'tokens';
  key: string;
  limit: number;
  amount: number;
}

export class RateLimiter {
  readonly #script: RedisScript;

  constructor(
    redis: Redis,
    private readonly logger: FastifyBaseLogger,
  ) {
    this.#script = loadScript(redis, 'token_bucket');
  }

  /**
   * Takes one request and the estimated tokens, or throws `rate_limited`. If Redis fails, the
   * request is allowed: a missing limit for a while is better than an outage.
   */
  async reserve({ key, team }: AuthContext, tokens: number): Promise<RateLimitReservation> {
    const rpm = key.rpmLimit ?? team.rpmLimit;
    const tpm = key.tpmLimit ?? team.tpmLimit;
    const buckets: Bucket[] = [];
    if (rpm !== null) {
      buckets.push({ unit: 'requests', key: `rl:rpm:${key.id}`, limit: rpm, amount: 1 });
    }
    if (tpm !== null) {
      buckets.push({ unit: 'tokens', key: `rl:tpm:${key.id}`, limit: tpm, amount: tokens });
    }

    const result = await this.#run('take', buckets);
    if (!result) return { headers: {}, settle: () => Promise.resolve() };
    const [allowed, ...states] = result;

    const headers: Record<string, string> = {};
    let retryMs = 0;
    buckets.forEach(({ unit, limit }, i) => {
      const [remaining = 0, waitMs = 0] = states.slice(i * 2, i * 2 + 2);
      headers[`x-ratelimit-limit-${unit}`] = String(limit);
      headers[`x-ratelimit-remaining-${unit}`] = String(remaining);
      headers[`x-ratelimit-reset-${unit}`] = `${(waitMs / 1000).toFixed(3)}s`;
      retryMs = Math.max(retryMs, waitMs);
    });

    if (!allowed) {
      const impossible = buckets.find(({ amount, limit }) => amount > limit);
      throw new RelayError('rate_limited', {
        headers: impossible
          ? headers
          : { ...headers, 'retry-after': String(Math.max(1, Math.ceil(retryMs / 1000))) },
        ...(impossible && {
          message: `The request needs about ${impossible.amount} ${impossible.unit}, but the limit is ${impossible.limit} per minute. Shorten it or lower max_tokens.`,
        }),
      });
    }

    const tokenBucket = buckets.find(({ unit }) => unit === 'tokens');
    return {
      headers,
      settle: async (actual) => {
        if (!tokenBucket || actual === tokens) return;
        await this.#run('settle', [{ ...tokenBucket, amount: actual - tokens }]);
      },
    };
  }

  async #run(mode: 'take' | 'settle', buckets: Bucket[]): Promise<number[] | undefined> {
    if (buckets.length === 0) return undefined;
    try {
      return (await this.#script(
        buckets.map((bucket) => bucket.key),
        [mode, ...buckets.flatMap(({ limit, amount }) => [limit, amount])],
      )) as number[];
    } catch (err) {
      redisFailures.inc({ purpose: 'rate_limit' });
      this.logger.warn({ err, mode }, 'rate limits are not enforced because redis failed');
      return undefined;
    }
  }
}
