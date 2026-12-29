import { messageText } from '@relay/shared';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { EMBEDDING_DIMENSIONS } from '../db/schema.js';
import type { Embedder } from '../embeddings/local.js';
import { RelayError, toRelayError } from '../lib/errors.js';
import { countTokens } from '../lib/tokens.js';
import { parseBody } from '../lib/validate.js';
import { costMicro } from '../pricing/cost.js';
import type { ProviderRegistry, Target } from '../providers/registry.js';
import { ProviderError } from '../providers/types.js';
import type { Authenticator, AuthContext } from './auth.js';
import type { BudgetGuard, BudgetReservation } from './budgets.js';
import { selectRoute } from './normalise.js';
import { maskMessages } from './pii/mask.js';
import type { RateLimiter, RateLimitReservation } from './rate-limits.js';
import type { RequestRecord } from './record.js';

/** The model that runs inside the gateway. It is free and needs no provider. */
export const LOCAL_EMBEDDING_MODEL = 'relay/embed';
const MAX_INPUTS = 256;
const PROVIDER_TIMEOUT_MS = 30_000;

const embeddingsRequestSchema = z.object({
  model: z.string().min(1),
  input: z.union([
    z.string().min(1),
    z.array(z.string().min(1), 'must be a string or an array of strings').min(1).max(MAX_INPUTS),
  ]),
  /** The official SDKs ask for base64 unless the caller chooses otherwise. */
  encoding_format: z.enum(['float', 'base64']).default('float'),
  dimensions: z.number().int().positive().optional(),
});

export interface EmbeddingsDependencies {
  authenticator: Authenticator;
  registry: ProviderRegistry;
  rateLimiter: RateLimiter;
  budgets: BudgetGuard;
  /** Undefined when the gateway runs without a local model. */
  localEmbedder: Embedder | undefined;
  onFinished: (record: RequestRecord, auth: AuthContext) => void;
}

export function registerEmbeddingsRoute(app: FastifyInstance, deps: EmbeddingsDependencies): void {
  app.post('/v1/embeddings', async (request, reply) => {
    const startedAt = performance.now() - reply.elapsedTime;
    const auth = await deps.authenticator.authenticate(request.headers.authorization);
    const record: RequestRecord = {
      id: request.id,
      apiKeyId: auth.key.id,
      teamId: auth.team.id,
      routeAlias: '',
      status: 'rejected',
      httpStatus: 200,
      stream: false,
      latencyMs: 0,
      overheadMs: 0,
      timings: { auth: performance.now() - startedAt },
      createdAt: new Date(),
    };
    let rateLimit: RateLimitReservation | undefined;
    let budget: BudgetReservation | undefined;
    const clientGone = new AbortController();
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) clientGone.abort(new RelayError('client_closed'));
    });

    try {
      const body = parseBody(embeddingsRequestSchema, request.body);
      const target = selectTarget(deps, auth, body.model);
      record.routeAlias = body.model;
      const inputs = [body.input].flat();
      const tokens = inputs.reduce((sum, text) => sum + countTokens(text), 0);
      const cost = target ? costMicro(target, tokens, 0) : 0;
      rateLimit = await deps.rateLimiter.reserve(auth, tokens);
      reply.headers(rateLimit.headers);
      budget = await deps.budgets.reserve(auth, cost);

      const { messages, map } = maskMessages(
        inputs.map((content) => ({ role: 'user', content })),
        auth.key.piiMode,
        { addNote: false },
      );
      const texts = messages.map(messageText);
      record.piiMaskedCount = map.size;
      record.status = 'error';

      const embedStartedAt = performance.now();
      const embeddings = target
        ? await embedWithProvider(target, texts, body.dimensions, clientGone.signal)
        : await embedLocally(deps.localEmbedder, texts, body.dimensions, clientGone.signal);
      const embedMs = performance.now() - embedStartedAt;
      record.timings.embed = embedMs;
      Object.assign(record, {
        providerName: target?.provider ?? null,
        upstreamModel: target?.upstreamModel ?? LOCAL_EMBEDDING_MODEL,
        attempts: target ? 1 : 0,
        upstreamMs: target ? embedMs : 0,
        promptTokens: tokens,
        completionTokens: 0,
        tokensEstimated: true,
        costMicro: cost,
        status: 'ok',
      });
      return await reply
        .headers({
          'x-relay-request-id': request.id,
          'x-relay-provider': target?.provider ?? 'local',
        })
        .send({
          object: 'list',
          model: body.model,
          data: embeddings.map((embedding, index) => ({
            object: 'embedding',
            index,
            embedding: body.encoding_format === 'base64' ? toBase64(embedding) : embedding,
          })),
          usage: { prompt_tokens: tokens, total_tokens: tokens },
        });
    } catch (error) {
      const relayError = toRelayError(error);
      record.errorCode = relayError.code;
      record.httpStatus = relayError.status;
      if (relayError.code !== 'client_closed') throw error;
      if (!reply.sent) reply.hijack();
      return await reply;
    } finally {
      record.latencyMs = performance.now() - startedAt;
      record.overheadMs = record.latencyMs - (record.upstreamMs ?? 0);
      void budget?.settle(record.costMicro ?? 0);
      void rateLimit?.settle(record.promptTokens ?? 0);
      deps.onFinished(record, auth);
    }
  });
}

