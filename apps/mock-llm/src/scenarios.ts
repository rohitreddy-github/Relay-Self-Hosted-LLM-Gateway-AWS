import type { IncomingHttpHeaders } from 'node:http';
import { z } from 'zod';

const flag = z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]);

export const scenarioSchema = z.strictObject({
  /** Share of requests answered with a 500. */
  fail_rate: z.coerce.number().min(0).max(1),
  /** Answers every request with this error status. */
  status: z.coerce.number().int().min(400).max(599).nullable(),
  ttft_ms: z.coerce.number().min(0),
  tokens_per_s: z.coerce.number().positive(),
  /** Stops sending after this many tokens but keeps the connection open. */
  stall_after_tokens: z.coerce.number().int().min(0).nullable(),
  /** Closes the connection after this many tokens. */
  drop_after_tokens: z.coerce.number().int().min(0).nullable(),
  /** Closes every connection without answering. */
  down: flag,
  latency_jitter_ms: z.coerce.number().min(0),
});
export type Scenario = z.infer<typeof scenarioSchema>;

export const defaultScenario: Scenario = {
  fail_rate: 0,
  status: null,
  ttft_ms: 150,
  tokens_per_s: 40,
  stall_after_tokens: null,
  drop_after_tokens: null,
  down: false,
  latency_jitter_ms: 0,
};

/** Reads per-request overrides such as `x-mock-ttft-ms: 6000`. */
export function scenarioFromHeaders(headers: IncomingHttpHeaders): Partial<Scenario> {
  const overrides: Record<string, unknown> = {};
  for (const key of Object.keys(scenarioSchema.shape)) {
    const value = headers[`x-mock-${key.replaceAll('_', '-')}`];
    if (value !== undefined) overrides[key] = value;
  }
  return scenarioSchema.partial().parse(overrides);
}
