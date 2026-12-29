import { readFileSync } from 'node:fs';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { UnifiedChatRequest, UnifiedStreamEvent } from '@relay/shared';
import { afterEach, describe, expect, it } from 'vitest';
import { anthropic } from './anthropic.js';
import { gemini } from './gemini.js';
import { openAiCompatible } from './openai-compatible.js';
import { ProviderError, type ProviderAdapter } from './types.js';

const fixture = (name: string) =>
  readFileSync(new URL(`./__fixtures__/${name}.sse`, import.meta.url), 'utf8');

interface Received {
  url?: string;
  headers: IncomingHttpHeaders;
  body: unknown;
}

let stop: (() => void) | undefined;
afterEach(() => stop?.());

/** A provider that gives one prepared answer and remembers what it was asked. */
async function provider(respond: (res: ServerResponse) => void) {
  const received: Received[] = [];
  const server = createServer((req, res) => {
    let text = '';
    req.on('data', (chunk: Buffer) => (text += chunk.toString()));
    req.on('end', () => {
      received.push({ url: req.url, headers: req.headers, body: JSON.parse(text) });
      respond(res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  stop = () => {
    server.closeAllConnections();
    server.close();
  };
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, received };
}

const sse = (text: string) => (res: ServerResponse) =>
  res.writeHead(200, { 'content-type': 'text/event-stream' }).end(text);
const failure = (status: number, body: string) => (res: ServerResponse) =>
  res.writeHead(status, { 'content-type': 'application/json' }).end(body);

const request: UnifiedChatRequest = {
  model: 'm-1',
  messages: [
    { role: 'system', content: 'Be brief.' },
    { role: 'user', content: 'Hi' },
    { role: 'assistant', content: 'Hello' },
    { role: 'user', content: [{ type: 'text', text: 'Again' }] },
  ],
  maxTokens: 50,
  temperature: 1.5,
  topP: 0.9,
  stop: ['END'],
};

async function collect(adapter: ProviderAdapter, req = request, signal?: AbortSignal) {
  const events: UnifiedStreamEvent[] = [];
  const options = { signal: signal ?? new AbortController().signal };
  for await (const event of adapter.chatStream(req, options)) events.push(event);
  return events;
}
const failed = (promise: Promise<unknown>): Promise<unknown> =>
  promise.then(
    () => expect.fail('expected an error'),
    (error: unknown) => error,
  );

const adapters = {
  openai: (baseUrl: string) => openAiCompatible({ baseUrl, apiKey: 'test-key' }),
  gemini: (baseUrl: string) => gemini({ baseUrl, apiKey: 'test-key' }),
  anthropic: (baseUrl: string) => anthropic({ baseUrl, apiKey: 'test-key' }),
};
const names = Object.keys(adapters) as (keyof typeof adapters)[];

describe('request mapping', () => {
  it('sends the OpenAI format', async () => {
    const { baseUrl, received } = await provider(sse(fixture('openai')));
    await collect(adapters.openai(`${baseUrl}/v1/`));
    expect(received[0]).toMatchObject({
      url: '/v1/chat/completions',
      headers: { authorization: 'Bearer test-key' },
    });
    expect(received[0]?.body).toEqual({
      model: 'm-1',
      messages: request.messages,
      stream: true,
      stream_options: { include_usage: true },
      max_tokens: 50,
      temperature: 1.5,
      top_p: 0.9,
      stop: ['END'],
    });
  });

  it('sends the Gemini format', async () => {
    const { baseUrl, received } = await provider(sse(fixture('gemini')));
    await collect(adapters.gemini(`${baseUrl}/v1beta`));
    expect(received[0]).toMatchObject({
      url: '/v1beta/models/m-1:streamGenerateContent?alt=sse',
      headers: { 'x-goog-api-key': 'test-key' },
    });
    expect(received[0]?.body).toEqual({
      systemInstruction: { parts: [{ text: 'Be brief.' }] },
      contents: [
        { role: 'user', parts: [{ text: 'Hi' }] },
        { role: 'model', parts: [{ text: 'Hello' }] },
        { role: 'user', parts: [{ text: 'Again' }] },
      ],
      generationConfig: {
        maxOutputTokens: 50,
        temperature: 1.5,
        topP: 0.9,
        stopSequences: ['END'],
      },
    });
  });

  it('sends the Anthropic format', async () => {
    const { baseUrl, received } = await provider(sse(fixture('anthropic')));
    await collect(adapters.anthropic(baseUrl));
    expect(received[0]).toMatchObject({
      url: '/v1/messages',
      headers: { 'x-api-key': 'test-key', 'anthropic-version': '2023-06-01' },
    });
    expect(received[0]?.body).toEqual({
      model: 'm-1',
      system: 'Be brief.',
      messages: [
        { role: 'user', content: 'Hi' },
        { role: 'assistant', content: 'Hello' },
        { role: 'user', content: 'Again' },
      ],
      stream: true,
      max_tokens: 50,
      temperature: 1,
      top_p: 0.9,
      stop_sequences: ['END'],
    });
  });
});

describe('stream mapping', () => {
  it.each([
    ['openai', 2],
    ['anthropic', 2],
    // Two answer tokens and five thinking tokens.
    ['gemini', 7],
  ] as const)('reads the text, finish reason and usage of %s', async (name, completionTokens) => {
    const { baseUrl } = await provider(sse(fixture(name)));
    expect(await collect(adapters[name](baseUrl))).toEqual([
      { type: 'delta', text: 'Hello' },
      { type: 'delta', text: ' there' },
      { type: 'finish', reason: 'stop' },
      { type: 'usage', promptTokens: 9, completionTokens },
    ]);
  });

  it('forwards OpenAI tool calls', async () => {
    const { baseUrl } = await provider(sse(fixture('openai-tools')));
    const events = await collect(adapters.openai(baseUrl));
    expect(events.map((event) => event.type)).toEqual([
      'tool_call_delta',
      'tool_call_delta',
      'finish',
    ]);
    expect(events.at(-1)).toEqual({ type: 'finish', reason: 'tool_calls' });
  });

  it('reports a prompt blocked by Gemini as filtered', async () => {
    const { baseUrl } = await provider(
      sse('data: {"promptFeedback":{"blockReason":"SAFETY"}}\n\n'),
    );
    expect(await collect(adapters.gemini(baseUrl))).toEqual([
      { type: 'finish', reason: 'content_filter' },
    ]);
  });

  it.each(['gemini', 'anthropic'] as const)(
    'lets another provider handle tools for %s',
    async (name) => {
      const withTools = { ...request, tools: [{ type: 'function' }] };
      const error = await failed(collect(adapters[name]('http://unused.invalid'), withTools));
      expect(error).toMatchObject({ kind: 'unsupported', retryable: true });
    },
  );
});

describe('failures', () => {
  it.each([
    [400, false, false],
    [401, false, true],
    [403, false, true],
    [404, false, false],
    [422, false, false],
    [429, true, false],
    [500, true, false],
    [503, true, false],
  ])('classifies HTTP %i', async (status, retryable, isAuthFailure) => {
    const { baseUrl } = await provider(failure(status, '{"error":{"message":"Nope"}}'));
    for (const name of names) {
      const error = await failed(collect(adapters[name](baseUrl)));
      expect(error).toBeInstanceOf(ProviderError);
      expect(error).toMatchObject({
        kind: 'http',
        status,
        retryable,
        isAuthFailure,
        message: 'Nope',
      });
    }
  });

  it('hides keys that the provider repeats, and survives errors that are not JSON', async () => {
    const leaky = await provider(
      failure(401, '{"error":{"message":"Incorrect API key provided: sk-proj-abc123***xyz."}}'),
    );
    const error = (await failed(collect(adapters.openai(leaky.baseUrl)))) as ProviderError;
    expect(error.message).toMatch(/^Incorrect API key provided: \[hidden\]/);
    expect(error.message).not.toContain('abc123');
    stop?.();
    const html = await provider(failure(502, '<html>Bad gateway</html>'));
    expect(await failed(collect(adapters.openai(html.baseUrl)))).toMatchObject({
      message: 'HTTP 502',
    });
  });

  it('treats a refused connection as retryable', async () => {
    const error = await failed(collect(adapters.openai('http://127.0.0.1:1')));
    expect(error).toMatchObject({ kind: 'network', retryable: true });
  });

  it.each(names)('notices when %s ends the stream too early', async (name) => {
    const cut = fixture(name).split('\n\n').slice(0, 3).join('\n\n') + '\n\n';
    const { baseUrl } = await provider(
      sse(name === 'gemini' ? cut.split('\n\n')[1] + '\n\n' : cut),
    );
    expect(await failed(collect(adapters[name](baseUrl)))).toMatchObject({
      kind: 'network',
      retryable: true,
    });
  });

  it('notices when the connection breaks mid-stream', async () => {
    const { baseUrl } = await provider((res) => {
      res.writeHead(200).write(fixture('openai').slice(0, 500));
      setTimeout(() => res.destroy(), 20);
    });
    expect(await failed(collect(adapters.openai(baseUrl)))).toMatchObject({ kind: 'network' });
  });

  it('reports errors sent inside the stream', async () => {
    const message = '"error":{"type":"overloaded_error","message":"Overloaded"}';
    const { baseUrl } = await provider(sse(`event: error\ndata: {"type":"error",${message}}\n\n`));
    for (const name of ['openai', 'anthropic'] as const) {
      expect(await failed(collect(adapters[name](baseUrl)))).toMatchObject({
        message: 'Overloaded',
        retryable: true,
      });
    }
  });

  it('rejects messages that are not JSON', async () => {
    const { baseUrl } = await provider(sse('data: oops\n\n'));
    expect(await failed(collect(adapters.openai(baseUrl)))).toMatchObject({ kind: 'protocol' });
  });

  it('passes on the reason when the caller aborts', async () => {
    const reason = new Error('client left');
    const controller = new AbortController();
    const { baseUrl } = await provider((res) => {
      res.writeHead(200).write(fixture('openai').slice(0, 500));
      setTimeout(() => controller.abort(reason), 20);
    });
    expect(await failed(collect(adapters.openai(baseUrl), request, controller.signal))).toBe(
      reason,
    );
  });
});

describe('embeddings', () => {
  it('returns vectors in input order', async () => {
    const data = [
      { index: 1, embedding: [0, 1] },
      { index: 0, embedding: [1, 0] },
    ];
    const { baseUrl } = await provider(failure(200, JSON.stringify({ data })));
    const signal = new AbortController().signal;
    const adapter = openAiCompatible({ baseUrl });
    expect(await adapter.embed?.(['a', 'b'], 'e', { signal })).toEqual([
      [1, 0],
      [0, 1],
    ]);
    expect(await failed(adapter.embed!(['a'], 'e', { signal }))).toMatchObject({
      kind: 'protocol',
    });
  });
});