export function mayUseLocalEmbeddings({ key }: AuthContext): boolean {
  return key.allowedRoutes.length === 0 || key.allowedRoutes.includes(LOCAL_EMBEDDING_MODEL);
}

/** Returns undefined for the local model. */
function selectTarget(
  { registry, localEmbedder }: EmbeddingsDependencies,
  auth: AuthContext,
  model: string,
): Target | undefined {
  if (model === LOCAL_EMBEDDING_MODEL && localEmbedder) {
    if (mayUseLocalEmbeddings(auth)) return undefined;
    throw new RelayError('route_not_allowed');
  }
  const target = selectRoute(registry, auth, model).targets.find((item) => item.adapter.embed);
  if (target) return target;
  throw new RelayError('invalid_request', {
    message: `The model "${model.slice(0, 100)}" cannot create embeddings.`,
  });
}

async function embedWithProvider(
  target: Target,
  texts: string[],
  dimensions: number | undefined,
  clientGone: AbortSignal,
): Promise<number[][]> {
  try {
    return await target.adapter.embed!(texts, target.upstreamModel, {
      signal: AbortSignal.any([clientGone, AbortSignal.timeout(PROVIDER_TIMEOUT_MS)]),
      ...(dimensions && { dimensions }),
    });
  } catch (error) {
    clientGone.throwIfAborted();
    throw toClientError(error, target);
  }
}

function toClientError(error: unknown, target: Target): unknown {
  if (!(error instanceof ProviderError)) return error;
  return new RelayError(error.retryable ? 'upstream_unavailable' : 'upstream_error', {
    message: `${target.provider}: ${error.message}`,
    cause: error,
  });
}

/** One text at a time, so that a large batch leaves room for semantic cache lookups. */
async function embedLocally(
  embedder: Embedder | undefined,
  texts: string[],
  dimensions: number | undefined,
  clientGone: AbortSignal,
): Promise<number[][]> {
  if (!embedder) throw new RelayError('internal_error');
  if (dimensions && dimensions !== EMBEDDING_DIMENSIONS) {
    throw new RelayError('invalid_request', {
      message: `dimensions: ${LOCAL_EMBEDDING_MODEL} always returns ${EMBEDDING_DIMENSIONS} dimensions`,
    });
  }
  const embeddings: number[][] = [];
  for (const text of texts) {
    clientGone.throwIfAborted();
    embeddings.push(await embedder.embed(text));
  }
  return embeddings;
}

function toBase64(embedding: number[]): string {
  return Buffer.from(new Float32Array(embedding).buffer).toString('base64');
}
