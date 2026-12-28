import { ERROR_CODES, type ErrorCode, type ErrorResponse } from '@relay/shared';

interface RelayErrorOptions {
  message?: string;
  status?: number;
  headers?: Record<string, string>;
  cause?: unknown;
}

/** An error that is safe to show to the client. */
export class RelayError extends Error {
  readonly status: number;
  readonly headers: Record<string, string>;

  constructor(
    readonly code: ErrorCode,
    options: RelayErrorOptions = {},
  ) {
    super(options.message ?? ERROR_CODES[code].message, { cause: options.cause });
    this.name = 'RelayError';
    this.status = options.status ?? ERROR_CODES[code].status;
    this.headers = options.headers ?? {};
  }

  toResponse(requestId: string): ErrorResponse {
    const { type } = ERROR_CODES[this.code];
    return {
      error: { message: this.message, type, code: this.code, param: null },
      relay_request_id: requestId,
    };
  }
}

/** Turns anything thrown into a RelayError, hiding the details of unexpected errors. */
export function toRelayError(error: unknown): RelayError {
  if (error instanceof RelayError) return error;
  // Fastify's own errors, such as malformed JSON or a body that is too large.
  if (error instanceof Error && 'statusCode' in error) {
    const status = error.statusCode;
    if (typeof status === 'number' && status >= 400 && status < 500) {
      return new RelayError('invalid_request', { status, message: error.message, cause: error });
    }
  }
  return new RelayError('internal_error', { cause: error });
}
