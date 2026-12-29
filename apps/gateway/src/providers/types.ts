import type { UnifiedChatRequest, UnifiedStreamEvent } from '@relay/shared';

/**
 * Translates between Relay's own format and one provider's API. Relay always streams from
 * providers, also for clients that did not ask for it, so there is a single call to implement.
 */
export interface ProviderAdapter {
  chatStream(
    request: UnifiedChatRequest,
    options: { signal: AbortSignal },
  ): AsyncIterable<UnifiedStreamEvent>;
  embed?: (
    input: string[],
    model: string,
    options: { signal: AbortSignal; dimensions?: number },
  ) => Promise<number[][]>;
}

export type ProviderErrorKind =
  /** The connection failed or broke. */
  | 'network'
  | 'timeout'
  /** The provider answered with an error. */
  | 'http'
  /** The provider sent something that is not a valid answer. */
  | 'protocol'
  /** The provider lacks a feature the request needs. */
  | 'unsupported';

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly status: number | undefined;

  constructor(
    kind: ProviderErrorKind,
    message: string,
    options: { status?: number; cause?: unknown } = {},
  ) {
    super(sanitize(message), { cause: options.cause });
    this.name = 'ProviderError';
    this.kind = kind;
    this.status = options.status;
  }

  /** Whether another provider may succeed with the same request. */
  get retryable(): boolean {
    if (this.kind !== 'http') return true;
    const status = this.status ?? 500;
    return status === 408 || status === 429 || status >= 500;
  }

  /** The key is wrong or lacks access, so further calls to this provider are pointless. */
  get isAuthFailure(): boolean {
    return this.status === 401 || this.status === 403;
  }
}

const MAX_MESSAGE_CHARS = 300;

/** Providers sometimes repeat the key in their error text, and that text can reach clients. */
function sanitize(message: string): string {
  return message
    .replace(
      /\b(?:sk|gsk|pk|rk|xai|key)[-_][\w*.-]{6,}|\bAIza[\w-]{10,}|Bearer\s+\S+/gi,
      '[hidden]',
    )
    .slice(0, MAX_MESSAGE_CHARS);
}
