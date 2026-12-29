import { sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { usageDropped } from '../lib/metrics.js';
import type { Db } from '../db/client.js';
import { requests, usageDaily } from '../db/schema.js';
import type { RequestRecord } from './record.js';

const FLUSH_INTERVAL_MS = 500;
const BATCH_SIZE = 200;
const MAX_QUEUED = 10_000;

type DailyRow = Required<typeof usageDaily.$inferInsert>;

/**
 * Writes request records in the background, so logging never delays an answer. While the
 * database is down records wait in memory. Beyond the limit the oldest are lost.
 */
export class UsageWriter {
  #queue: RequestRecord[] = [];
  #timer: NodeJS.Timeout | undefined;
  #flushing: Promise<void> | undefined;
  #dropped = 0;

  constructor(
    private readonly db: Db,
    private readonly logger: FastifyBaseLogger,
    private readonly maxQueued = MAX_QUEUED,
  ) {}

  get dropped(): number {
    return this.#dropped;
  }

  get queued(): number {
    return this.#queue.length;
  }

  start(): void {
    this.#timer = setInterval(() => void this.flush(), FLUSH_INTERVAL_MS);
    this.#timer.unref();
  }

  add(record: RequestRecord): void {
    this.#queue.push(record);
    if (this.#queue.length > this.maxQueued) {
      this.#queue.shift();
      this.#dropped += 1;
      usageDropped.inc();
      // One line per thousand, because this happens while the system is already in trouble.
      if (this.#dropped % 1000 === 1) {
        this.logger.warn({ dropped: this.#dropped }, 'usage queue is full, dropping old records');
      }
    }
    if (this.#queue.length >= BATCH_SIZE && this.#timer) void this.flush();
  }

  /** Writes everything that is queued. Failed batches stay queued for the next try. */
  flush(): Promise<void> {
    this.#flushing ??= this.#drain().finally(() => (this.#flushing = undefined));
    return this.#flushing;
  }

  async close(): Promise<void> {
    clearInterval(this.#timer);
    await this.flush();
    // Records added while the first flush was running.
    if (this.#queue.length > 0) await this.flush();
    if (this.#queue.length > 0) {
      this.logger.error({ lost: this.#queue.length }, 'usage records lost at shutdown');
    }
  }

  async #drain(): Promise<void> {
    while (this.#queue.length > 0) {
      const batch = this.#queue.slice(0, BATCH_SIZE);
      try {
        await writeBatch(this.db, batch);
      } catch (err) {
        this.logger.warn({ err, queued: this.#queue.length }, 'usage write failed, will retry');
        return;
      }
      // Records may have been dropped from the front in the meantime.
      const written = new Set(batch);
      this.#queue = this.#queue.filter((record) => !written.has(record));
    }
  }
}

async function writeBatch(db: Db, batch: RequestRecord[]): Promise<void> {
  await db.transaction(async (tx) => {
    // If an earlier try was saved but its confirmation got lost, those rows already exist and
    // must not be added to the daily totals a second time.
    const inserted = await tx
      .insert(requests)
      .values(batch)
      .onConflictDoNothing()
      .returning({ id: requests.id });
    const isNew = new Set(inserted.map((row) => row.id));
    const daily = summarize(batch.filter((record) => isNew.has(record.id)));
    if (daily.length === 0) return;

    const add = (column: keyof typeof COUNTERS) =>
      sql`${usageDaily[column]} + excluded.${sql.identifier(COUNTERS[column])}`;
    await tx
      .insert(usageDaily)
      .values(daily)
      .onConflictDoUpdate({
        target: [
          usageDaily.day,
          usageDaily.apiKeyId,
          usageDaily.routeAlias,
          usageDaily.providerName,
        ],
        set: {
          requests: add('requests'),
          errors: add('errors'),
          cacheHitsExact: add('cacheHitsExact'),
          cacheHitsSemantic: add('cacheHitsSemantic'),
          promptTokens: add('promptTokens'),
          completionTokens: add('completionTokens'),
          costMicro: add('costMicro'),
          savedMicro: add('savedMicro'),
        },
      });
  });
}

const COUNTERS = {
  requests: 'requests',
  errors: 'errors',
  cacheHitsExact: 'cache_hits_exact',
  cacheHitsSemantic: 'cache_hits_semantic',
  promptTokens: 'prompt_tokens',
  completionTokens: 'completion_tokens',
  costMicro: 'cost_micro',
  savedMicro: 'saved_micro',
} as const;

/** One row per key, because a single upsert cannot touch the same row twice. */
function summarize(batch: RequestRecord[]): DailyRow[] {
  const rows = new Map<string, DailyRow>();
  for (const record of batch) {
    const day = record.createdAt.toISOString().slice(0, 10);
    const providerName = record.providerName ?? '';
    const key = [day, record.apiKeyId, record.routeAlias, providerName].join('\n');
    const row = rows.get(key) ?? {
      day,
      teamId: record.teamId,
      apiKeyId: record.apiKeyId,
      routeAlias: record.routeAlias,
      providerName,
      requests: 0,
      errors: 0,
      cacheHitsExact: 0,
      cacheHitsSemantic: 0,
      promptTokens: 0,
      completionTokens: 0,
      costMicro: 0,
      savedMicro: 0,
    };
    row.requests += 1;
    row.errors += record.status === 'error' ? 1 : 0;
    row.cacheHitsExact += record.cache === 'exact' ? 1 : 0;
    row.cacheHitsSemantic += record.cache === 'semantic' ? 1 : 0;
    row.promptTokens += record.promptTokens ?? 0;
    row.completionTokens += record.completionTokens ?? 0;
    row.costMicro += record.costMicro ?? 0;
    row.savedMicro += record.savedMicro ?? 0;
    rows.set(key, row);
  }
  // A fixed order keeps gateway instances from deadlocking on each other's rows.
  return [...rows].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, row]) => row);
}
