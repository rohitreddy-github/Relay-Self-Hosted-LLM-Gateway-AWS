import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './api.js';
import { ask, EXAMPLES, paraphrase, readEvents, type Answer } from './playground.js';

const encoder = new TextEncoder();
const streamOf = (...parts: string[]) =>
  new ReadableStream<Uint8Array<ArrayBuffer>>({
    start(controller) {
      for (const part of parts) controller.enqueue(encoder.encode(part));
      controller.close();
    },
  });
const chunk = (content: string) =>
  `data: ${JSON.stringify({
    id: 'x',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'relay/fast',
    choices: [{ index: 0, delta: { content }, finish_reason: null }],
  })}\n\n`;

async function run(response: Response): Promise<Answer[]> {
  vi.stubGlobal('fetch', () => Promise.resolve(response));
  const answers: Answer[] = [];
  const { signal } = new AbortController();
  for await (const answer of ask({ key: 'k', model: 'relay/fast', messages: [], signal })) {
    answers.push(answer);
  }
  return answers;
}

afterEach(() => vi.unstubAllGlobals());

describe('playground', () => {
  it('words the examples differently', () => {
    for (const [question, other] of EXAMPLES) expect(paraphrase(` ${question} `)).toBe(other);
    expect(paraphrase('Why?')).toBe('Please tell me: Why?');
  });

  it('puts events together that arrive in pieces', async () => {
    const events: string[] = [];
    for await (const event of readEvents(
      streamOf('data: on', 'e\n\n: ping\n\nda', 'ta: two\n\n'),
    )) {
      events.push(event);
    }
    expect(events).toEqual(['one', 'two']);
  });

  it('shows the answer while it grows, with the headers of the gateway', async () => {
    const answers = await run(
      new Response(streamOf(chunk('Hel'), chunk('lo'), 'data: [DONE]\n\n'), {
        headers: { 'x-relay-provider': 'mock-a', 'x-relay-request-id': 'r1' },
      }),
    );
    expect(answers.map((answer) => answer.text).slice(1)).toEqual(['Hel', 'Hello', 'Hello']);
    expect(answers.at(-1)).toMatchObject({
      done: true,
      requestId: 'r1',
      headers: [{ label: 'Answered by', value: 'mock-a' }],
    });
  });

  it('reports errors before and during the answer', async () => {
    const error = {
      error: { message: 'No more', type: 'rate_limit_error', code: 'rate_limited', param: null },
    };
    const refused = run(Response.json(error, { status: 429 }));
    await expect(refused).rejects.toMatchObject({ status: 429, message: 'No more' });
    const broken = run(new Response(streamOf(chunk('Hel'), `data: ${JSON.stringify(error)}\n\n`)));
    await expect(broken).rejects.toThrow(ApiError);
  });
});
