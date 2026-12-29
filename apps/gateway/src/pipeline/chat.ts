import type { FinishReason } from '@relay/shared';
import type { FastifyInstance } from 'fastify';
import type { Embedder } from '../embeddings/local.js';
import { RelayError, toRelayError } from '../lib/errors.js';
import { countPromptTokens, countTokens } from '../lib/tokens.js';
import { costMicro } from '../pricing/cost.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { AnswerSource, AttemptLog, Router } from '../router/execute.js';
import type { Authenticator, AuthContext } from './auth.js';
import type { BudgetGuard, BudgetReservation } from './budgets.js';
import { replay, type CachedAnswer } from './cache/answer.js';
import type { ExactCache } from './cache/exact.js';
import { toCacheRequest } from './cache/request.js';
import type { SemanticCache } from './cache/semantic.js';
import {
  LOCAL_EMBEDDING_MODEL,
  mayUseLocalEmbeddings,
  registerEmbeddingsRoute,
} from './embeddings.js';
import { maskMessages } from './pii/mask.js';
import { AnswerRestorer, encodeForJson, restoreText } from './pii/restore.js';
import { mayUseRoute, parseChatRequest, selectRoute, toUnified } from './normalise.js';
import {
  chatCompletion,
  ChatStreamWriter,
  ToolCallCollector,
  toUsage,
  type ResponseMeta,
} from './respond.js';
import type { RateLimiter, RateLimitReservation } from './rate-limits.js';
import type { RequestRecord } from './record.js';

/** Assumed answer length when the client sets no limit. Corrected after the call. */
const DEFAULT_COMPLETION_ESTIMATE = 512;

export interface ChatDependencies {
  authenticator: Authenticator;
  registry: ProviderRegistry;
  router: Router;
  rateLimiter: RateLimiter;
  budgets: BudgetGuard;
  /** Tells the model to keep placeholders when personal data was masked. */
  piiSystemNote: boolean;
  exactCache: ExactCache;
  semanticCache: SemanticCache;
  /** Undefined when the gateway runs without a local model. */
  localEmbedder: Embedder | undefined;
  /** Requests above this temperature want varied answers, so they skip the caches. */
  cacheMaxTemperature: number;
  /** Receives one record for every authenticated request, after its response has ended. */
  onFinished: (record: RequestRecord, auth: AuthContext) => void;
}

