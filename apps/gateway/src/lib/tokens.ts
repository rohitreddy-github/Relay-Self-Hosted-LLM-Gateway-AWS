import type { ChatMessage } from '@relay/shared';
import { messageText } from '@relay/shared';
import { getEncoding } from 'js-tiktoken';

const encoding = getEncoding('cl100k_base');
/** Encoding very long texts exactly takes too long for the request path. */
const MAX_EXACT_CHARS = 20_000;
const TOKENS_PER_MESSAGE = 4;

/** Approximate for models that use another tokenizer. */
export function countTokens(text: string): number {
  if (text.length <= MAX_EXACT_CHARS) return encoding.encode(text, 'all').length;
  const sample = encoding.encode(text.slice(0, MAX_EXACT_CHARS), 'all').length;
  return Math.ceil((sample * text.length) / MAX_EXACT_CHARS);
}

export function countPromptTokens(messages: ChatMessage[]): number {
  return messages.reduce(
    (sum, message) => sum + countTokens(messageText(message)) + TOKENS_PER_MESSAGE,
    0,
  );
}
