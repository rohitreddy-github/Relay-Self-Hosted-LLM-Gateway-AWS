import {
  chatChunkSchema,
  errorResponseSchema,
  type ChatMessage,
  type RequestView,
} from '@relay/shared';
import { api, ApiError, toApiError } from './api.js';

const STORAGE_KEY = 'relay-playground-key';

/** Kept only until the browser tab is closed. */
export const rememberKey = (key: string) => sessionStorage.setItem(STORAGE_KEY, key);
export const rememberedKey = () => sessionStorage.getItem(STORAGE_KEY) ?? '';

/** Questions with a second wording, to show the semantic cache. */
export const EXAMPLES = [
  ['What is the capital of France?', "Which city is France's capital?"],
  ['How do I reverse a list in Python?', 'What is the way to reverse a list in Python?'],
  ['Why do earthquakes happen?', 'What causes earthquakes?'],
] as const;

/** Words a question differently. Unknown questions only get another beginning. */
export function paraphrase(question: string): string {
  const trimmed = question.trim();
  const example = EXAMPLES.find(([first]) => first === trimmed);
  return example ? example[1] : `Please tell me: ${trimmed}`;
}

export interface Answer {
  text: string;
  done: boolean;
  headers: { label: string; value: string }[];
  requestId: string | null;
}

const HEADERS = [
  ['x-relay-provider', 'Answered by'],
  ['x-relay-upstream-model', 'Model'],
  ['x-relay-cache', 'Cache'],
  ['x-relay-cache-similarity', 'Similarity'],
  ['x-relay-attempts', 'Attempts'],
] as const;

export interface Ask {
  key: string;
  model: string;
  messages: ChatMessage[];
  signal: AbortSignal;
}

/** Yields the growing answer. */
export async function* ask({ key, model, messages, signal }: Ask): AsyncGenerator<Answer> {
  const response = await fetch('/v1/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ model, messages, stream: true, temperature: 0 }),
    signal,
  });
  if (!response.ok || !response.body) throw await toApiError(response);
  const answer: Answer = {
    text: '',
    done: false,
    requestId: response.headers.get('x-relay-request-id'),
    headers: HEADERS.flatMap(([name, label]) => {
      const value = response.headers.get(name);
      return value === null ? [] : [{ label, value }];
    }),
  };
  yield answer;
  for await (const data of readEvents(response.body)) {
    if (data === '[DONE]') break;
    const json: unknown = JSON.parse(data);
    const failure = errorResponseSchema.safeParse(json);
    if (failure.success) {
      const { code, message } = failure.data.error;
      throw new ApiError(502, code ?? 'unknown', message);
    }
    answer.text += chatChunkSchema.parse(json).choices[0]?.delta.content ?? '';
    yield { ...answer };
  }
  yield { ...answer, done: true };
}

export async function* readEvents(body: NonNullable<Response['body']>): AsyncGenerator<string> {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  try {
    for (let part = await reader.read(); !part.done; part = await reader.read()) {
      buffer += part.value;
      const events = buffer.split('\n\n');
      buffer = events.pop() ?? '';
      for (const event of events) if (event.startsWith('data: ')) yield event.slice(6);
    }
  } finally {
    await reader.cancel();
  }
}

const LOG_DELAY_MS = 500;
const LOG_ATTEMPTS = 10;

/** Timings are written to the request log shortly after the answer. */
export async function loadTimings(id: string): Promise<RequestView> {
  for (let attempt = 1; ; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, LOG_DELAY_MS));
    try {
      return await api<RequestView>(`/requests/${id}`);
    } catch (error) {
      const missing = error instanceof ApiError && error.status === 404;
      if (!missing || attempt === LOG_ATTEMPTS) throw error;
    }
  }
}
