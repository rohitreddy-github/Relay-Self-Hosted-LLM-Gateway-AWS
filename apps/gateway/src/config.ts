import { z } from 'zod';

/** Chosen with `pnpm eval:cache`. See reports/ for the measurements. */
export const DEFAULT_SEMANTIC_THRESHOLD = 0.89;

const DEV_SESSION_SECRET = 'change-me-dev-only-32-chars-minimum';

const int = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  z.coerce.number().int().min(min).max(max);

const flag = (initial: 'true' | 'false') =>
  z
    .enum(['true', 'false'])
    .default(initial)
    .transform((value) => value === 'true');

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    PORT: int(0, 65535).default(8080),
    METRICS_PORT: int(0, 65535).default(9464),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    SESSION_SECRET: z.string().min(32),
    /** Turn this off only to use the production image over plain HTTP on your own machine. */
    COOKIE_SECURE: flag('true'),
    /** Proxies whose `x-forwarded-for` is believed, as IP addresses or ranges with commas. */
    TRUST_PROXY: z.string().optional(),
    DASHBOARD_ORIGIN: z.url().default('http://localhost:5173'),
    PII_SYSTEM_NOTE: flag('true'),
    EMBEDDINGS_MODE: z.enum(['local', 'provider']).default('local'),
    /** For the provider mode, written as `provider/model`. */
    EMBEDDINGS_MODEL: z.string().includes('/').optional(),
    EMBED_WORKERS: int(1, 16).default(2),
    SEMANTIC_THRESHOLD: z.coerce.number().min(0).max(1).default(DEFAULT_SEMANTIC_THRESHOLD),
    SEMANTIC_CACHE_TTL_S: int(1).default(604_800),
    SEMANTIC_CACHE_MAX_ROWS: int(1).default(200_000),
    EXACT_CACHE_TTL_S: int(1).default(86_400),
    CACHE_MAX_TEMPERATURE: z.coerce.number().min(0).max(2).default(0.3),
    DEFAULT_TTFT_TIMEOUT_MS: int(1).default(4000),
    CIRCUIT_OPEN_MS: int(1).default(15_000),
    MAX_ATTEMPTS: int(1, 10).default(3),
    TOTAL_RETRY_BUDGET_MS: int(1).default(20_000),
  })
  .refine((env) => env.NODE_ENV !== 'production' || env.SESSION_SECRET !== DEV_SESSION_SECRET, {
    path: ['SESSION_SECRET'],
    message: 'must not be the development default in production',
  })
  .refine((env) => env.EMBEDDINGS_MODE === 'local' || env.EMBEDDINGS_MODEL, {
    path: ['EMBEDDINGS_MODEL'],
    message: 'is required when EMBEDDINGS_MODE is provider',
  });

export type Config = z.infer<typeof envSchema>;

/** Parses the environment. The error names the bad variables but never prints their values. */
export function loadConfig(env: NodeJS.ProcessEnv): Config {
  // `KEY=` in an env file means "not set", so the default applies.
  const present = Object.fromEntries(Object.entries(env).filter(([, value]) => value !== ''));
  const parsed = envSchema.safeParse(present);
  if (parsed.success) return parsed.data;
  const problems = parsed.error.issues.map(
    (issue) => `  ${issue.path.join('.')}: ${issue.message}`,
  );
  throw new Error(`Invalid configuration:\n${problems.join('\n')}`);
}

/**
 * Looks up a provider key by the name stored in `providers.api_key_ref`. Only `*_API_KEY`
 * names resolve, so a provider entry cannot be used to send out other secrets.
 */
export function providerSecret(env: NodeJS.ProcessEnv, ref: string): string | undefined {
  return /^[A-Z0-9_]+_API_KEY$/.test(ref) ? env[ref] || undefined : undefined;
}
