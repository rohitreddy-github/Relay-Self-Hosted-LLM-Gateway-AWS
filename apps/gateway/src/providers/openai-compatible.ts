import type { FinishReason, UnifiedChatRequest, UnifiedStreamEvent } from '@relay/shared';
import { z } from 'zod';
import { parseWith, postJson, readJson, type HttpOptions } from './http.js';
import { parseSse } from './sse.js';
import { ProviderError, type ProviderAdapter } from './types.js';

const chunkSchema = z.object({
  choices: z
    .array(
      z.object({
        delta: z
          .object({ content: z.string().nullish(), tool_calls: z.array(z.unknown()).nullish() })
          .nullish(),
        finish_reason: z.string().nullish(),
      }),
    )
    .nullish(),
  usage: z.object({ prompt_tokens: z.number(), completion_tokens: z.number() }).nullish(),
  error: z.object({ message: z.string() }).nullish(),
});

const embeddingsSchema = z.object({
  data: z.array(z.object({ index: z.number(), embedding: z.array(z.number()) })),
});

const FINISH_REASONS: Record<string, FinishReason> = {
  stop: 'stop',
  length: 'length',
  content_filter: 'content_filter',
  tool_calls: 'tool_calls',
  function_call: 'tool_calls',
};

/** Works with OpenAI, Groq, OpenRouter, Together, Ollama and the mock provider. */
export function openAiCompatible(options: HttpOptions & { apiKey?: string }): ProviderAdapter {
  const headers: Record<string, string> = options.apiKey
    ? { authorization: `Bearer ${options.apiKey}` }
    : {};
  // OpenAI's newer models reject `max_tokens`. Most compatible servers only know that name.
  const maxTokensField =
    new URL(options.baseUrl).hostname === 'api.openai.com' ? 'max_completion_tokens' : 'max_tokens';

  return {
    async *chatStream(request, { signal }) {
      const body = await postJson(
        { ...options, path: '/chat/completions', headers, signal },
        toBody(request, maxTokensField),
      );
      yield* readEvents(body);
    },

    async embed(input, model, { signal, dimensions }) {
      const body = await postJson(
        { ...options, path: '/embeddings', headers, signal },
        { model, input, dimensions },
      );
      const parsed = embeddingsSchema.safeParse(await readJson(body));
      if (!parsed.success || parsed.data.data.length !== input.length) {
        throw new ProviderError('protocol', 'The provider sent unexpected embeddings');
      }
      return parsed.data.data.sort((a, b) => a.index - b.index).map((item) => item.embedding);
    },
  };
}

function toBody(request: UnifiedChatRequest, maxTokensField: string) {
  // JSON.stringify leaves out the undefined ones.
  return {
    model: request.model,
    messages: request.messages,
    stream: true,
    stream_options: { include_usage: true },
    [maxTokensField]: request.maxTokens,
    temperature: request.temperature,
    top_p: request.topP,
    stop: request.stop,
    seed: request.seed,
    presence_penalty: request.presencePenalty,
    frequency_penalty: request.frequencyPenalty,
    response_format: request.responseFormat,
    tools: request.tools,
    tool_choice: request.toolChoice,
  };
}

async function* readEvents(body: AsyncIterable<Uint8Array>): AsyncGenerator<UnifiedStreamEvent> {
  let finished = false;
  for await (const { data } of parseSse(body)) {
    if (data === '[DONE]') return;
    const chunk = parseWith(chunkSchema, data);
    if (chunk.error) throw new ProviderError('http', chunk.error.message, { status: 502 });

    const choice = chunk.choices?.[0];
    if (choice?.delta?.content) yield { type: 'delta', text: choice.delta.content };
    if (choice?.delta?.tool_calls?.length) {
      yield { type: 'tool_call_delta', raw: choice.delta.tool_calls };
    }
    if (choice?.finish_reason) {
      finished = true;
      yield { type: 'finish', reason: FINISH_REASONS[choice.finish_reason] ?? 'stop' };
    }
    if (chunk.usage) {
      yield {
        type: 'usage',
        promptTokens: chunk.usage.prompt_tokens,
        completionTokens: chunk.usage.completion_tokens,
      };
    }
  }
  if (!finished) throw new ProviderError('network', 'The provider closed the stream early');
}
