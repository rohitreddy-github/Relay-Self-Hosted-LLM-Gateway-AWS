import { describe, expect, it } from 'vitest';
import { ERROR_CODES } from './errors.js';
import { chatChunkSchema, chatRequestSchema, UNSUPPORTED_CONTENT } from './openai.js';
import { messageText } from './unified.js';

const user = (content: unknown) => ({ model: 'relay/fast', messages: [{ role: 'user', content }] });
const issues = (body: unknown) => chatRequestSchema.safeParse(body).error?.issues ?? [];

describe('chatRequestSchema', () => {
  it('accepts string content and arrays of text parts', () => {
    expect(issues(user('hi'))).toEqual([]);
    expect(issues(user([{ type: 'text', text: 'hi' }]))).toEqual([]);
  });

  it.each(['image_url', 'input_audio', 'file'])('reports %s parts as unsupported', (type) => {
    expect(issues(user([{ type: 'text', text: 'see' }, { type }]))).toMatchObject([
      { path: ['messages', 0, 'content', 1], params: { reason: UNSUPPORTED_CONTENT } },
    ]);
  });

  it('does not report a malformed text part as unsupported', () => {
    const [issue] = issues(user([{ type: 'text', text: 5 }]));
    expect(issue).toMatchObject({ path: ['messages', 0, 'content', 0, 'text'] });
    expect(issue).not.toHaveProperty('params');
  });

  it('accepts a tool conversation', () => {
    const call = { id: 'c1', type: 'function', function: { name: 'f', arguments: '{}' } };
    const messages = [
      { role: 'system', content: 'Be brief.' },
      { role: 'user', content: 'Run f' },
      { role: 'assistant', content: null, tool_calls: [call] },
      { role: 'tool', content: '42', tool_call_id: 'c1' },
    ];
    const parsed = chatRequestSchema.parse({ model: 'm', messages });
    expect(parsed.messages).toEqual(messages);
  });

  it('treats null parameters as unset, as some SDKs send them', () => {
    expect(issues({ ...user('hi'), temperature: null, stop: null, max_tokens: null })).toEqual([]);
  });

  it.each([
    ['no messages', { model: 'm', messages: [] }],
    ['an empty model', { ...user('hi'), model: '' }],
    ['an unknown role', { model: 'm', messages: [{ role: 'robot', content: 'hi' }] }],
    ['empty content parts', user([])],
    ['missing content', user(undefined)],
    ['a temperature above 2', { ...user('hi'), temperature: 2.1 }],
    ['zero max_tokens', { ...user('hi'), max_tokens: 0 }],
    ['more than one choice', { ...user('hi'), n: 2 }],
    ['five stop sequences', { ...user('hi'), stop: ['a', 'b', 'c', 'd', 'e'] }],
  ])('rejects %s', (_name, body) => {
    expect(issues(body)).not.toEqual([]);
  });
});

describe('chatChunkSchema', () => {
  it('accepts the final usage chunk, which has no choices', () => {
    const usage = { prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 };
    const chunk = { id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [] };
    expect(chatChunkSchema.parse({ ...chunk, usage })).toEqual({ ...chunk, usage });
  });
});

describe('messageText', () => {
  it('joins text parts and treats missing content as empty', () => {
    const parts = [
      { type: 'text' as const, text: 'a' },
      { type: 'text' as const, text: 'b' },
    ];
    expect(messageText({ role: 'user', content: parts })).toBe('ab');
    expect(messageText({ role: 'user', content: 'ab' })).toBe('ab');
    expect(messageText({ role: 'assistant', content: null })).toBe('');
  });
});

describe('ERROR_CODES', () => {
  it('uses the documented HTTP statuses', () => {
    const statuses = Object.fromEntries(
      Object.entries(ERROR_CODES).map(([code, { status }]) => [code, status]),
    );
    expect(statuses).toEqual({
      missing_api_key: 401,
      invalid_api_key: 401,
      route_not_allowed: 403,
      invalid_request: 400,
      unsupported_content: 400,
      pii_detected: 400,
      budget_exceeded: 402,
      rate_limited: 429,
      upstream_error: 502,
      upstream_unavailable: 503,
      no_healthy_provider: 503,
      upstream_interrupted: 502,
      client_closed: 499,
      internal_error: 500,
      not_signed_in: 401,
      forbidden: 403,
      not_found: 404,
      conflict: 409,
    });
  });
});
