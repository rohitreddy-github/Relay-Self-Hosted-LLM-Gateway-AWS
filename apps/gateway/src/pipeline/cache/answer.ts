import type { UnifiedStreamEvent } from '@relay/shared';
import { z } from 'zod';
import type { CacheRequest } from './request.js';

export const cachedAnswerSchema = z.object({
  /** Still masked. */
  text: z.string().min(1),
  finish: z.enum(['stop', 'length']),
  maxTokens: z.number().nullable(),
  promptTokens: z.number(),
  completionTokens: z.number(),
  /** What the original call cost, and so what a hit saves. */
  costMicro: z.number(),
  upstreamModel: z.string(),
});
export type CachedAnswer = z.infer<typeof cachedAnswerSchema>;

/** Requests with similar limits share a key, so the answer itself must also fit the limit. */
export function fitsLimit(answer: CachedAnswer, { maxTokens }: CacheRequest): boolean {
  if (answer.finish === 'length') return answer.maxTokens === maxTokens;
  return maxTokens === null || answer.completionTokens <= maxTokens;
}

const WORDS_PER_CHUNK = /(?:\s*\S+){1,4}\s*/g;

/** Plays a stored answer back as if a provider were sending it. */
export async function* replay(answer: CachedAnswer): AsyncGenerator<UnifiedStreamEvent> {
  for (const text of answer.text.match(WORDS_PER_CHUNK) ?? [answer.text]) {
    yield await Promise.resolve({ type: 'delta' as const, text });
  }
  yield { type: 'finish', reason: answer.finish };
  yield {
    type: 'usage',
    promptTokens: answer.promptTokens,
    completionTokens: answer.completionTokens,
  };
}
