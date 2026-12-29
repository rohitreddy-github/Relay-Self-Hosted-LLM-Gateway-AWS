import { createHash } from 'node:crypto';
import type { ChatMessage, ChatRequest } from '@relay/shared';
import type { Route } from '../../providers/registry.js';
import type { AuthContext } from '../auth.js';

/** What identifies a request in the caches. Built from masked messages only. */
export interface CacheRequest {
  /** A team id, or `global` for routes that share answers between teams. */
  namespace: string;
  routeAlias: string;
  messages: ChatMessage[];
  /** Settings that change the answer, with similar values grouped together. */
  params: { temperature: number | null; topP: number | null; stop: string[]; maxTokens: string };
  /** The exact limit, because a cut-off answer only fits the same limit. */
  maxTokens: number | null;
}

/** Returns nothing when the answer must not come from a cache or go into one. */
export function toCacheRequest(
  body: ChatRequest,
  messages: ChatMessage[],
  route: Route,
  { key, team }: AuthContext,
  options: { maxTemperature: number },
): CacheRequest | undefined {
  const usesTools =
    body.tools?.length ||
    messages.some((m) => m.role === 'tool' || (m.role === 'assistant' && m.tool_calls?.length));
  const cacheable =
    route.cacheable &&
    key.cacheMode !== 'off' &&
    (body.temperature ?? 0) <= options.maxTemperature &&
    !usesTools &&
    body.seed == null &&
    !body.presence_penalty &&
    !body.frequency_penalty &&
    (body.response_format?.type ?? 'text') === 'text';
  if (!cacheable) return undefined;

  const maxTokens = body.max_completion_tokens ?? body.max_tokens ?? null;
  return {
    // Without masking the text may contain personal data, which must not leave the team.
    namespace: route.globalCache && key.piiMode !== 'off' ? 'global' : team.id,
    routeAlias: route.alias,
    messages,
    params: {
      temperature: body.temperature == null ? null : Math.round(body.temperature * 10) / 10,
      topP: body.top_p ?? null,
      stop: [body.stop ?? []].flat(),
      maxTokens: maxTokensBucket(maxTokens),
    },
    maxTokens,
  };
}

function maxTokensBucket(maxTokens: number | null): string {
  if (maxTokens === null) return 'unset';
  const limit = [256, 1024, 4096].find((bucket) => maxTokens <= bucket);
  return limit ? `<=${limit}` : 'more';
}

/** Makes texts equal that differ only in Unicode form or in the amount of white space. */
export function canonicalText(text: string): string {
  return text
    .normalize('NFC')
    .replace(/[^\S\n]+/g, ' ')
    .trim();
}

/** A hash of the messages and settings that does not depend on how the client wrote them. */
export function hashRequest(messages: ChatMessage[], params: CacheRequest['params']): string {
  const canonical = messages.map(({ role, content }) => [
    role,
    canonicalText(
      typeof content === 'string' ? content : (content ?? []).map((part) => part.text).join(''),
    ),
  ]);
  const { temperature, topP, stop, maxTokens } = params;
  return createHash('sha256')
    .update(JSON.stringify([canonical, temperature, topP, stop, maxTokens]))
    .digest('hex');
}
