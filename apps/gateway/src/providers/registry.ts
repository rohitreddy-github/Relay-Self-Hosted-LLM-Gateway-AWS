import { asc, eq } from 'drizzle-orm';
import type { FastifyBaseLogger } from 'fastify';
import { Agent } from 'undici';
import type { Db } from '../db/client.js';
import { providerModels, providers, routes, routeTargets } from '../db/schema.js';
import { anthropic } from './anthropic.js';
import { gemini } from './gemini.js';
import { openAiCompatible } from './openai-compatible.js';
import type { ProviderAdapter } from './types.js';

export type ProviderRow = typeof providers.$inferSelect;
type ModelRow = typeof providerModels.$inferSelect;

/** One model at one provider, ready to be called. */
export interface Target {
  provider: string;
  upstreamModel: string;
  adapter: ProviderAdapter;
  position: number;
  weight: number;
  inputPriceMicroPerMtok: number;
  outputPriceMicroPerMtok: number;
  timeoutMs: number;
  ttftTimeoutMs: number;
  maxConcurrency: number;
}

export interface Route {
  alias: string;
  strategy: (typeof routes.$inferSelect)['strategy'];
  cacheable: boolean;
  globalCache: boolean;
  semanticThreshold: number | null;
  /** True for `provider/model` names, which bypass the configured routes. */
  direct: boolean;
  targets: Target[];
}

export interface RegistryOptions {
  db: Db;
  logger: FastifyBaseLogger;
  /** Resolves `providers.api_key_ref` to the key. */
  getSecret: (ref: string) => string | undefined;
}

const REFRESH_INTERVAL_MS = 30_000;

interface Connection {
  signature: string;
  adapter: ProviderAdapter;
  agent: Agent;
}

/** Keeps providers and routes in memory, so requests never wait for the database. */
export class ProviderRegistry {
  #routes = new Map<string, Route>();
  #direct = new Map<string, Route>();
  #connections = new Map<string, Connection>();
  #timer: NodeJS.Timeout | undefined;
  #refreshing: Promise<void> | undefined;

  constructor(private readonly options: RegistryOptions) {}

  /** Loads once and then regularly. A failed refresh keeps the last known state. */
  async start(): Promise<void> {
    this.#timer = setInterval(() => {
      this.refresh().catch((err: unknown) =>
        this.options.logger.warn({ err }, 'provider refresh failed, keeping the last state'),
      );
    }, REFRESH_INTERVAL_MS);
    this.#timer.unref();
    await this.refresh();
  }

  async close(): Promise<void> {
    clearInterval(this.#timer);
    await Promise.all([...this.#connections.values()].map(({ agent }) => agent.close()));
  }

  listRoutes(): Route[] {
    return [...this.#routes.values()];
  }

  resolve(model: string): Route | undefined {
    return this.#routes.get(model) ?? this.#direct.get(model);
  }

  /** Calls made while a refresh is running share its result. */
  refresh(): Promise<void> {
    this.#refreshing ??= this.#load().finally(() => (this.#refreshing = undefined));
    return this.#refreshing;
  }

  /** Sees every change made before the call, even if an older refresh is still running. */
  async reload(): Promise<void> {
    await this.#refreshing?.catch(() => {});
    await this.refresh();
  }

  async #load(): Promise<void> {
    const { db } = this.options;
    const [modelRows, routeRows, targetRows] = await Promise.all([
      db
        .select({ provider: providers, model: providerModels })
        .from(providerModels)
        .innerJoin(providers, eq(providers.id, providerModels.providerId)),
      db.select().from(routes).orderBy(asc(routes.alias)),
      db.select().from(routeTargets).orderBy(asc(routeTargets.position)),
    ]);

    const usable = new Map<string, Target>();
    const connections = new Map<string, Connection>();
    for (const { provider, model } of modelRows) {
      if (!provider.enabled || !model.enabled) continue;
      const connection = connections.get(provider.id) ?? this.#connect(provider);
      if (!connection) continue;
      connections.set(provider.id, connection);
      usable.set(model.id, toTarget(provider, model, connection.adapter));
    }

    this.#routes = new Map(
      routeRows.map((route) => {
        const targets = targetRows
          .filter((row) => row.routeId === route.id && row.enabled)
          .flatMap(({ providerModelId, position, weight }) => {
            const target = usable.get(providerModelId);
            return target ? [{ ...target, position, weight }] : [];
          });
        const { alias, strategy, cacheable, globalCache, semanticThreshold } = route;
        return [
          alias,
          { alias, strategy, cacheable, globalCache, semanticThreshold, direct: false, targets },
        ];
      }),
    );
    this.#direct = new Map(
      [...usable.values()].map((target) => {
        const alias = `${target.provider}/${target.upstreamModel}`;
        const settings = { cacheable: true, globalCache: false, semanticThreshold: null };
        return [
          alias,
          { alias, strategy: 'priority', ...settings, direct: true, targets: [target] },
        ];
      }),
    );

    const replaced = [...this.#connections].filter(([id, old]) => connections.get(id) !== old);
    this.#connections = connections;
    for (const [, { agent }] of replaced) {
      // Waits for running requests, which must not delay the refresh.
      agent.close().catch((err: unknown) => this.options.logger.warn({ err }, 'pool close failed'));
    }
  }

  /** Reuses the connection pool as long as the provider's settings stay the same. */
  #connect(provider: ProviderRow): Connection | undefined {
    const apiKey = provider.apiKeyRef ? this.options.getSecret(provider.apiKeyRef) : undefined;
    if (provider.apiKeyRef && !apiKey) {
      this.options.logger.warn(
        { provider: provider.name, secret: provider.apiKeyRef },
        'provider skipped because its key is not set',
      );
      return undefined;
    }
    const { kind, baseUrl, timeoutMs, maxConcurrency } = provider;
    const signature = JSON.stringify([kind, baseUrl, timeoutMs, maxConcurrency, apiKey]);
    const existing = this.#connections.get(provider.id);
    if (existing?.signature === signature) return existing;

    const agent = createAgent(provider);
    return { signature, agent, adapter: createAdapter(provider, apiKey, agent) };
  }
}

export function createAgent({ maxConcurrency, timeoutMs }: ProviderRow): Agent {
  return new Agent({
    connections: maxConcurrency,
    headersTimeout: timeoutMs,
    bodyTimeout: timeoutMs,
    connectTimeout: Math.min(timeoutMs, 5000),
  });
}

export function createAdapter(
  { kind, baseUrl }: ProviderRow,
  apiKey: string | undefined,
  dispatcher: Agent,
): ProviderAdapter {
  switch (kind) {
    case 'gemini':
      return gemini({ baseUrl, dispatcher, apiKey: apiKey ?? '' });
    case 'anthropic':
      return anthropic({ baseUrl, dispatcher, apiKey: apiKey ?? '' });
    case 'openai_compatible':
    case 'mock':
      return openAiCompatible({ baseUrl, dispatcher, ...(apiKey && { apiKey }) });
  }
}

function toTarget(provider: ProviderRow, model: ModelRow, adapter: ProviderAdapter): Target {
  return {
    provider: provider.name,
    upstreamModel: model.upstreamModel,
    adapter,
    position: 0,
    weight: 1,
    inputPriceMicroPerMtok: model.inputPriceMicroPerMtok,
    outputPriceMicroPerMtok: model.outputPriceMicroPerMtok,
    timeoutMs: provider.timeoutMs,
    ttftTimeoutMs: provider.ttftTimeoutMs,
    maxConcurrency: provider.maxConcurrency,
  };
}
