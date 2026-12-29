/** Every error code Relay can return, with its HTTP status, OpenAI error type and default message. */
export const ERROR_CODES = {
  missing_api_key: {
    status: 401,
    type: 'authentication_error',
    message: 'No API key was provided. Send it as "Authorization: Bearer <key>".',
  },
  invalid_api_key: {
    status: 401,
    type: 'authentication_error',
    message: 'The API key is unknown or has been revoked.',
  },
  route_not_allowed: {
    status: 403,
    type: 'permission_error',
    message: 'This API key is not allowed to use the requested model.',
  },
  invalid_request: {
    status: 400,
    type: 'invalid_request_error',
    message: 'The request is not valid.',
  },
  unsupported_content: {
    status: 400,
    type: 'invalid_request_error',
    message: 'Only text content is supported.',
  },
  pii_detected: {
    status: 400,
    type: 'invalid_request_error',
    message: 'The request contains personal data, which this API key does not allow.',
  },
  budget_exceeded: {
    status: 402,
    type: 'insufficient_quota',
    message: 'The budget for this API key or team is used up.',
  },
  rate_limited: {
    status: 429,
    type: 'rate_limit_error',
    message: 'Too many requests. Try again later.',
  },
  upstream_error: {
    status: 502,
    type: 'api_error',
    message: 'The provider rejected the request.',
  },
  upstream_unavailable: {
    status: 503,
    type: 'api_error',
    message: 'No provider could answer the request.',
  },
  no_healthy_provider: {
    status: 503,
    type: 'api_error',
    message: 'Every provider for this model is currently unhealthy.',
  },
  upstream_interrupted: {
    status: 502,
    type: 'api_error',
    message: 'The provider stopped responding before the answer was complete.',
  },
  client_closed: {
    status: 499,
    type: 'api_error',
    message: 'The client closed the connection.',
  },
  not_signed_in: {
    status: 401,
    type: 'authentication_error',
    message: 'Sign in first.',
  },
  forbidden: {
    status: 403,
    type: 'permission_error',
    message: 'This request is not allowed.',
  },
  not_found: {
    status: 404,
    type: 'invalid_request_error',
    message: 'This entry does not exist.',
  },
  conflict: {
    status: 409,
    type: 'invalid_request_error',
    message: 'This conflicts with an existing entry.',
  },
  internal_error: {
    status: 500,
    type: 'api_error',
    message: 'Something went wrong inside Relay.',
  },
} as const satisfies Record<string, { status: number; type: string; message: string }>;

export type ErrorCode = keyof typeof ERROR_CODES;
