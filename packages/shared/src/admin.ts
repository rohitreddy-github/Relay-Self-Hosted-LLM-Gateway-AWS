import { z } from 'zod';

/** Requests and responses of the admin API, used by the gateway and the dashboard. */

const limit = z.number().int().positive().nullable();
const limits = {
  /** Null means no limit of its own. */
  rpmLimit: limit.default(null),
  tpmLimit: limit.default(null),
  dailyBudgetMicro: limit.default(null),
  monthlyBudgetMicro: limit.default(null),
};
const name = z.string().trim().min(1).max(80);

export const MIN_PASSWORD_LENGTH = 12;

export const loginSchema = z.object({
  email: z.string().trim().min(1).max(200),
  password: z.string().min(1).max(200),
});
export const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(200),
  newPassword: z.string().min(MIN_PASSWORD_LENGTH).max(200),
});
export interface AdminUser {
  id: string;
  email: string;
  lastLoginAt: string | null;
}

export const teamInputSchema = z.object({ name, ...limits });
export type TeamInput = z.input<typeof teamInputSchema>;
export interface TeamView extends Required<z.output<typeof teamInputSchema>> {
  id: string;
  createdAt: string;
  activeKeys: number;
  /** In UTC, like the budgets. */
  spentTodayMicro: number;
  spentMonthMicro: number;
}

export const PII_MODES = ['off', 'mask', 'block'] as const;
export const CACHE_MODES = ['off', 'exact', 'semantic'] as const;
export const keyInputSchema = z.object({
  teamId: z.uuid(),
  name,
  /** Empty means all configured routes. */
  allowedRoutes: z.array(z.string().min(1).max(200)).max(100).default([]),
  piiMode: z.enum(PII_MODES).default('mask'),
  cacheMode: z.enum(CACHE_MODES).default('semantic'),
  ...limits,
});
export type KeyInput = z.input<typeof keyInputSchema>;
export interface KeyView extends Required<z.output<typeof keyInputSchema>> {
  id: string;
  teamName: string;
  /** The visible start of the key. */
  prefix: string;
  status: 'active' | 'revoked';
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  spentTodayMicro: number;
  spentMonthMicro: number;
}
export interface CreatedKey {
  /** The full key. It cannot be shown again. */
  secret: string;
  key: KeyView;
}

export const PROVIDER_KINDS = ['openai_compatible', 'gemini', 'anthropic', 'mock'] as const;
export const CIRCUIT_STATES = ['closed', 'open', 'half_open'] as const;
export type CircuitState = (typeof CIRCUIT_STATES)[number];
export const providerInputSchema = z.object({
  name: z
    .string()
    .regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'must consist of lowercase letters, digits and hyphens'),
  kind: z.enum(PROVIDER_KINDS),
  baseUrl: z.url({ protocol: /^https?$/ }),
  /** Name of the environment variable with the key. Never returned. */
  apiKeyRef: z
    .string()
    .regex(/^[A-Z0-9_]+_API_KEY$/, 'must be a name that ends with _API_KEY')
    .nullable()
    .default(null),
  enabled: z.boolean().default(true),
  timeoutMs: z.number().int().min(100).max(600_000).default(30_000),
  ttftTimeoutMs: z.number().int().min(50).max(600_000).default(4000),
  maxConcurrency: z.number().int().min(1).max(10_000).default(64),
});
export type ProviderInput = z.input<typeof providerInputSchema>;

const price = z.number().int().min(0).default(0);
export const modelInputSchema = z.object({
  upstreamModel: z.string().trim().min(1).max(200),
  /** Micro-USD per million tokens. */
  inputPriceMicroPerMtok: price,
  outputPriceMicroPerMtok: price,
  enabled: z.boolean().default(true),
});
export type ModelInput = z.input<typeof modelInputSchema>;
export interface ModelView extends Required<z.output<typeof modelInputSchema>> {
  id: string;
}
export interface ProviderView extends Omit<
  Required<z.output<typeof providerInputSchema>>,
  'apiKeyRef'
> {
  id: string;
  /** Whether the key is available to the gateway. Null if the provider needs none. */
  secretPresent: boolean | null;
  circuit: CircuitState;
  models: ModelView[];
}
export interface ProviderTestResult {
  ok: boolean;
  model: string;
  latencyMs: number;
  error: string | null;
}

export const STRATEGIES = ['priority', 'weighted', 'cheapest', 'lowest_latency'] as const;
export const routeInputSchema = z.object({
  /** Fixed once the route exists, because API keys and clients refer to it. */
  alias: z
    .string()
    .regex(/^[a-z0-9][a-z0-9._/-]{0,79}$/, 'must consist of lowercase letters, digits and . _ / -'),
  strategy: z.enum(STRATEGIES).default('priority'),
  description: z.string().max(300).default(''),
  cacheable: z.boolean().default(true),
  /** Shares cached answers between teams. */
  globalCache: z.boolean().default(false),
  /** Null means the default of the gateway. */
  semanticThreshold: z.number().min(0.5).max(1).nullable().default(null),
  /** In the order in which the priority strategy tries them. */
  targets: z
    .array(
      z.object({
        modelId: z.uuid(),
        weight: z.number().int().min(0).max(1000).default(1),
        enabled: z.boolean().default(true),
      }),
    )
    .max(20)
    .refine(
      (targets) => new Set(targets.map((target) => target.modelId)).size === targets.length,
      'must not contain a model twice',
    )
    .default([]),
});
export type RouteInput = z.input<typeof routeInputSchema>;
export interface RouteTargetView {
  modelId: string;
  provider: string;
  upstreamModel: string;
  weight: number;
  enabled: boolean;
}
export interface RouteView extends Omit<Required<z.output<typeof routeInputSchema>>, 'targets'> {
  id: string;
  createdAt: string;
  targets: RouteTargetView[];
}
export const previewInputSchema = z.object({
  promptTokens: z.number().int().min(0).max(10_000_000).default(500),
  completionTokens: z.number().int().min(0).max(10_000_000).default(500),
});
export interface PreviewTarget {
  provider: string;
  upstreamModel: string;
  estimatedCostMicro: number;
  /** Null until there are enough measurements. */
  averageTtftMs: number | null;
  circuit: CircuitState;
  /** False if it is left out because its circuit is open. */
  available: boolean;
}
