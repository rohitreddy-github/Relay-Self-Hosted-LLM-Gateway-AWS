import { describe, expect, it } from 'vitest';
import { parseSse, type SseEvent } from './sse.js';

async function* source(chunks: Uint8Array[]) {
  for (const chunk of chunks) yield await Promise.resolve(chunk);
}

async function parse(chunks: (string | Uint8Array)[], maxEventChars?: number) {
  const encoder = new TextEncoder();
  const bytes = chunks.map((chunk) => (typeof chunk === 'string' ? encoder.encode(chunk) : chunk));
  const events: SseEvent[] = [];
  for await (const event of parseSse(source(bytes), maxEventChars)) events.push(event);
  return events;
}

describe('parseSse', () => {
  it.each([
    ['\\n', '\n'],
    ['\\r\\n', '\r\n'],
    ['\\r', '\r'],
  ])('splits events that use %s line endings', async (_name, eol) => {
    const text = ['data: one', '', 'event: ping', 'data: two', '', ''].join(eol);
    expect(await parse([text])).toEqual([{ data: 'one' }, { event: 'ping', data: 'two' }]);
  });

  it('gives the same events for every way to cut the stream in two', async () => {
    const text =
      ': keep-alive\r\n\r\nevent: delta\r\ndata: {"text":"₹5 ⟦EMAIL_1⟧ 😀"}\r\n\r\ndata: a\ndata: b\n\ndata: [DONE]\n\n';
    const bytes = new TextEncoder().encode(text);
    const expected = [
      { event: 'delta', data: '{"text":"₹5 ⟦EMAIL_1⟧ 😀"}' },
      { data: 'a\nb' },
      { data: '[DONE]' },
    ];
    for (let cut = 0; cut <= bytes.length; cut++) {
      expect(await parse([bytes.slice(0, cut), bytes.slice(cut)]), `cut at ${cut}`).toEqual(
        expected,
      );
    }
    expect(await parse(Array.from(bytes, (byte) => Uint8Array.of(byte)))).toEqual(expected);
  });

  it('skips comments, unknown fields and events without data', async () => {
    const text = ': hi\n\nid: 1\nretry: 10\n\nevent: empty\n\ndata: x\n\n';
    expect(await parse([text])).toEqual([{ data: 'x' }]);
  });

  it('removes one space after the colon and keeps the rest', async () => {
    expect(await parse(['data:a\n\ndata:  b: c\n\ndata\n\n'])).toEqual([
      { data: 'a' },
      { data: ' b: c' },
      { data: '' },
    ]);
  });

  it('ignores a byte order mark', async () => {
    expect(await parse(['\uFEFFdata: x\n\n'])).toEqual([{ data: 'x' }]);
  });

  it.each(['data: last', 'data: last\n', 'data: last\r', 'data: last\r\n'])(
    'returns the last event when the stream ends as %j',
    async (text) => {
      expect(await parse([text])).toEqual([{ data: 'last' }]);
    },
  );

  it('returns nothing for an empty stream', async () => {
    expect(await parse([])).toEqual([]);
  });

  it('stops at an event that is too large, in one line or many', async () => {
    await expect(parse([`data: ${'x'.repeat(200)}`], 100)).rejects.toThrow(/larger than 100/);
    await expect(parse(['data: xxxxxxxxxx\n'.repeat(20)], 100)).rejects.toThrow(/larger than 100/);
    expect(await parse(['data: xxxxxxxxxx\n\n'.repeat(20)], 100)).toHaveLength(20);
  });

  it('passes on an error from the connection', async () => {
    async function* broken() {
      yield new TextEncoder().encode('data: a\n\n');
      await Promise.reject(new Error('socket hang up'));
    }
    const events: SseEvent[] = [];
    await expect(async () => {
      for await (const event of parseSse(broken())) events.push(event);
    }).rejects.toThrow('socket hang up');
    expect(events).toEqual([{ data: 'a' }]);
  });
});
