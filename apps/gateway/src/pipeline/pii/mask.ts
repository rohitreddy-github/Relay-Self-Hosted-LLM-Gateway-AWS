import type { ChatMessage } from '@relay/shared';
import { RelayError } from '../../lib/errors.js';
import { detectPii, type PiiType } from './detectors.js';

export type PiiMode = 'off' | 'mask' | 'block';

/** From placeholder to original value. Lives only as long as its request. */
export type PiiMap = ReadonlyMap<string, string>;

export interface MaskResult {
  messages: ChatMessage[];
  map: PiiMap;
}

export const PLACEHOLDER_NOTE =
  'Some values were replaced with placeholders like ⟦EMAIL_1⟧. Keep placeholders exactly as written if you need to refer to them.';

const PLACEHOLDER = /⟦[^⟦⟧]*⟧/g;

/** Replaces personal data in all messages. The same value always gets the same placeholder. */
export function maskMessages(
  messages: ChatMessage[],
  mode: PiiMode,
  options: { addNote?: boolean } = {},
): MaskResult {
  if (mode === 'off') return { messages, map: new Map() };

  const placeholders = new Map<string, string>();
  const counters = new Map<PiiType, number>();
  // A client may send text that already looks like a placeholder. Its name must not be reused,
  // or the answer would show a value in the wrong place.
  const taken = new Set(messages.flatMap(textsOf).flatMap((text) => text.match(PLACEHOLDER) ?? []));

  const placeholderFor = (type: PiiType, value: string): string => {
    const existing = placeholders.get(value);
    if (existing) return existing;
    let placeholder: string;
    do {
      const number = (counters.get(type) ?? 0) + 1;
      counters.set(type, number);
      placeholder = `⟦${type}_${number}⟧`;
    } while (taken.has(placeholder));
    placeholders.set(value, placeholder);
    return placeholder;
  };

  const maskText = (text: string): string => {
    let result = '';
    let position = 0;
    for (const { start, end, type, value } of detectPii(text)) {
      result += text.slice(position, start) + placeholderFor(type, value);
      position = end;
    }
    return result + text.slice(position);
  };

  const masked = messages.map((message) => mapTexts(message, maskText));
  if (placeholders.size === 0) return { messages, map: new Map() };
  if (mode === 'block') {
    throw new RelayError('pii_detected', {
      message: `The request contains personal data, which this API key does not allow: ${[...counters.keys()].join(', ')}.`,
    });
  }
  return {
    messages: options.addNote === false ? masked : withNote(masked),
    map: new Map(Array.from(placeholders, ([value, placeholder]) => [placeholder, value])),
  };
}

function textsOf(message: ChatMessage): string[] {
  const texts: string[] = [];
  mapTexts(message, (text) => {
    texts.push(text);
    return text;
  });
  return texts;
}

function mapTexts(message: ChatMessage, change: (text: string) => string): ChatMessage {
  const { content } = message;
  const changed = {
    ...message,
    ...(typeof content === 'string' && { content: change(content) }),
    ...(Array.isArray(content) && {
      content: content.map((part) => ({ ...part, text: change(part.text) })),
    }),
  };
  if (changed.role === 'assistant' && changed.tool_calls) {
    changed.tool_calls = changed.tool_calls.map((call) => ({
      ...call,
      function: { ...call.function, arguments: change(call.function.arguments) },
    }));
  }
  return changed;
}

function withNote(messages: ChatMessage[]): ChatMessage[] {
  const index = messages.findIndex((message) => message.role === 'system');
  const system = messages[index];
  if (system?.role !== 'system')
    return [{ role: 'system', content: PLACEHOLDER_NOTE }, ...messages];
  const content =
    typeof system.content === 'string'
      ? `${system.content}\n\n${PLACEHOLDER_NOTE}`
      : [...system.content, { type: 'text' as const, text: `\n\n${PLACEHOLDER_NOTE}` }];
  return messages.with(index, { ...system, content });
}
