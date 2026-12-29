import type { UnifiedChatRequest } from '@relay/shared';
import { ProviderError } from './types.js';

/**
 * Tool calls are forwarded in the OpenAI format only. The error is retryable, so a route with
 * an OpenAI-compatible target can still answer.
 */
export function assertTextOnly(request: UnifiedChatRequest): void {
  const usesTools =
    request.tools?.length ||
    request.messages.some(
      (message) =>
        message.role === 'tool' || (message.role === 'assistant' && message.tool_calls?.length),
    );
  if (usesTools) {
    throw new ProviderError('unsupported', 'Relay does not support tool calls for this provider');
  }
}
