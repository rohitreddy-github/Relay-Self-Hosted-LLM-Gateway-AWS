import { LRUCache } from 'lru-cache';
import { EMBEDDING_DIMENSIONS } from '../db/schema.js';
import type { ProviderRegistry } from '../providers/registry.js';
import type { Embedder } from './local.js';

const CACHE_SIZE = 5000;
const TIMEOUT_MS = 10_000;

/** Uses a provider's embeddings API instead of the local model. Texts are already masked. */
export class ProviderEmbedder implements Embedder {
  readonly #cache = new LRUCache<string, Promise<number[]>>({ max: CACHE_SIZE });

  constructor(
    private readonly registry: ProviderRegistry,
    /** Written as `provider/model`. */
    private readonly model: string,
  ) {}

  embed(text: string): Promise<number[]> {
    const cached = this.#cache.get(text);
    if (cached) return cached;
    const result = this.#request(text);
    this.#cache.set(text, result);
    result.catch(() => this.#cache.delete(text));
    return result;
  }

  async #request(text: string): Promise<number[]> {
    const target = this.registry.resolve(this.model)?.targets[0];
    if (!target?.adapter.embed) throw new Error(`${this.model} cannot create embeddings`);
    const [embedding] = await target.adapter.embed([text], target.upstreamModel, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      dimensions: EMBEDDING_DIMENSIONS,
    });
    if (embedding?.length !== EMBEDDING_DIMENSIONS) {
      throw new Error(`${this.model} did not return ${EMBEDDING_DIMENSIONS} dimensions`);
    }
    return embedding;
  }
}
