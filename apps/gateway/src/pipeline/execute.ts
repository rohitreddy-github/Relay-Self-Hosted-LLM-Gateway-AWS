import type { UnifiedChatRequest, UnifiedStreamEvent } from '@relay/shared';
import { RelayError } from '../lib/errors.js';
import type { Route, Target } from '../providers/registry.js';
import { ProviderError } from '../providers/types.js';

/** A provider call that has produced its first event, so its provider is final. */
export interface OpenCall {
  target: Target;
  attempts: number;
  events: AsyncIterable<UnifiedStreamEvent>;
  /** Milliseconds spent waiting for the provider so far. */
  waitedMs: () => number;
}

export async function execute(
  route: Route,
  request: Omit<UnifiedChatRequest, 'model'>,
  signal: AbortSignal,
): Promise<OpenCall> {
  const [target] = route.targets;
  if (!target) throw new RelayError('no_healthy_provider');

  let waited = 0;
  const iterator = target.adapter
    .chatStream({ ...request, model: target.upstreamModel }, { signal })
    [Symbol.asyncIterator]();
  const next = async () => {
    const startedAt = performance.now();
    try {
      return await iterator.next();
    } finally {
      waited += performance.now() - startedAt;
    }
  };

  let first: IteratorResult<UnifiedStreamEvent>;
  try {
    first = await next();
  } catch (error) {
    throw toClientError(error, target);
  }

  async function* events() {
    try {
      for (let result = first; !result.done; result = await next()) yield result.value;
    } finally {
      // Closes the connection when the reader stops early.
      await iterator.return?.(undefined);
    }
  }
  return { target, attempts: 1, events: events(), waitedMs: () => waited };
}

function toClientError(error: unknown, target: Target): unknown {
  if (!(error instanceof ProviderError)) return error;
  return new RelayError(error.retryable ? 'upstream_unavailable' : 'upstream_error', {
    message: `${target.provider}: ${error.message}`,
    cause: error,
  });
}
