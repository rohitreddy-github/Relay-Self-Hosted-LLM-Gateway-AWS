import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import type { Db } from '../db/client.js';
import { providerHealthEvents } from '../db/schema.js';
import { circuitChanges } from '../lib/metrics.js';
import { CircuitBreaker, type CircuitChange, type CircuitOptions } from './circuit.js';

export const CIRCUIT_CHANNEL = 'circuit:events';

export interface CircuitsOptions extends Pick<CircuitOptions, 'openMs' | 'now'> {
  db: Db;
  redis: Redis;
  logger: FastifyBaseLogger;
}

/** One circuit breaker per provider. Every gateway decides on its own and announces changes. */
export class Circuits {
  readonly #breakers = new Map<string, CircuitBreaker>();

  constructor(private readonly options: CircuitsOptions) {}

  get(provider: string): CircuitBreaker {
    let breaker = this.#breakers.get(provider);
    if (!breaker) {
      const { openMs, now } = this.options;
      breaker = new CircuitBreaker(provider, {
        openMs,
        ...(now && { now }),
        onChange: (change) => this.#announce(change),
      });
      this.#breakers.set(provider, breaker);
    }
    return breaker;
  }

  /** Runs in the background, because a request must not wait for it or fail with it. */
  #announce(change: CircuitChange): void {
    const { db, redis, logger } = this.options;
    const { provider, state, reason } = change;
    logger[state === 'open' ? 'warn' : 'info']({ provider, state, reason }, 'circuit changed');
    circuitChanges.inc({ provider, state });
    redis
      .publish(CIRCUIT_CHANNEL, JSON.stringify(change))
      .catch((err: unknown) => logger.warn({ err }, 'circuit change was not published'));
    db.insert(providerHealthEvents)
      .values({ providerName: provider, state, reason })
      .then(undefined, (err: unknown) => logger.warn({ err }, 'circuit change was not saved'));
  }
}
