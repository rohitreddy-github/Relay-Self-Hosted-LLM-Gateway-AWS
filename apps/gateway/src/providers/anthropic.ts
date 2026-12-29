import {
  messageText,
  type FinishReason,
  type UnifiedChatRequest,
  type UnifiedStreamEvent,
} from '@relay/shared';
import { z } from 'zod';
import { parseWith, postJson, type HttpOptions } from './http.js';
import { assertTextOnly } from './text-only.js';
import { parseSse } from './sse.js';
import { ProviderError, type ProviderAdapter } from './types.js';

const API_VERSION = '2023-06-01';
/** The API requires a limit, unlike the OpenAI one. */
const DEFAULT_MAX_TOKENS = 4096;

const eventSchema = z.object({
  type: z.string(),
  message: z
    .object({
      usage: z.object({
        input_tokens: z.number(),
        cache_creation_input_tokens: z.number().nullish(),
        cache_read_input_tokens: z.number().nullish(),
      }),
    })
    .optional(),
  delta: z
    .object({
      type: z.string().optional(),
      text: z.string().optional(),
      stop_reason: z.string().nullish(),
    })
    .optional(),
  usage: z.object({ output_tokens: z.number() }).optional(),
  error: z.object({ type: z.string(), message: z.string() }).optional(),
});

const FINISH_REASONS: Record<string, FinishReason> = {
  end_turn: 'stop',
  stop_sequence: 'stop',
  max_tokens: 'length',
  tool_use: 'tool_calls',
  refusal: 'content_filter',
};

export function anthropic(options: HttpOptions & { apiKey: string }): ProviderAdapter {
  return {
    async *chatStream(request, { signal }) {
      assertTextOnly(request);
      const body = await postJson(
        {
          ...options,
          path: '/v1/messages',
          headers: { 'x-api-key': options.apiKey, 'anthropic-version': API_VERSION },
          signal,
        },
        toBody(request),
      );
      yield* readEvents(body);
    },
  };
}

function toBody(request: UnifiedChatRequest) {
  const system = request.messages.filter((message) => message.role === 'system');
  const turns = request.messages.filter((message) => message.role !== 'system');
  return {
    model: request.model,
    max_tokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
    system: system.length > 0 ? system.map(messageText).join('\n\n') : undefined,
    messages: turns.map((message) => ({ role: message.role, content: messageText(message) })),
    stream: true,
    // OpenAI allows up to 2, this API up to 1.
    temperature: request.temperature === undefined ? undefined : Math.min(request.temperature, 1),
    top_p: request.topP,
    stop_sequences: request.stop,
  };
}

async function* readEvents(body: AsyncIterable<Uint8Array>): AsyncGenerator<UnifiedStreamEvent> {
  let promptTokens = 0;
  let finished = false;
  for await (const { data } of parseSse(body)) {
    const event = parseWith(eventSchema, data);
    if (event.type === 'error') {
      throw new ProviderError('http', event.error?.message ?? 'Unknown error', {
        status: event.error?.type === 'overloaded_error' ? 529 : 500,
      });
    }
    if (event.type === 'message_start' && event.message) {
      const { usage } = event.message;
      promptTokens =
        usage.input_tokens +
        (usage.cache_creation_input_tokens ?? 0) +
        (usage.cache_read_input_tokens ?? 0);
    }
    if (event.type === 'content_block_delta' && event.delta?.text) {
      yield { type: 'delta', text: event.delta.text };
    }
    if (event.type === 'message_delta') {
      if (event.delta?.stop_reason) {
        finished = true;
        yield { type: 'finish', reason: FINISH_REASONS[event.delta.stop_reason] ?? 'stop' };
      }
      if (event.usage) {
        yield { type: 'usage', promptTokens, completionTokens: event.usage.output_tokens };
      }
    }
  }
  if (!finished) throw new ProviderError('network', 'The provider closed the stream early');
}
