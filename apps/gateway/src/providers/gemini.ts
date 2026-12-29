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

const chunkSchema = z.object({
  candidates: z
    .array(
      z.object({
        content: z
          .object({
            parts: z
              .array(z.object({ text: z.string().optional(), thought: z.boolean().optional() }))
              .optional(),
          })
          .optional(),
        finishReason: z.string().optional(),
      }),
    )
    .optional(),
  promptFeedback: z.object({ blockReason: z.string().optional() }).optional(),
  usageMetadata: z
    .object({
      promptTokenCount: z.number().default(0),
      candidatesTokenCount: z.number().default(0),
      thoughtsTokenCount: z.number().default(0),
    })
    .optional(),
  error: z.object({ message: z.string(), code: z.number().optional() }).optional(),
});

/** Anything not listed is a kind of content block, such as SAFETY or RECITATION. */
const FINISH_REASONS: Record<string, FinishReason> = {
  STOP: 'stop',
  MAX_TOKENS: 'length',
  OTHER: 'stop',
};

export function gemini(options: HttpOptions & { apiKey: string }): ProviderAdapter {
  return {
    async *chatStream(request, { signal }) {
      assertTextOnly(request);
      const body = await postJson(
        {
          ...options,
          path: `/models/${encodeURIComponent(request.model)}:streamGenerateContent?alt=sse`,
          headers: { 'x-goog-api-key': options.apiKey },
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
  const format = request.responseFormat?.type;
  return {
    ...(system.length > 0 && {
      systemInstruction: { parts: system.map((message) => ({ text: messageText(message) })) },
    }),
    contents: turns.map((message) => ({
      role: message.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: messageText(message) }],
    })),
    generationConfig: {
      maxOutputTokens: request.maxTokens,
      temperature: request.temperature,
      topP: request.topP,
      stopSequences: request.stop,
      seed: request.seed,
      presencePenalty: request.presencePenalty,
      frequencyPenalty: request.frequencyPenalty,
      responseMimeType: format && format !== 'text' ? 'application/json' : undefined,
    },
  };
}

async function* readEvents(body: AsyncIterable<Uint8Array>): AsyncGenerator<UnifiedStreamEvent> {
  let finish: FinishReason | undefined;
  let usage: z.infer<typeof chunkSchema>['usageMetadata'];
  for await (const { data } of parseSse(body)) {
    const chunk = parseWith(chunkSchema, data);
    if (chunk.error) {
      throw new ProviderError('http', chunk.error.message, { status: chunk.error.code ?? 502 });
    }
    const candidate = chunk.candidates?.[0];
    for (const part of candidate?.content?.parts ?? []) {
      if (part.text && !part.thought) yield { type: 'delta', text: part.text };
    }
    if (candidate?.finishReason) {
      finish = FINISH_REASONS[candidate.finishReason] ?? 'content_filter';
    }
    if (chunk.promptFeedback?.blockReason) finish = 'content_filter';
    // Each chunk repeats the running totals, so only the last one counts.
    usage = chunk.usageMetadata ?? usage;
  }
  if (!finish) throw new ProviderError('network', 'The provider closed the stream early');
  yield { type: 'finish', reason: finish };
  if (usage) {
    yield {
      type: 'usage',
      promptTokens: usage.promptTokenCount,
      // Thinking is billed as output.
      completionTokens: usage.candidatesTokenCount + usage.thoughtsTokenCount,
    };
  }
}
