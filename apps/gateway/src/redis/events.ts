import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';

/** Sent when providers, models or routes have changed. */
export const CONFIG_CHANNEL = 'config:changed';

type Handler = (message: string) => void;

/** Messages between gateway instances. They may get lost, so nothing may depend on them alone. */
export class Events {
  readonly #handlers = new Map<string, Handler[]>();
  readonly #subscriber: Redis;

  constructor(
    private readonly redis: Redis,
    private readonly logger: FastifyBaseLogger,
  ) {
    this.#subscriber = redis.duplicate({ enableOfflineQueue: true, commandTimeout: undefined });
    this.#subscriber.on('error', (err) => logger.warn({ err }, 'event listener failed'));
    this.#subscriber.on('message', (channel, message) => {
      for (const handler of this.#handlers.get(channel) ?? []) handler(message);
    });
  }

  on(channel: string, handler: Handler): void {
    this.#handlers.set(channel, [...(this.#handlers.get(channel) ?? []), handler]);
  }

  /** Call this after all handlers are registered. */
  async start(): Promise<void> {
    try {
      await this.#subscriber.subscribe(...this.#handlers.keys());
    } catch (err) {
      this.logger.warn({ err }, 'not listening for events yet');
    }
  }

  publish(channel: string, message: string): void {
    this.redis
      .publish(channel, message)
      .catch((err: unknown) => this.logger.warn({ err, channel }, 'event was not published'));
  }

  close(): void {
    this.#subscriber.disconnect();
  }
}
