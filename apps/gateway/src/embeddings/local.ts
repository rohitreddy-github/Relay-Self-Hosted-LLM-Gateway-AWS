import { Worker } from 'node:worker_threads';
import type { FastifyBaseLogger } from 'fastify';
import { LRUCache } from 'lru-cache';
import type { EmbedJob, EmbedReply } from './worker.js';

export interface Embedder {
  embed(text: string): Promise<number[]>;
}

export interface LocalEmbedderOptions {
  workers: number;
  modelDir: string;
  logger: FastifyBaseLogger;
}

const CACHE_SIZE = 5000;
/** Beyond this, waiting takes longer than a semantic cache lookup may take in total. */
const MAX_PENDING_PER_WORKER = 32;
const RESTART_DELAY_MS = 1000;

interface Slot {
  worker: Worker;
  ready: boolean;
  jobs: Map<number, { resolve: (embedding: number[]) => void; reject: (error: Error) => void }>;
}

/** Computes embeddings in worker threads, so that requests keep flowing meanwhile. */
export class LocalEmbedder implements Embedder {
  /** Holds promises, so equal texts that arrive together are computed once. */
  readonly #cache = new LRUCache<string, Promise<number[]>>({ max: CACHE_SIZE });
  #slots: Slot[] = [];
  #nextId = 1;
  #closed = false;

  constructor(private readonly options: LocalEmbedderOptions) {}

  /** Starts the workers. Resolves when the first one can take work. */
  async start(): Promise<void> {
    const starts = Array.from({ length: this.options.workers }, () => this.#spawn());
    await Promise.any(starts).catch((error: AggregateError) => {
      throw error.errors[0];
    });
  }

  get ready(): boolean {
    return this.#slots.some((slot) => slot.ready);
  }

  embed(text: string): Promise<number[]> {
    const cached = this.#cache.get(text);
    if (cached) return cached;
    const result = this.#dispatch(text);
    this.#cache.set(text, result);
    result.catch(() => this.#cache.delete(text));
    return result;
  }

  async close(): Promise<void> {
    this.#closed = true;
    await Promise.all(this.#slots.map(({ worker }) => worker.terminate()));
  }

  #dispatch(text: string): Promise<number[]> {
    const [slot] = this.#slots
      .filter((candidate) => candidate.ready)
      .sort((a, b) => a.jobs.size - b.jobs.size);
    if (!slot) return Promise.reject(new Error('The embedding model is not ready'));
    if (slot.jobs.size >= MAX_PENDING_PER_WORKER) {
      return Promise.reject(new Error('Too many texts are waiting for an embedding'));
    }
    return new Promise((resolve, reject) => {
      const job: EmbedJob = { id: this.#nextId++, text };
      slot.jobs.set(job.id, { resolve, reject });
      slot.worker.postMessage(job);
    });
  }

  #spawn(): Promise<void> {
    // Tests run the TypeScript sources, production runs the compiled files.
    const extension = import.meta.url.endsWith('.ts') ? 'ts' : 'js';
    const worker = new Worker(new URL(`./worker.${extension}`, import.meta.url), {
      workerData: {
        modelDir: this.options.modelDir,
        modelModule: new URL(`./model.${extension}`, import.meta.url).href,
      },
    });
    const slot: Slot = { worker, ready: false, jobs: new Map() };
    this.#slots.push(slot);

    return new Promise((resolve, reject) => {
      worker.on('message', (message: EmbedReply) => {
        if (message.type === 'ready') {
          slot.ready = true;
          resolve();
          return;
        }
        const job = slot.jobs.get(message.id);
        slot.jobs.delete(message.id);
        if (message.type === 'result') job?.resolve(Array.from(message.embedding));
        else job?.reject(new Error(message.message));
      });
      worker.on('error', (err) => {
        this.options.logger.error({ err }, 'embedding worker failed');
        reject(err);
      });
      worker.on('exit', () => {
        this.#slots = this.#slots.filter((other) => other !== slot);
        for (const job of slot.jobs.values()) job.reject(new Error('The embedding worker stopped'));
        reject(new Error('The embedding worker stopped'));
        // A worker that never became ready would only fail again.
        if (this.#closed || !slot.ready) return;
        setTimeout(() => {
          if (!this.#closed) this.#spawn().catch(() => {});
        }, RESTART_DELAY_MS).unref();
      });
    });
  }
}
