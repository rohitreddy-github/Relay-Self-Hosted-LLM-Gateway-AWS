import { once } from 'node:events';
import type { ServerResponse } from 'node:http';
import type { ChatChunk, ChatResponse, FinishReason, Usage } from '@relay/shared';
import { z } from 'zod';
import type { RelayError } from '../lib/errors.js';

export interface ResponseMeta {
  requestId: string;
  /** The model name the client asked for. */
  model: string;
  created: number;
}

type ToolCall = NonNullable<ChatResponse['choices'][number]['message']['tool_calls']>[number];

const toolCallDeltaSchema = z.array(
  z.object({
    index: z.number(),
    id: z.string().optional(),
    function: z
      .object({ name: z.string().optional(), arguments: z.string().optional() })
      .optional(),
  }),
);

/** Puts tool calls together from their streamed pieces. */
export class ToolCallCollector {
  #calls = new Map<number, ToolCall>();

  add(raw: unknown): void {
    const parsed = toolCallDeltaSchema.safeParse(raw);
    for (const delta of parsed.data ?? []) {
      const call = this.#calls.get(delta.index) ?? {
        id: '',
        type: 'function' as const,
        function: { name: '', arguments: '' },
      };
      call.id ||= delta.id ?? '';
      call.function.name += delta.function?.name ?? '';
      call.function.arguments += delta.function?.arguments ?? '';
      this.#calls.set(delta.index, call);
    }
  }

  /** The generated text, for estimating tokens. */
  text(): string {
    return this.result()
      .map((call) => call.function.name + call.function.arguments)
      .join('');
  }

  result(): ToolCall[] {
    return [...this.#calls].sort(([a], [b]) => a - b).map(([, call]) => call);
  }
}

export function toUsage(promptTokens: number, completionTokens: number): Usage {
  return {
    prompt_tokens: promptTokens,
    completion_tokens: completionTokens,
    total_tokens: promptTokens + completionTokens,
  };
}

const completionId = (requestId: string) => `chatcmpl-relay-${requestId}`;

export function chatCompletion(
  meta: ResponseMeta,
  answer: { text: string; toolCalls: ToolCall[]; finish: FinishReason; usage: Usage },
): ChatResponse {
  const { text, toolCalls, finish, usage } = answer;
  return {
    id: completionId(meta.requestId),
    object: 'chat.completion',
    created: meta.created,
    model: meta.model,
    choices: [
      {
        index: 0,
        message: {
          role: 'assistant',
          content: text === '' && toolCalls.length > 0 ? null : text,
          ...(toolCalls.length > 0 && { tool_calls: toolCalls }),
        },
        finish_reason: finish,
      },
    ],
    usage,
  };
}

/** Writes an answer as OpenAI-style server-sent events. */
export class ChatStreamWriter {
  #started = false;

  constructor(
    private readonly res: ServerResponse,
    private readonly meta: ResponseMeta,
    headers: Record<string, string>,
  ) {
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache, no-transform',
      // Asks reverse proxies such as nginx not to hold tokens back.
      'x-accel-buffering': 'no',
      ...headers,
    });
  }

  text(content: string): Promise<void> {
    return this.#delta({ content });
  }

  toolCalls(raw: unknown): Promise<void> {
    return this.#delta({ tool_calls: raw as { index: number }[] });
  }

  async finish(reason: FinishReason, usage?: Usage): Promise<void> {
    await this.#chunk({ choices: [{ index: 0, delta: {}, finish_reason: reason }] });
    if (usage) await this.#chunk({ choices: [], usage });
    this.res.end('data: [DONE]\n\n');
  }

  /** The status is already sent, so an error can only be reported inside the stream. */
  fail(error: RelayError): void {
    const body = JSON.stringify(error.toResponse(this.meta.requestId));
    this.res.end(`data: ${body}\n\ndata: [DONE]\n\n`);
  }

  #delta(delta: ChatChunk['choices'][number]['delta']): Promise<void> {
    const role = this.#started ? {} : { role: 'assistant' as const };
    this.#started = true;
    return this.#chunk({
      choices: [{ index: 0, delta: { ...role, ...delta }, finish_reason: null }],
    });
  }

  async #chunk(part: Pick<ChatChunk, 'choices' | 'usage'>): Promise<void> {
    const chunk: ChatChunk = {
      id: completionId(this.meta.requestId),
      object: 'chat.completion.chunk',
      created: this.meta.created,
      model: this.meta.model,
      ...part,
    };
    const flushed = this.res.write(`data: ${JSON.stringify(chunk)}\n\n`);
    // A slow client must slow down the provider instead of filling memory.
    if (!flushed && !this.res.destroyed) {
      await Promise.race([once(this.res, 'drain'), once(this.res, 'close')]);
    }
  }
}
