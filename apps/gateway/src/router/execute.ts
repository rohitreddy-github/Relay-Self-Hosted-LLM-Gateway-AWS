import type { UnifiedChatRequest, UnifiedStreamEvent } from '@relay/shared';
import { RelayError } from '../lib/errors.js';
import { upstreamAttempts } from '../lib/metrics.js';
import { costMicro } from '../pricing/cost.js';
import type { Route, Target } from '../providers/registry.js';
import { ProviderError } from '../providers/types.js';
import type { Permit } from './circuit.js';
import type { Circuits } from './circuits.js';
import type { LatencyTracker } from './latency.js';
import { orderTargets, type TokenEstimate } from './select.js';
import { Semaphore } from './semaphore.js';

/** Where an answer comes from: a provider or a cache. */
export interface AnswerSource {
  /** Null when no provider was needed. */
  provider: string | null;
  upstreamModel: string;
  events: AsyncIterable<UnifiedStreamEvent>;
  /** Milliseconds spent waiting for providers so far. */
  waitedMs: () => number;
  /** What the answer costs in micro-USD. */
  cost: (promptTokens: number, completionTokens: number) => number;
}

/** One call to a provider, for the request log and the response headers. */
export interface AttemptLog {
  provider: string;
  upstreamModel: string;
  /** Short reason, if the call failed before the first token. */
  error?: string;
}

export interface RouterOptions {
  circuits: Circuits;
  latency: LatencyTracker;
  maxAttempts: number;
  /** Time for finding a provider that answers, over all attempts. */
  budgetMs: number;
  random?: () => number;
}

export interface ExecuteOptions {
  estimate: TokenEstimate;
  /** Aborted when the client has gone away. */
  signal: AbortSignal;
  /** Receives every attempt, also when all of them fail. */
  attempts: AttemptLog[];
}

/** How long a request may wait for a free slot at a busy provider. */
const QUEUE_MS = 2000;

type Events = AsyncIterator<UnifiedStreamEvent>;

type Outcome =
  | { attempt: Attempt; ok: true; first: IteratorResult<UnifiedStreamEvent>; events: Events }
  | { attempt: Attempt; ok: false; error: unknown };

interface Attempt {
  target: Target;
  log: AttemptLog;
  /** Never rejects. */
  outcome: Promise<Outcome>;
  /** Resolves when the first token takes longer than the provider is given. */
  slow: Promise<'slow'>;
  /** Cancels the call and frees its slot. */
  stop: () => void;
  release: () => void;
}

/** Finds a provider that answers. Until the first token, a failure is invisible to the client. */
export class Router {
  readonly #semaphores = new Map<string, Semaphore>();

  constructor(private readonly options: RouterOptions) {}

  async execute(
    route: Route,
    request: Omit<UnifiedChatRequest, 'model'>,
    { estimate, signal, attempts }: ExecuteOptions,
  ): Promise<AnswerSource & { provider: string }> {
    const { latency, maxAttempts, budgetMs, random } = this.options;
    const { candidates, lastResort } = this.#available(
      orderTargets(route, estimate, latency, random),
    );
    const running = new Set<Attempt>();
    let lastError: unknown;
    let hedged = false;
    let mayContinue = true;

    const startNext = (): boolean => {
      if (!mayContinue || attempts.length >= maxAttempts) return false;
      for (let target = candidates.shift(); target; target = candidates.shift()) {
        const permit = lastResort
          ? this.options.circuits.get(target.provider).acquireLastResort()
          : this.options.circuits.get(target.provider).acquire();
        if (!permit) continue;
        const log: AttemptLog = {
          provider: target.provider,
          upstreamModel: target.upstreamModel,
        };
        attempts.push(log);
        running.add(this.#start(target, permit, log, request, signal));
        return true;
      }
      return false;
    };

    let waited = 0;
    const waitFor = async <T>(promise: Promise<T>): Promise<T> => {
      const startedAt = performance.now();
      try {
        return await promise;
      } finally {
        waited += performance.now() - startedAt;
      }
    };

    const interrupted = Promise.withResolvers<'aborted' | 'out of time'>();
    const onAbort = () => interrupted.resolve('aborted');
    signal.addEventListener('abort', onAbort, { once: true });
    const deadline = setTimeout(() => interrupted.resolve('out of time'), budgetMs);
    try {
      signal.throwIfAborted();
      if (!startNext()) throw new RelayError('no_healthy_provider');
      while (running.size > 0) {
        const waiting: Promise<Outcome | 'slow' | 'aborted' | 'out of time'>[] = [
          interrupted.promise,
          ...Array.from(running, (attempt) => attempt.outcome),
        ];
        // At most one hedge per request: a second call that races the slow first one.
        if (!hedged) waiting.push(...Array.from(running, (attempt) => attempt.slow));
        const result = await waitFor(Promise.race(waiting));

        if (result === 'aborted') throw signal.reason;
        if (result === 'out of time') break;
        if (result === 'slow') {
          hedged = true;
          startNext();
          continue;
        }
        const { attempt } = result;
        running.delete(attempt);
        if (result.ok) return this.#commit(result, waitFor, () => waited);
        lastError = result.error;
        // A request that is wrong for one provider is not sent to the others.
        if (!mayFailOver(result.error)) mayContinue = false;
        startNext();
      }
      throw failure(attempts, lastError, { lastResort });
    } finally {
      clearTimeout(deadline);
      signal.removeEventListener('abort', onAbort);
      for (const attempt of running) attempt.stop();
    }
  }

