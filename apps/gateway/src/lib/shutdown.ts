import type { FastifyInstance } from 'fastify';

const IDLE_SWEEP_MS = 100;

/**
 * Stops accepting requests and waits for running ones. After the timeout the remaining
 * connections are cut, so a stuck stream cannot block a deployment.
 */
export async function closeGracefully(
  app: FastifyInstance,
  timeoutMs: number,
): Promise<'clean' | 'forced'> {
  let result: 'clean' | 'forced' = 'clean';
  const timer = setTimeout(() => {
    result = 'forced';
    app.server.closeAllConnections();
  }, timeoutMs);
  // Node closes idle keep-alive connections once, when closing starts. Connections that become
  // idle later would otherwise hold the process until the timeout.
  const idleSweep = setInterval(() => app.server.closeIdleConnections(), IDLE_SWEEP_MS);
  try {
    await app.close();
  } finally {
    clearTimeout(timer);
    clearInterval(idleSweep);
  }
  return result;
}
