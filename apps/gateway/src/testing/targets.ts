import type { UnifiedStreamEvent } from '@relay/shared';
import type { Route, Target } from '../providers/registry.js';

export function fakeTarget(provider: string, values: Partial<Target> = {}): Target {
  return {
    provider,
    upstreamModel: 'm',
    adapter: { chatStream: () => answer(provider) },
    position: 0,
    weight: 1,
    inputPriceMicroPerMtok: 0,
    outputPriceMicroPerMtok: 0,
    timeoutMs: 30_000,
    ttftTimeoutMs: 4000,
    maxConcurrency: 10,
    ...values,
  };
}

export function fakeRoute(strategy: Route['strategy'], targets: Target[]): Route {
  return {
    alias: 'r',
    strategy,
    cacheable: true,
    globalCache: false,
    semanticThreshold: null,
    direct: false,
    targets,
  };
}

/** Answers with a single text. */
export async function* answer(text: string): AsyncGenerator<UnifiedStreamEvent> {
  yield await Promise.resolve({ type: 'delta' as const, text });
  yield { type: 'finish', reason: 'stop' };
}