  /** Leaves out providers with an open circuit, unless there is no other. */
  #available(targets: Target[]): { candidates: Target[]; lastResort: boolean } {
    const breaker = (target: Target) => this.options.circuits.get(target.provider);
    const candidates = targets.filter((target) => breaker(target).available);
    if (candidates.length > 0 || targets.length === 0) return { candidates, lastResort: false };
    const oldest = targets.reduce((a, b) => (breaker(b).openedAt < breaker(a).openedAt ? b : a));
    return { candidates: [oldest], lastResort: true };
  }

  #start(
    target: Target,
    permit: Permit,
    log: AttemptLog,
    request: Omit<UnifiedChatRequest, 'model'>,
    signal: AbortSignal,
  ): Attempt {
    const { circuits, latency } = this.options;
    const controller = new AbortController();
    const callSignal = AbortSignal.any([signal, controller.signal]);
    const slow = Promise.withResolvers<'slow'>();
    let ttftTimer: NodeJS.Timeout | undefined;
    let freeSlot = () => {};
    const release = () => {
      clearTimeout(ttftTimer);
      permit.release();
      freeSlot();
    };

    const call = async (): Promise<Outcome> => {
      const free = await this.#semaphore(target.provider).acquire(
        target.maxConcurrency,
        QUEUE_MS,
        callSignal,
      );
      if (!free) throw new BusyError();
      freeSlot = free;
      const startedAt = performance.now();
      ttftTimer = setTimeout(() => {
        permit.failure('no first token in time');
        latency.observe(target, performance.now() - startedAt);
        slow.resolve('slow');
      }, target.ttftTimeoutMs);
      const events = target.adapter
        .chatStream({ ...request, model: target.upstreamModel }, { signal: callSignal })
        [Symbol.asyncIterator]();
      const first = await events.next();
      clearTimeout(ttftTimer);
      permit.success();
      latency.observe(target, performance.now() - startedAt);
      return { attempt, ok: true, first, events };
    };

    const attempt: Attempt = {
      target,
      log,
      slow: slow.promise,
      release,
      stop: () => {
        controller.abort(new Error('Another provider was faster'));
        release();
      },
      outcome: call().catch((error: unknown): Outcome => {
        if (!callSignal.aborted) {
          log.error = describe(error);
          upstreamAttempts.inc({ provider: target.provider, result: 'failed' });
          if (error instanceof ProviderError && error.isAuthFailure) {
            circuits.get(target.provider).open(log.error);
          } else if (countsAsFailure(error)) {
            permit.failure(log.error);
          }
        }
        release();
        return { attempt, ok: false, error };
      }),
    };
    return attempt;
  }

  #commit(
    { attempt, first, events }: Extract<Outcome, { ok: true }>,
    waitFor: <T>(promise: Promise<T>) => Promise<T>,
    waitedMs: () => number,
  ): AnswerSource & { provider: string } {
    const { target } = attempt;
    const breaker = this.options.circuits.get(target.provider);
    upstreamAttempts.inc({ provider: target.provider, result: 'answered' });

    async function* read() {
      try {
        for (let result = first; !result.done; result = await waitFor(events.next())) {
          yield result.value;
        }
      } catch (error) {
        if (error instanceof ProviderError) breaker.reportInterruption();
        throw error;
      } finally {
        attempt.release();
        // Closes the connection when the reader stops early.
        await events.return?.(undefined);
      }
    }
    return {
      provider: target.provider,
      upstreamModel: target.upstreamModel,
      events: read(),
      waitedMs,
      cost: (prompt, completion) => costMicro(target, prompt, completion),
    };
  }

  #semaphore(provider: string): Semaphore {
    let semaphore = this.#semaphores.get(provider);
    if (!semaphore) this.#semaphores.set(provider, (semaphore = new Semaphore()));
    return semaphore;
  }
}

/** All slots of a provider stayed taken. This is not the fault of the provider. */
class BusyError extends Error {
  constructor() {
    super('too many requests at the same time');
  }
}

/** A wrong key affects only its own provider, so the others are still worth a try. */
function mayFailOver(error: unknown): boolean {
  if (error instanceof ProviderError) return error.retryable || error.isAuthFailure;
  return error instanceof BusyError;
}

function countsAsFailure(error: unknown): boolean {
  return error instanceof ProviderError && error.retryable && error.kind !== 'unsupported';
}

/** Names the kind of error only, because texts of providers may contain anything. */
function describe(error: unknown): string {
  if (error instanceof BusyError) return error.message;
  if (!(error instanceof ProviderError)) return 'internal error';
  return error.status ? `HTTP ${error.status}` : `${error.kind} error`;
}

function failure(
  attempts: AttemptLog[],
  lastError: unknown,
  { lastResort }: { lastResort: boolean },
): unknown {
  if (lastError && !(lastError instanceof ProviderError || lastError instanceof BusyError)) {
    return lastError;
  }
  const last = attempts.at(-1);
  if (lastError instanceof ProviderError && !mayFailOver(lastError) && last) {
    return new RelayError('upstream_error', {
      message: `${last.provider}: ${lastError.message}`,
      cause: lastError,
    });
  }
  const details = attempts
    .map(({ provider, error }) => `${provider}: ${error ?? 'no answer in time'}`)
    .join(', ');
  return new RelayError(lastResort ? 'no_healthy_provider' : 'upstream_unavailable', {
    message: `No provider could answer (${details}).`,
    cause: lastError,
  });
}
