import type { ChatMessage, ChatRequest, UnifiedStreamEvent } from '@relay/shared';
import { describe, expect, it } from 'vitest';
import type { Route } from '../../providers/registry.js';
import type { AuthContext } from '../auth.js';
import { fitsLimit, replay, type CachedAnswer } from './answer.js';
import { canonicalText, hashRequest, toCacheRequest } from './request.js';

const route: Route = {
  alias: 'relay/fast',
  strategy: 'priority',
  cacheable: true,
  globalCache: false,
  semanticThreshold: null,
  direct: false,
  targets: [],
};
const auth = (key: object = {}) =>
  ({
    key: { cacheMode: 'semantic', piiMode: 'mask', ...key },
    team: { id: 'team-1' },
  }) as AuthContext;
const build = (
  body: Partial<ChatRequest> = {},
  overrides: { route?: object; key?: object } = {},
) => {
  const messages: ChatMessage[] = body.messages ?? [{ role: 'user', content: 'Hi there' }];
  return toCacheRequest(
    { model: 'relay/fast', messages, ...body },
    messages,
    { ...route, ...overrides.route },
    auth(overrides.key),
    { maxTemperature: 0.3 },
  );
};
const hash = (body: Partial<ChatRequest>) => {
  const request = build(body)!;
  return hashRequest(request.messages, request.params);
};
const user = (content: string): Partial<ChatRequest> => ({ messages: [{ role: 'user', content }] });

describe('toCacheRequest', () => {
  it.each<[string, Partial<ChatRequest>]>([
    ['defaults', {}],
    ['a low temperature', { temperature: 0.3 }],
    ['plain text as the format', { response_format: { type: 'text' } }],
    ['zero penalties', { presence_penalty: 0, frequency_penalty: 0 }],
  ])('allows %s', (_name, body) => {
    expect(build(body)).toBeDefined();
  });

  it.each<[string, Partial<ChatRequest>]>([
    ['a high temperature', { temperature: 0.4 }],
    ['a seed', { seed: 0 }],
    ['tools', { tools: [{ type: 'function' }] }],
    ['a penalty', { presence_penalty: 1 }],
    ['JSON output', { response_format: { type: 'json_object' } }],
    ['tool results', { messages: [{ role: 'tool', content: '42', tool_call_id: 'c1' }] }],
  ])('refuses %s', (_name, body) => {
    expect(build(body)).toBeUndefined();
  });

  it('respects the settings of the route and the key', () => {
    expect(build({}, { route: { cacheable: false } })).toBeUndefined();
    expect(build({}, { key: { cacheMode: 'off' } })).toBeUndefined();
    expect(build({}, { key: { cacheMode: 'exact' } })).toBeDefined();
  });

  it('shares answers between teams only on global routes with masking', () => {
    const shared = { route: { globalCache: true } };
    expect(build()?.namespace).toBe('team-1');
    expect(build({}, shared)?.namespace).toBe('global');
    expect(build({}, { ...shared, key: { piiMode: 'off' } })?.namespace).toBe('team-1');
  });
});

describe('hashRequest', () => {
  it('ignores white space, Unicode form and the content format', () => {
    expect(canonicalText('  a \t b\n c ')).toBe('a b\n c');
    const expected = hash(user('Café  menu'));
    expect(hash(user(' Cafe\u0301 menu '))).toBe(expected);
    expect(
      hash({ messages: [{ role: 'user', content: [{ type: 'text', text: 'Café menu' }] }] }),
    ).toBe(expected);
  });

  it('groups similar settings', () => {
    expect(hash({ temperature: 0.21, max_tokens: 100 })).toBe(
      hash({ temperature: 0.2, max_tokens: 256 }),
    );
  });

  it('differs for everything that can change the answer', () => {
    const variants: Partial<ChatRequest>[] = [
      {},
      user('hi there'),
      user('Hi\nthere'),
      { messages: [{ role: 'system', content: 'Hi there' }] },
      {
        messages: [
          { role: 'user', content: 'Hi' },
          { role: 'user', content: 'there' },
        ],
      },
      { temperature: 0 },
      { temperature: 0.1 },
      { top_p: 0.5 },
      { stop: 'x' },
      { stop: ['x', 'y'] },
      { max_tokens: 256 },
      { max_tokens: 257 },
      { max_tokens: 5000 },
    ];
    expect(new Set(variants.map(hash)).size).toBe(variants.length);
  });
});

describe('cached answers', () => {
  const answer: CachedAnswer = {
    text: 'one two  three\nfour five ⟦EMAIL_1⟧.',
    finish: 'stop',
    maxTokens: null,
    promptTokens: 3,
    completionTokens: 100,
    costMicro: 5,
    upstreamModel: 'm',
  };
  const limit = (max_tokens?: number) => build(max_tokens ? { max_tokens } : {})!;

  it('must fit the limit of the new request', () => {
    expect(fitsLimit(answer, limit())).toBe(true);
    expect(fitsLimit(answer, limit(100))).toBe(true);
    expect(fitsLimit(answer, limit(99))).toBe(false);
  });

  it('that were cut off fit only the same limit', () => {
    const cut = { ...answer, finish: 'length' as const, maxTokens: 100 };
    expect(fitsLimit(cut, limit(100))).toBe(true);
    expect(fitsLimit(cut, limit(200))).toBe(false);
    expect(fitsLimit(cut, limit())).toBe(false);
  });

  it('are replayed in small pieces without losing a character', async () => {
    const events: UnifiedStreamEvent[] = [];
    for await (const event of replay(answer)) events.push(event);
    const texts = events.flatMap((event) => (event.type === 'delta' ? [event.text] : []));
    expect(texts.length).toBe(2);
    expect(texts.join('')).toBe(answer.text);
    expect(events.slice(-2)).toEqual([
      { type: 'finish', reason: 'stop' },
      { type: 'usage', promptTokens: 3, completionTokens: 100 },
    ]);
  });
});
