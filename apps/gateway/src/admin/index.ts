import cookie from '@fastify/cookie';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { Redis } from 'ioredis';
import type { Db } from '../db/client.js';
import { RelayError } from '../lib/errors.js';
import type { ExactCache } from '../pipeline/cache/exact.js';
import type { SemanticCache } from '../pipeline/cache/semantic.js';
import type { ProviderRegistry } from '../providers/registry.js';
import { CONFIG_CHANNEL, type Events } from '../redis/events.js';
import type { Circuits } from '../router/circuits.js';
import type { LatencyTracker } from '../router/latency.js';
import { registerAccount, registerLogin } from './account.js';
import { registerCache } from './cache.js';
import { registerHealth } from './health.js';
import { registerKeys } from './keys.js';
import type { LiveFeed } from './live.js';
import { registerProviders } from './providers.js';
import { registerRoutes } from './routes.js';
import { Sessions } from './session.js';
import { registerTeams } from './teams.js';
import { registerUsage } from './usage.js';

export interface AdminOptions {
  db: Db;
  redis: Redis;
  events: Events;
  logger: FastifyBaseLogger;
  registry: ProviderRegistry;
  circuits: Circuits;
  latency: LatencyTracker;
  exactCache: ExactCache;
  semanticCache: SemanticCache;
  live: LiveFeed;
  getSecret: (ref: string) => string | undefined;
  sessionSecret: string;
  secureCookie: boolean;
}

export interface AdminDependencies extends AdminOptions {
  /** Applies changed providers and routes here at once, and tells the other instances. */
  configChanged: () => Promise<void>;
}

/** Browsers do not add this header to requests that another website triggers. */
const CSRF_HEADER = 'x-relay-admin';

export function registerAdminRoutes(app: FastifyInstance, options: AdminOptions): void {
  const { db, redis, events, logger, registry } = options;
  const sessions = new Sessions({
    db,
    redis,
    logger,
    secret: options.sessionSecret,
    secureCookie: options.secureCookie,
  });
  const deps: AdminDependencies = {
    ...options,
    configChanged: async () => {
      await registry.reload();
      events.publish(CONFIG_CHANNEL, '');
    },
  };

  void app.register(
    async (admin) => {
      await admin.register(cookie);
      admin.addHook('onRequest', async (request, reply) => {
        reply.header('cache-control', 'no-store');
        if (request.method !== 'GET' && request.headers[CSRF_HEADER] !== '1') {
          throw new RelayError('forbidden', {
            message: `The header ${CSRF_HEADER}: 1 is missing.`,
          });
        }
        return Promise.resolve();
      });
      registerLogin(admin, sessions);

      await admin.register(async (secured) => {
        secured.decorateRequest('admin');
        secured.addHook('onRequest', async (request) => {
          request.admin = await sessions.verify(request);
        });
        registerAccount(secured, sessions);
        registerTeams(secured, deps);
        registerKeys(secured, deps);
        registerProviders(secured, deps);
        registerRoutes(secured, deps);
        registerUsage(secured, deps);
        registerHealth(secured, deps);
        registerCache(secured, deps);
        deps.live.register(secured);
        return Promise.resolve();
      });
    },
    { prefix: '/admin' },
  );
}
