import type { ChatMessage } from '@relay/shared';
import { describe, expect, it } from 'vitest';
import { maskMessages, PLACEHOLDER_NOTE } from './mask.js';
import { AnswerRestorer, encodeForJson, restoreText, StreamRestorer } from './restore.js';

const user = (content: string): ChatMessage => ({ role: 'user', content });
const mask = (...messages: ChatMessage[]) => maskMessages(messages, 'mask', { addNote: false });

describe('maskMessages', () => {
  it('numbers values per type and reuses the placeholder of a repeated value', () => {
    const { messages, map } = mask(
      user('a@example.com and b@example.com, or 9876543210'),
      user('again a@example.com'),
    );
    expect(messages).toEqual([
      user('⟦EMAIL_1⟧ and ⟦EMAIL_2⟧, or ⟦PHONE_1⟧'),
      user('again ⟦EMAIL_1⟧'),
    ]);
    expect(Object.fromEntries(map)).toEqual({
      '⟦EMAIL_1⟧': 'a@example.com',
      '⟦EMAIL_2⟧': 'b@example.com',
      '⟦PHONE_1⟧': '9876543210',
    });
  });

  it('covers every role, text parts and tool call arguments, and nothing else', () => {
    const email = 'a@example.com';
    const call = { id: email, type: 'function' as const, function: { name: 'f', arguments: '' } };
    const { messages } = mask(
      { role: 'system', content: email },
      { role: 'user', content: [{ type: 'text', text: `x ${email}` }] },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ ...call, function: { name: 'f', arguments: `{"to":"${email}"}` } }],
      },
      { role: 'tool', content: email, tool_call_id: email },
    );
    expect(messages).toEqual([
      { role: 'system', content: '⟦EMAIL_1⟧' },
      { role: 'user', content: [{ type: 'text', text: 'x ⟦EMAIL_1⟧' }] },
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ ...call, function: { name: 'f', arguments: '{"to":"⟦EMAIL_1⟧"}' } }],
      },
      { role: 'tool', content: '⟦EMAIL_1⟧', tool_call_id: email },
    ]);
  });

  it('does not reuse a placeholder that the client typed', () => {
    const { messages } = mask(user('What is ⟦EMAIL_1⟧? Ask a@example.com'));
    expect(messages[0]?.content).toBe('What is ⟦EMAIL_1⟧? Ask ⟦EMAIL_2⟧');
  });

  it('adds the note only when something was masked', () => {
    const note = (...messages: ChatMessage[]) => maskMessages(messages, 'mask').messages;
    expect(note(user('hello'))).toEqual([user('hello')]);
    expect(note(user('a@example.com'))).toEqual([
      { role: 'system', content: PLACEHOLDER_NOTE },
      user('⟦EMAIL_1⟧'),
    ]);
    expect(note({ role: 'system', content: 'Be brief.' }, user('a@example.com'))[0]).toEqual({
      role: 'system',
      content: `Be brief.\n\n${PLACEHOLDER_NOTE}`,
    });
  });

  it('leaves everything alone when it is off', () => {
    const messages = [user('a@example.com')];
    expect(maskMessages(messages, 'off')).toEqual({ messages, map: new Map() });
  });

  it('names the types but not the values when it blocks', () => {
    const block = (text: string) => () => maskMessages([user(text)], 'block');
    expect(block('hello')).not.toThrow();
    expect(block('a@example.com 9876543210')).toThrow(/EMAIL, PHONE/);
    expect(block('a@example.com')).not.toThrow(/a@example/);
  });
});

describe('restoring', () => {
  const map = new Map([
    ['⟦EMAIL_1⟧', 'a@example.com'],
    ['⟦PHONE_1⟧', '9876543210'],
    ['⟦PAN_1⟧', 'ABCPE1234F'],
  ]);
  const text =
    'Hi ⟦EMAIL_1⟧, call ⟦PHONE_1⟧ ⟦⟦PAN_1⟧. Unknown ⟦EMAIL_9⟧, math ⟦x⟧, open ⟦ and a long tail of plain text.';
  const restored =
    'Hi a@example.com, call 9876543210 ⟦ABCPE1234F. Unknown ⟦EMAIL_9⟧, math ⟦x⟧, open ⟦ and a long tail of plain text.';
  const stream = (chunks: string[]) => {
    const restorer = new StreamRestorer(map);
    return chunks.map((chunk) => restorer.push(chunk)).join('') + restorer.flush();
  };

  it('replaces known placeholders and keeps unknown ones', () => {
    expect(restoreText(text, map)).toBe(restored);
  });

  it('gives the same result for every way to split the text into three', () => {
    for (let a = 0; a <= text.length; a++) {
      for (let b = a; b <= text.length; b++) {
        const result = stream([text.slice(0, a), text.slice(a, b), text.slice(b)]);
        if (result !== restored) expect(result, `split at ${a} and ${b}`).toBe(restored);
      }
    }
    expect(stream([...text])).toBe(restored);
  });

  it('holds back only an open placeholder', () => {
    const restorer = new StreamRestorer(map);
    expect(restorer.push('Mail ⟦EMA')).toBe('Mail ');
    expect(restorer.push('IL_1⟧ now')).toBe('a@example.com now');
    expect(restorer.push('⟦' + 'x'.repeat(40))).toHaveLength(41);
    expect(restorer.push('end ⟦PAN')).toBe('end ');
    expect(restorer.flush()).toBe('⟦PAN');
    expect(restorer.flush()).toBe('');
  });

  it('keeps JSON valid inside tool call arguments', () => {
    const secret = 'line "1"\nline 2';
    const values = new Map([['⟦SECRET_1⟧', secret]]);
    const json = restoreText('{"key":"⟦SECRET_1⟧"}', values, encodeForJson);
    expect(JSON.parse(json)).toEqual({ key: secret });
  });

  it('restores tool call arguments that are split between chunks, per call', () => {
    const restorer = new AnswerRestorer(map);
    const delta = (index: number, args: string) => ({ index, function: { arguments: args } });
    const chunks = [
      [{ index: 0, id: 'c1', type: 'function', function: { name: 'send', arguments: '' } }],
      [delta(0, '{"to":"⟦EMA'), delta(1, '{"no":"⟦PHO')],
      [delta(0, 'IL_1⟧"}'), delta(1, 'NE_1⟧"}⟦')],
    ].map((raw) => restorer.toolCalls(raw));
    expect(chunks).toEqual([
      [{ index: 0, id: 'c1', type: 'function', function: { name: 'send', arguments: '' } }],
      [delta(0, '{"to":"'), delta(1, '{"no":"')],
      [delta(0, 'a@example.com"}'), delta(1, '9876543210"}')],
    ]);
    expect(restorer.flush()).toEqual({ text: '', toolCalls: [delta(1, '⟦')] });
  });
});
