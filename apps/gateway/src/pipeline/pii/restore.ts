import { z } from 'zod';
import { piiUnresolved } from '../../lib/metrics.js';
import type { PiiMap } from './mask.js';

const OPEN = '⟦';
const CLOSE = '⟧';
const COMPLETE = /⟦[^⟦⟧]*⟧/g;
/** Longer than any placeholder, so whatever is still open by then is ordinary text. */
const MAX_HELD_CHARS = 32;

/**
 * Puts the original values back. Placeholders of other requests, which can appear in cached
 * answers, stay as they are.
 */
export function restoreText(
  text: string,
  map: PiiMap,
  encode: (value: string) => string = (value) => value,
): string {
  if (!text.includes(OPEN)) return text;
  return text.replace(COMPLETE, (placeholder) => {
    const value = map.get(placeholder);
    if (value !== undefined) return encode(value);
    piiUnresolved.inc();
    return placeholder;
  });
}

/** Escapes a value for a place inside a JSON string, such as the arguments of a tool call. */
export const encodeForJson = (value: string) => JSON.stringify(value).slice(1, -1);

/** Restores text that arrives in pieces, even when a placeholder is split between them. */
export class StreamRestorer {
  #held = '';

  constructor(
    private readonly map: PiiMap,
    private readonly encode?: (value: string) => string,
  ) {}

  /** Returns the text that is safe to send now. */
  push(text: string): string {
    const buffer = this.#held + text;
    const open = buffer.lastIndexOf(OPEN);
    const unfinished =
      open !== -1 && !buffer.includes(CLOSE, open) && buffer.length - open <= MAX_HELD_CHARS;
    const ready = unfinished ? buffer.slice(0, open) : buffer;
    this.#held = unfinished ? buffer.slice(open) : '';
    return restoreText(ready, this.map, this.encode);
  }

  /** Returns what was still held back when the stream ended. */
  flush(): string {
    const rest = this.#held;
    this.#held = '';
    return rest;
  }
}

const toolCallDeltas = z.array(
  z.looseObject({
    index: z.number(),
    function: z.looseObject({ arguments: z.string().optional() }).optional(),
  }),
);
type ToolCallDeltas = z.infer<typeof toolCallDeltas>;

/** Restores a streamed answer: its text and the arguments of its tool calls. */
export class AnswerRestorer {
  readonly #text: StreamRestorer;
  readonly #toolCalls = new Map<number, StreamRestorer>();

  constructor(private readonly map: PiiMap) {
    this.#text = new StreamRestorer(map);
  }

  text(text: string): string {
    return this.map.size === 0 ? text : this.#text.push(text);
  }

  toolCalls(raw: unknown): unknown {
    const parsed = toolCallDeltas.safeParse(raw);
    if (this.map.size === 0 || !parsed.success) return raw;
    return parsed.data.map((delta) => {
      if (delta.function?.arguments === undefined) return delta;
      const restorer =
        this.#toolCalls.get(delta.index) ?? new StreamRestorer(this.map, encodeForJson);
      this.#toolCalls.set(delta.index, restorer);
      const restored = restorer.push(delta.function.arguments);
      return { ...delta, function: { ...delta.function, arguments: restored } };
    });
  }

  /** Whatever was still held back when the answer ended. */
  flush(): { text: string; toolCalls: ToolCallDeltas } {
    const toolCalls = [...this.#toolCalls].flatMap(([index, restorer]) => {
      const rest = restorer.flush();
      return rest ? [{ index, function: { arguments: rest } }] : [];
    });
    return { text: this.#text.flush(), toolCalls };
  }
}
