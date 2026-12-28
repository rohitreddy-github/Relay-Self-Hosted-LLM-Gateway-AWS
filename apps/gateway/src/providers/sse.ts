export interface SseEvent {
  event?: string;
  data: string;
}

/** Stops a broken or hostile provider from filling memory with one endless event. */
const MAX_EVENT_CHARS = 1024 * 1024;

/**
 * Parses a Server-Sent Events byte stream. Events, lines and even single characters may be
 * split across chunks. Comments (used as keep-alives) and unknown fields are skipped.
 */
export async function* parseSse(
  source: AsyncIterable<Uint8Array>,
  maxEventChars = MAX_EVENT_CHARS,
): AsyncGenerator<SseEvent> {
  // Also drops a leading byte order mark, as the specification asks.
  const decoder = new TextDecoder();
  let buffer = '';
  let event: string | undefined;
  let data: string[] = [];
  let dataChars = 0;

  function* readLines(final: boolean): Generator<SseEvent> {
    let start = 0;
    for (;;) {
      const end = findLineEnd(buffer, start);
      if (end === -1) break;
      // A trailing \r may be the first half of \r\n, so wait for the next chunk.
      if (buffer[end] === '\r' && end === buffer.length - 1 && !final) break;
      const line = buffer.slice(start, end);
      start = end + (buffer.startsWith('\r\n', end) ? 2 : 1);

      if (line === '') {
        if (data.length > 0) yield { ...(event && { event }), data: data.join('\n') };
        event = undefined;
        data = [];
        dataChars = 0;
        continue;
      }
      const colon = line.indexOf(':');
      if (colon === 0) continue;
      const field = colon === -1 ? line : line.slice(0, colon);
      const value = colon === -1 ? '' : line.slice(colon + 1).replace(/^ /, '');
      if (field === 'data') {
        data.push(value);
        dataChars += value.length;
      } else if (field === 'event') {
        event = value;
      }
    }
    buffer = buffer.slice(start);
    if (buffer.length + dataChars > maxEventChars) {
      throw new Error(`SSE event is larger than ${maxEventChars} characters`);
    }
  }

  for await (const chunk of source) {
    buffer += decoder.decode(chunk, { stream: true });
    yield* readLines(false);
  }
  buffer += decoder.decode();
  // Some servers close right after the last event without the blank line that should end it.
  if (buffer !== '' || data.length > 0) buffer += '\n\n';
  yield* readLines(true);
}

function findLineEnd(text: string, from: number): number {
  const lf = text.indexOf('\n', from);
  const cr = text.indexOf('\r', from);
  if (lf === -1 || cr === -1) return Math.max(lf, cr);
  return Math.min(lf, cr);
}
