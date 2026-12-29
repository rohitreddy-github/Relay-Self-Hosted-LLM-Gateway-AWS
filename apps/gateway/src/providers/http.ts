import { request, type Dispatcher } from 'undici';
import { z } from 'zod';
import { ProviderError } from './types.js';

export interface HttpOptions {
  baseUrl: string;
  dispatcher?: Dispatcher;
}

const MAX_ERROR_BODY_BYTES = 64 * 1024;

const errorSchema = z.object({ error: z.union([z.string(), z.object({ message: z.string() })]) });

/** Sends JSON and returns the body stream. Every failure becomes a ProviderError. */
export async function postJson(
  options: HttpOptions & { path: string; headers: Record<string, string>; signal: AbortSignal },
  body: unknown,
): Promise<AsyncIterable<Uint8Array>> {
  const { baseUrl, path, headers, signal, dispatcher } = options;
  try {
    const response = await request(baseUrl.replace(/\/+$/, '') + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal,
      ...(dispatcher && { dispatcher }),
    });
    if (response.statusCode >= 200 && response.statusCode < 300) {
      return wrapErrors(response.body, signal);
    }
    const text = await readLimited(response.body);
    throw new ProviderError('http', errorMessage(text) ?? `HTTP ${response.statusCode}`, {
      status: response.statusCode,
    });
  } catch (error) {
    throw toProviderError(error, signal);
  }
}

export async function readJson(body: AsyncIterable<Uint8Array>): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of body) chunks.push(chunk);
  return parseJson(Buffer.concat(chunks).toString('utf8'));
}

export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new ProviderError('protocol', 'The provider sent invalid JSON', { cause });
  }
}

/** Validates a provider message. Unknown fields are fine, wrong types are not. */
export function parseWith<T>(schema: z.ZodType<T>, data: string): T {
  const result = schema.safeParse(parseJson(data));
  if (result.success) return result.data;
  throw new ProviderError('protocol', 'The provider sent an unexpected message', {
    cause: result.error,
  });
}

async function* wrapErrors(body: AsyncIterable<Uint8Array>, signal: AbortSignal) {
  try {
    yield* body;
  } catch (error) {
    throw toProviderError(error, signal);
  }
}

function toProviderError(error: unknown, signal: AbortSignal): unknown {
  // The caller cancelled on purpose and knows why, so its reason must stay recognisable.
  if (signal.aborted) return signal.reason;
  if (error instanceof ProviderError) return error;
  const code = error instanceof Error && 'code' in error ? String(error.code) : '';
  const kind = code.includes('TIMEOUT') ? 'timeout' : 'network';
  return new ProviderError(kind, `Connection failed${code && ` (${code})`}`, { cause: error });
}

async function readLimited(body: AsyncIterable<Uint8Array>): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of body) {
    chunks.push(chunk);
    size += chunk.length;
    if (size >= MAX_ERROR_BODY_BYTES) break;
  }
  return Buffer.concat(chunks).toString('utf8');
}

function errorMessage(text: string): string | undefined {
  try {
    const { error } = errorSchema.parse(JSON.parse(text));
    return typeof error === 'string' ? error : error.message;
  } catch {
    return undefined;
  }
}
