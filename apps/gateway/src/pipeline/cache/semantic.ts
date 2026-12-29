import { messageText } from '@relay/shared';
import { and, cosineDistance, eq, gt, lt, sql } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import type { Db } from '../../db/client.js';
import { semanticCache } from '../../db/schema.js';
import type { Embedder } from '../../embeddings/local.js';
import { semanticSkipped } from '../../lib/metrics.js';
import { withTimeout } from '../../lib/time.js';
import { cachedAnswerSchema, fitsLimit, type CachedAnswer } from './answer.js';
import { sameCriticalTokens } from './guard.js';
import { canonicalText, hashRequest, type CacheRequest } from './request.js';

export interface SemanticCacheOptions {
  db: Db;
  embedder: Embedder;
  logger: FastifyBaseLogger;
  threshold: number;
  ttlSeconds: number;
  maxRowsPerNamespace: number;
}

export interface SemanticHit {
  answer: CachedAnswer;
  similarity: number;
}

/** For each of the two steps, computing the embedding and searching. */
const STEP_TIMEOUT_MS = 50;
const CANDIDATES = 3;
const DUPLICATE_SIMILARITY = 0.99;
const CLEANUP_INTERVAL_MS = 3_600_000;

/**
 * Answers for questions that mean the same as an earlier one. Only the last user message is
 * compared by meaning. Everything before it must be equal.
 */
export class SemanticCache {
  #timer: NodeJS.Timeout | undefined;

  constructor(private readonly options: SemanticCacheOptions) {}

  get threshold(): number {
    return this.options.threshold;
  }

  start(): void {
    this.#timer = setInterval(() => {
      this.cleanUp().catch((err: unknown) =>
        this.options.logger.warn({ err }, 'semantic cache cleanup failed'),
      );
    }, CLEANUP_INTERVAL_MS);
    this.#timer.unref();
  }

  close(): void {
    clearInterval(this.#timer);
  }

  /** Any problem counts as a miss, because a slow cache must not slow down the request. */
  async find(
    request: CacheRequest,
    routeThreshold: number | null,
  ): Promise<SemanticHit | undefined> {
    const question = toQuestion(request);
    if (!question) return undefined;
    try {
      const embedding = await withTimeout(
        this.options.embedder.embed(question.text),
        STEP_TIMEOUT_MS,
      );
      const threshold = routeThreshold ?? this.options.threshold;
      const match = await withTimeout(
        this.#search(request, question, embedding, threshold),
        STEP_TIMEOUT_MS,
      );
      if (!match) return undefined;
      this.#countHit(match.id);
      return { answer: match.answer, similarity: match.similarity };
    } catch (err) {
      semanticSkipped.inc();
      this.options.logger.warn({ err }, 'semantic cache skipped');
      return undefined;
    }
  }

  async store(request: CacheRequest, answer: CachedAnswer): Promise<void> {
    const question = toQuestion(request);
    if (!question) return;
    const { db, embedder, logger, ttlSeconds } = this.options;
    try {
      const embedding = await embedder.embed(question.text);
      if (await this.#search(request, question, embedding, DUPLICATE_SIMILARITY)) return;
      await db.insert(semanticCache).values({
        namespace: request.namespace,
        routeAlias: request.routeAlias,
        contextHash: question.contextHash,
        queryText: question.text,
        embedding,
        responseJson: answer,
        promptTokens: answer.promptTokens,
        completionTokens: answer.completionTokens,
        costMicro: answer.costMicro,
        expiresAt: new Date(Date.now() + ttlSeconds * 1000),
      });
    } catch (err) {
      logger.warn({ err }, 'semantic cache write failed');
    }
  }

  /** Deletes the entries of a namespace, a route or both. Returns how many there were. */
  async purge(namespace?: string, routeAlias?: string): Promise<number> {
    const deleted = await this.options.db
      .delete(semanticCache)
      .where(
        and(
          namespace ? eq(semanticCache.namespace, namespace) : undefined,
          routeAlias ? eq(semanticCache.routeAlias, routeAlias) : undefined,
        ),
      )
      .returning({ id: semanticCache.id });
    return deleted.length;
  }

  /** Removes expired entries, and the least recently used ones of namespaces that are too big. */
  async cleanUp(): Promise<void> {
    const { db, maxRowsPerNamespace } = this.options;
    await db.delete(semanticCache).where(lt(semanticCache.expiresAt, new Date()));
    await db.execute(sql`
      delete from semantic_cache where id in (
        select id from (
          select id, row_number() over (
            partition by namespace order by coalesce(last_hit_at, created_at) desc
          ) as position
          from semantic_cache
        ) ranked
        where position > ${maxRowsPerNamespace}
      )`);
  }

  async #search(
    request: CacheRequest,
    question: Question,
    embedding: number[],
    threshold: number,
  ): Promise<(SemanticHit & { id: string }) | undefined> {
    const distance = cosineDistance(semanticCache.embedding, embedding);
    const rows = await this.options.db
      .select({
        id: semanticCache.id,
        queryText: semanticCache.queryText,
        response: semanticCache.responseJson,
        similarity: sql<number>`1 - (${distance})`.mapWith(Number),
      })
      .from(semanticCache)
      .where(
        and(
          eq(semanticCache.namespace, request.namespace),
          eq(semanticCache.routeAlias, request.routeAlias),
          eq(semanticCache.contextHash, question.contextHash),
          gt(semanticCache.expiresAt, new Date()),
        ),
      )
      .orderBy(distance)
      .limit(CANDIDATES);

    for (const { id, queryText, response, similarity } of rows) {
      if (similarity < threshold) break;
      const { data: answer } = cachedAnswerSchema.safeParse(response);
      if (answer && fitsLimit(answer, request) && sameCriticalTokens(queryText, question.text)) {
        return { id, answer, similarity };
      }
    }
    return undefined;
  }

  #countHit(id: string): void {
    this.options.db
      .update(semanticCache)
      .set({ hits: sql`${semanticCache.hits} + 1`, lastHitAt: new Date() })
      .where(eq(semanticCache.id, id))
      .then(undefined, (err: unknown) =>
        this.options.logger.warn({ err }, 'semantic cache hit was not counted'),
      );
  }
}

interface Question {
  text: string;
  /** Covers the system prompt, all earlier turns and the settings. */
  contextHash: string;
}

function toQuestion({ messages, params }: CacheRequest): Question | undefined {
  const last = messages.at(-1);
  const text = last?.role === 'user' ? canonicalText(messageText(last)) : '';
  return text ? { text, contextHash: hashRequest(messages.slice(0, -1), params) } : undefined;
}
