import type { ErrorResponse } from '@relay/shared';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

const UNREACHABLE = 'The gateway cannot be reached. Check that it is running.';

type Params = Record<string, string | number | null | undefined>;

export interface ApiOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  params?: Params;
}

/** Calls the admin API. The session cookie is sent by the browser. */
export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const { method = 'GET', body, params = {} } = options;
  const query = new URLSearchParams(
    Object.entries(params).flatMap(([key, value]) =>
      value === null || value === undefined || value === '' ? [] : [[key, String(value)]],
    ),
  ).toString();
  let response: Response;
  try {
    response = await fetch(`/admin${path}${query && `?${query}`}`, {
      method,
      headers: {
        'x-relay-admin': '1',
        ...(body !== undefined && { 'content-type': 'application/json' }),
      },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, 'offline', UNREACHABLE);
  }
  if (!response.ok) throw await toApiError(response);
  return (response.status === 204 ? undefined : await response.json()) as T;
}

export async function toApiError(response: Response): Promise<ApiError> {
  try {
    const { error } = (await response.json()) as ErrorResponse;
    return new ApiError(response.status, error.code, error.message);
  } catch {
    return new ApiError(
      response.status,
      'unknown',
      // These come from the proxy in front of the gateway.
      [502, 503, 504].includes(response.status)
        ? UNREACHABLE
        : `The gateway answered with HTTP ${response.status}.`,
    );
  }
}
