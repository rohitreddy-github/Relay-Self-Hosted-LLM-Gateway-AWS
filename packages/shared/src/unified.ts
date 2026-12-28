import type { ChatMessage, ChatRequest, FinishReason } from './openai.js';

/** Provider-neutral request. Adapters translate it to each provider's own format. */
export interface UnifiedChatRequest {
  /** The provider's model name, not the alias the client asked for. */
  model: string;
  messages: ChatMessage[];
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  stop?: string[];
  seed?: number;
  presencePenalty?: number;
  frequencyPenalty?: number;
  responseFormat?: NonNullable<ChatRequest['response_format']>;
  tools?: NonNullable<ChatRequest['tools']>;
  toolChoice?: NonNullable<ChatRequest['tool_choice']>;
}

export type UnifiedStreamEvent =
  | { type: 'delta'; text: string }
  | { type: 'usage'; promptTokens: number; completionTokens: number }
  | { type: 'finish'; reason: FinishReason }
  | { type: 'tool_call_delta'; raw: unknown };

/** Joins the text of a message, whichever of the two content forms the client used. */
export function messageText(message: ChatMessage): string {
  const { content } = message;
  if (content == null) return '';
  return typeof content === 'string' ? content : content.map((part) => part.text).join('');
}
