import type { FinishReason } from '@relay/shared';
import type { FastifyInstance } from 'fastify';
import { RelayError, toRelayError } from '../lib/errors.js';
import { countPromptTokens, countTokens } from '../lib/tokens.js';
import { costMicro } from '../pricing/cost.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { Authenticator, AuthContext } from './auth.js';
import type { BudgetGuard, BudgetReservation } from './budgets.js';
import { execute } from './execute.js';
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
  rateLimiter: RateLimiter;
  budgets: BudgetGuard;
  /** Tells the model to keep placeholders when personal data was masked. */
  piiSystemNote: boolean;
  /** Receives one record for every authenticated request, after its response has ended. */
  onFinished: (record: RequestRecord) => void;
}

export function registerPublicRoutes(app: FastifyInstance, deps: ChatDependencies): void {
  const { authenticator, registry, rateLimiter, budgets, onFinished } = deps;

  app.get('/v1/models', async (request) => {
    const auth = await authenticator.authenticate(request.headers.authorization);
    return {
      object: 'list',
      data: registry
        .listRoutes()
        .filter((route) => mayUseRoute(auth, route))
        .map((route) => ({ id: route.alias, object: 'model', created: 0, owned_by: 'relay' })),
    };
  });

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

      record.status = 'error';
      const call = await execute(route, { ...toUnified(body), messages }, clientGone.signal);
      upstreamWaitMs = call.waitedMs;
      const { target } = call;
      Object.assign(record, {
        providerName: target.provider,
        upstreamModel: target.upstreamModel,
        attempts: call.attempts,
        ttftMs: elapsed(),
      });

      const headers = {
        ...rateLimit.headers,
        'x-relay-request-id': request.id,
        'x-relay-provider': target.provider,
        'x-relay-upstream-model': target.upstreamModel,
        'x-relay-cache': 'none',
        'x-relay-attempts': String(call.attempts),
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
          costMicro: costMicro(target, promptTokens, completionTokens),
        });
        return toUsage(promptTokens, completionTokens);
      };

      try {
        for await (const event of call.events) {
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
      record.upstreamMs = upstreamWaitMs();
      record.overheadMs = record.latencyMs - record.upstreamMs;
      void budget?.settle(record.costMicro ?? 0);
      void rateLimit?.settle((record.promptTokens ?? 0) + (record.completionTokens ?? 0));
      onFinished(record);
    }
  });
}

function recordError(record: RequestRecord, error: RelayError): void {
  record.errorCode = error.code;
  record.httpStatus = error.status;
}
