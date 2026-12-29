import type { ServerResponse } from 'node:http';
import type { LiveRequest } from '@relay/shared';
import type { FastifyInstance } from 'fastify';
import { RelayError } from '../lib/errors.js';
import type { AuthContext } from '../pipeline/auth.js';
import type { RequestRecord } from '../pipeline/record.js';
import type { Events } from '../redis/events.js';
import { CIRCUIT_CHANNEL } from '../router/circuits.js';

const REQUEST_CHANNEL = 'live:requests';
const MAX_VIEWERS = 20;
/** Comments keep proxies from closing a quiet connection. */
const HEARTBEAT_MS = 15_000;
/** The browser reconnects by itself, and the session is checked again. */
const MAX_DURATION_MS = 3_600_000;
/** A viewer that falls behind misses events, instead of filling the memory. */
const MAX_BUFFERED_BYTES = 256 * 1024;

/** Shows finished requests and circuit changes of all gateway instances as they happen. */
export class LiveFeed {
  readonly #viewers = new Set<ServerResponse>();

  constructor(private readonly events: Events) {
    events.on(REQUEST_CHANNEL, (message) => this.#send('request', message));
    events.on(CIRCUIT_CHANNEL, (message) => this.#send('circuit', message));
  }

  publish(record: RequestRecord, { key }: AuthContext): void {
    const summary: LiveRequest = {
      id: record.id,
      createdAt: record.createdAt.toISOString(),
      keyPrefix: key.prefix,
      routeAlias: record.routeAlias,
      providerName: record.providerName ?? null,
      cache: record.cache ?? 'none',
      status: record.status,
      errorCode: record.errorCode ?? null,
      latencyMs: record.latencyMs,
      costMicro: record.costMicro ?? 0,
      savedMicro: record.savedMicro ?? 0,
      attempts: record.attempts ?? 0,
    };
    this.events.publish(REQUEST_CHANNEL, JSON.stringify(summary));
  }

  register(app: FastifyInstance): void {
    app.get('/live', (_request, reply) => {
      if (this.#viewers.size >= MAX_VIEWERS) {
        throw new RelayError('rate_limited', { message: 'Too many live views are open.' });
      }
      reply.hijack();
      const viewer = reply.raw;
      viewer.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-store',
        'x-accel-buffering': 'no',
      });
      viewer.write(': connected\n\n');
      const heartbeat = setInterval(() => viewer.write(': ping\n\n'), HEARTBEAT_MS);
      const end = setTimeout(() => viewer.end(), MAX_DURATION_MS);
      this.#viewers.add(viewer);
      viewer.once('close', () => {
        clearInterval(heartbeat);
        clearTimeout(end);
        this.#viewers.delete(viewer);
      });
    });
    // Open streams would otherwise hold up the shutdown.
    app.addHook('preClose', () => {
      for (const viewer of this.#viewers) viewer.end();
      return Promise.resolve();
    });
  }

  #send(event: 'request' | 'circuit', data: string): void {
    for (const viewer of this.#viewers) {
      if (viewer.writableLength < MAX_BUFFERED_BYTES) {
        viewer.write(`event: ${event}\ndata: ${data}\n\n`);
      }
    }
  }
}
