import type { FastifyBaseLogger } from 'fastify';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import type { Target } from '../providers/registry.js';

const ALPHA = 0.2;
/** With fewer samples than this, the average says little about a target. */
const MIN_SAMPLES = 10;
const SAVE_INTERVAL_MS = 5000;
const REDIS_KEY = 'router:ttft';

const statsSchema = z.object({ averageMs: z.number(), samples: z.number() });
type TargetName = Pick<Target, 'provider' | 'upstreamModel'>;
export type LatencyStats = z.infer<typeof statsSchema>;

/**
 * Moving average of the time to the first token, per target. It is copied to Redis, so that a
 * restarted gateway does not have to measure again.
 */
export class LatencyTracker {
  readonly #stats = new Map<string, LatencyStats>();
  readonly #changed = new Set<string>();
  #timer: NodeJS.Timeout | undefined;

  observe(target: Target, ttftMs: number): void {
    const id = targetId(target);
    const old = this.#stats.get(id);
    this.#stats.set(id, {
      averageMs: old ? ALPHA * ttftMs + (1 - ALPHA) * old.averageMs : ttftMs,
      samples: (old?.samples ?? 0) + 1,
    });
    this.#changed.add(id);
  }

  get(target: TargetName): LatencyStats | undefined {
    return this.#stats.get(targetId(target));
  }

  /** Undefined as long as the target has not been measured often enough. */
  averageMs(target: Target): number | undefined {
    const stats = this.get(target);
    return stats && stats.samples >= MIN_SAMPLES ? stats.averageMs : undefined;
  }

  start(redis: Redis, logger: FastifyBaseLogger): void {
    const run = (step: Promise<void>) =>
      step.catch((err: unknown) => logger.warn({ err }, 'latency averages were not synchronised'));
    if (redis.status === 'ready') void run(this.load(redis));
    else redis.once('ready', () => void run(this.load(redis)));
    this.#timer = setInterval(() => void run(this.save(redis)), SAVE_INTERVAL_MS);
    this.#timer.unref();
  }

  close(): void {
    clearInterval(this.#timer);
  }

  async load(redis: Redis): Promise<void> {
    for (const [id, json] of Object.entries(await redis.hgetall(REDIS_KEY))) {
      const { data } = statsSchema.safeParse(JSON.parse(json));
      if (data && !this.#stats.has(id)) this.#stats.set(id, data);
    }
  }

  async save(redis: Redis): Promise<void> {
    if (this.#changed.size === 0) return;
    const entries = [...this.#changed].map((id) => [id, JSON.stringify(this.#stats.get(id))]);
    this.#changed.clear();
    await redis.hset(REDIS_KEY, Object.fromEntries(entries) as Record<string, string>);
  }
}

function targetId({ provider, upstreamModel }: TargetName): string {
  return `${provider}/${upstreamModel}`;
}