export function registerPublicRoutes(app: FastifyInstance, deps: ChatDependencies): void {
  const { authenticator, registry, rateLimiter, budgets, onFinished } = deps;

  app.get('/v1/models', async (request) => {
    const auth = await authenticator.authenticate(request.headers.authorization);
    const models = registry
      .listRoutes()
      .filter((route) => mayUseRoute(auth, route))
      .map((route) => route.alias);
    if (deps.localEmbedder && mayUseLocalEmbeddings(auth)) models.push(LOCAL_EMBEDDING_MODEL);
    return {
      object: 'list',
      data: models.map((id) => ({ id, object: 'model', created: 0, owned_by: 'relay' })),
    };
  });
  registerEmbeddingsRoute(app, deps);

  app.post('/v1/chat/completions', async (request, reply) => {
    const startedAt = performance.now() - reply.elapsedTime;
    const elapsed = () => performance.now() - startedAt;
    const auth: AuthContext = await authenticator.authenticate(request.headers.authorization);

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
      timings: { auth: elapsed() },
      createdAt: new Date(),
    };
    let upstreamWaitMs = () => 0;
    let rateLimit: RateLimitReservation | undefined;
    let budget: BudgetReservation | undefined;
    const attempts: AttemptLog[] = [];

    // Stops the provider call when the client goes away before the answer is complete.
    const clientGone = new AbortController();
    reply.raw.once('close', () => {
      if (!reply.raw.writableFinished) clientGone.abort(new RelayError('client_closed'));
    });

    try {
      const body = parseChatRequest(request.body);
      record.stream = body.stream ?? false;
      const route = selectRoute(registry, auth, body.model);
      record.routeAlias = route.alias;

      const promptEstimate = countPromptTokens(body.messages);
      const completionEstimate =
        body.max_completion_tokens ?? body.max_tokens ?? DEFAULT_COMPLETION_ESTIMATE;
      rateLimit = await rateLimiter.reserve(auth, promptEstimate + completionEstimate);
      reply.headers(rateLimit.headers);
      // Any target may end up answering, so the most expensive one has to fit.
      const costs = route.targets.map((t) => costMicro(t, promptEstimate, completionEstimate));
      budget = await budgets.reserve(auth, Math.max(0, ...costs));
      record.timings.limits = elapsed() - record.timings.auth!;

      const piiStartedAt = elapsed();
      const { messages, map: pii } = maskMessages(body.messages, auth.key.piiMode, {
        addNote: deps.piiSystemNote,
      });
      record.piiMaskedCount = pii.size;
      record.timings.pii = elapsed() - piiStartedAt;

      const cacheStartedAt = elapsed();
      const cacheRequest = toCacheRequest(body, messages, route, auth, {
        maxTemperature: deps.cacheMaxTemperature,
      });
      let cached = cacheRequest && (await deps.exactCache.find(cacheRequest));
      if (cached) record.cache = 'exact';
      const useSemantic = cacheRequest && auth.key.cacheMode === 'semantic';
      if (useSemantic && !cached) {
        const hit = await deps.semanticCache.find(cacheRequest, route.semanticThreshold);
        if (hit) {
          cached = hit.answer;
          record.cache = 'semantic';
          record.cacheSimilarity = hit.similarity;
        }
      }
      if (cached) record.savedMicro = cached.costMicro;
      record.timings.cache = elapsed() - cacheStartedAt;

      record.status = 'error';
      const source: AnswerSource = cached
        ? fromCache(cached)
        : await deps.router.execute(
            route,
            { ...toUnified(body), messages },
            {
              estimate: { promptTokens: promptEstimate, completionTokens: completionEstimate },
              signal: clientGone.signal,
              attempts,
            },
          );
      upstreamWaitMs = source.waitedMs;
      Object.assign(record, {
        providerName: source.provider,
        upstreamModel: source.upstreamModel,
        failover: attempts.length > 0 && attempts[0]?.provider !== source.provider,
        ttftMs: elapsed(),
      });

      const headers = {
        ...rateLimit.headers,
        'x-relay-request-id': request.id,
        'x-relay-provider': source.provider ?? 'cache',
        'x-relay-upstream-model': source.upstreamModel,
        'x-relay-cache': record.cache ?? 'none',
        ...(record.cacheSimilarity != null && {
          'x-relay-cache-similarity': record.cacheSimilarity.toFixed(3),
        }),
        'x-relay-attempts': String(attempts.length),
      };
      const meta: ResponseMeta = {
        requestId: request.id,
        model: body.model,
        created: Math.floor(Date.now() / 1000),
      };

      let writer: ChatStreamWriter | undefined;
      if (record.stream) {
        reply.hijack();
        writer = new ChatStreamWriter(reply.raw, meta, headers);
      }

      // Stays masked. Only what goes to the client is restored.
      let text = '';
      let finish: FinishReason = 'stop';
      let reported: { promptTokens: number; completionTokens: number } | undefined;
      const toolCalls = new ToolCallCollector();
      const restorer = new AnswerRestorer(pii);
      const sendHeldBack = async (stream: ChatStreamWriter) => {
        const rest = restorer.flush();
        if (rest.text) await stream.text(rest.text);
        if (rest.toolCalls.length > 0) await stream.toolCalls(rest.toolCalls);
      };
      const countUsage = () => {
        const { promptTokens, completionTokens } = reported ?? {
          promptTokens: countPromptTokens(messages),
          completionTokens: countTokens(text + toolCalls.text()),
        };
        Object.assign(record, {
          promptTokens,
          completionTokens,
          tokensEstimated: !reported,
          costMicro: source.cost(promptTokens, completionTokens),
        });
        return toUsage(promptTokens, completionTokens);
      };

      try {
        for await (const event of source.events) {
          if (event.type === 'delta') {
            text += event.text;
            const visible = restorer.text(event.text);
            if (visible) await writer?.text(visible);
          } else if (event.type === 'tool_call_delta') {
            toolCalls.add(event.raw);
            await writer?.toolCalls(restorer.toolCalls(event.raw));
          } else if (event.type === 'finish') {
            finish = event.reason;
          } else {
            reported = event;
          }
        }
      } catch (error) {
        countUsage();
        if (clientGone.signal.aborted) throw clientGone.signal.reason;
        const interrupted = new RelayError('upstream_interrupted', { cause: error });
        if (!writer) throw interrupted;
        recordError(record, interrupted);
        await sendHeldBack(writer);
        writer.fail(interrupted);
        return await reply;
      }

      const usage = countUsage();
      if (writer) {
        await sendHeldBack(writer);
        await writer.finish(finish, body.stream_options?.include_usage ? usage : undefined);
      } else {
        const restoredCalls = toolCalls.result().map((toolCall) => ({
          ...toolCall,
          function: {
            ...toolCall.function,
            arguments: restoreText(toolCall.function.arguments, pii, encodeForJson),
          },
        }));
        await reply.headers(headers).send(
          chatCompletion(meta, {
            text: restoreText(text, pii),
            toolCalls: restoredCalls,
            finish,
            usage,
          }),
        );
      }
      record.status = 'ok';
      if (cacheRequest && !cached && text && (finish === 'stop' || finish === 'length')) {
        const answer: CachedAnswer = {
          text,
          finish,
          maxTokens: cacheRequest.maxTokens,
          promptTokens: usage.prompt_tokens,
          completionTokens: usage.completion_tokens,
          costMicro: record.costMicro ?? 0,
          upstreamModel: source.upstreamModel,
        };
        void deps.exactCache.store(cacheRequest, answer);
        if (useSemantic) void deps.semanticCache.store(cacheRequest, answer);
      }
      return await reply;
    } catch (error) {
      const relayError = toRelayError(error);
      recordError(record, relayError);
      // Nobody is left to read an error message.
      if (relayError.code === 'client_closed') {
        if (!reply.sent) reply.hijack();
        return await reply;
      }
      if (reply.raw.headersSent) {
        request.log.error({ err: error }, 'stream failed');
        reply.raw.destroy();
        return await reply;
      }
      throw error;
    } finally {
      record.latencyMs = elapsed();
      record.attempts = attempts.length;
      // Without an answer, the log names the provider that was tried last.
      record.providerName ??= attempts.at(-1)?.provider ?? null;
      record.upstreamMs = upstreamWaitMs();
      record.overheadMs = record.latencyMs - record.upstreamMs;
      void budget?.settle(record.costMicro ?? 0);
      // Cached answers use no provider tokens, so they do not count against the limit.
      const cacheHit = (record.cache ?? 'none') !== 'none';
      const usedTokens = (record.promptTokens ?? 0) + (record.completionTokens ?? 0);
      void rateLimit?.settle(cacheHit ? 0 : usedTokens);
      onFinished(record, auth);
    }
  });
}

function fromCache(answer: CachedAnswer): AnswerSource {
  return {
    provider: null,
    upstreamModel: answer.upstreamModel,
    events: replay(answer),
    waitedMs: () => 0,
    cost: () => 0,
  };
}

function recordError(record: RequestRecord, error: RelayError): void {
  record.errorCode = error.code;
  record.httpStatus = error.status;
}
