import Fastify, { LogController, type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { uuidv7 } from 'uuidv7';
import { RelayError, toRelayError } from './lib/errors.js';

const READY_CHECK_TIMEOUT_MS = 2000;
const BODY_LIMIT_BYTES = 4 * 1024 * 1024;
const HEALTH_PATHS = new Set(['/healthz', '/readyz']);

export interface AppOptions {
  logger: FastifyBaseLogger;
  /** Dependencies that must respond before the gateway takes traffic. */
  readyChecks?: Record<string, () => Promise<unknown>>;
}

export function buildApp({ logger, readyChecks = {} }: AppOptions): FastifyInstance {
  const app = Fastify({
    loggerInstance: logger,
    genReqId: () => uuidv7(),
    bodyLimit: BODY_LIMIT_BYTES,
    // Load balancers poll these every few seconds.
    logController: new LogController({
      disableRequestLogging: (request) => HEALTH_PATHS.has(request.url),
    }),
  });

  app.setErrorHandler((error, request, reply) => {
    const relayError = toRelayError(error);
    if (relayError.code === 'internal_error') request.log.error({ err: error }, 'request failed');
    return reply
      .code(relayError.status)
      .headers({ 'x-relay-request-id': request.id, ...relayError.headers })
      .send(relayError.toResponse(request.id));
  });

  app.setNotFoundHandler((request) => {
    const path = request.url.split('?')[0];
    throw new RelayError('invalid_request', {
      status: 404,
      message: `Unknown endpoint: ${request.method} ${path}`,
    });
  });

  app.get('/healthz', () => ({ status: 'ok' }));

  app.get('/readyz', async (request, reply) => {
    const entries = await Promise.all(
      Object.entries(readyChecks).map(async ([name, check]) => {
        try {
          await withTimeout(check(), READY_CHECK_TIMEOUT_MS);
          return [name, 'ok'] as const;
        } catch (err) {
          request.log.warn({ err, check: name }, 'readiness check failed');
          return [name, 'failed'] as const;
        }
      }),
    );
    const ready = entries.every(([, state]) => state === 'ok');
    return reply
      .code(ready ? 200 : 503)
      .send({ status: ready ? 'ok' : 'unavailable', checks: Object.fromEntries(entries) });
  });

  return app;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
