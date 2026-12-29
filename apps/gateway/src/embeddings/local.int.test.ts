import { pino } from 'pino';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalEmbedder } from './local.js';
import { defaultModelDir } from './model.js';

const logger = pino({ level: 'silent' });
const embedder = new LocalEmbedder({ workers: 1, modelDir: defaultModelDir(), logger });
beforeAll(() => embedder.start());
afterAll(() => embedder.close());

const similarity = async (a: string, b: string) => {
  const [x, y] = await Promise.all([embedder.embed(a), embedder.embed(b)]);
  return x.reduce((sum, value, i) => sum + value * (y[i] ?? 0), 0);
};

describe('LocalEmbedder', () => {
  it('returns unit vectors with 384 dimensions', async () => {
    const vector = await embedder.embed('hello');
    expect(vector).toHaveLength(384);
    expect(Math.hypot(...vector)).toBeCloseTo(1, 5);
  });

  it('places the same meaning close together', async () => {
    const question = 'What is the capital of France?';
    expect(await similarity(question, "Which city is France's capital?")).toBeGreaterThan(0.85);
    expect(await similarity(question, 'How do I reset my password?')).toBeLessThan(0.3);
  });

  it('computes equal texts once and ignores everything after 256 tokens', async () => {
    expect(embedder.embed('same')).toBe(embedder.embed('same'));
    const long = 'word '.repeat(400);
    expect(await similarity(long, `${long} something completely different`)).toBeCloseTo(1, 5);
  });

  it('keeps the event loop free while it works', async () => {
    let longestGap = 0;
    let last = performance.now();
    const timer = setInterval(() => {
      longestGap = Math.max(longestGap, performance.now() - last);
      last = performance.now();
    }, 5);
    await Promise.all(Array.from({ length: 30 }, (_, i) => embedder.embed(`${long(i)}`)));
    clearInterval(timer);
    // The 30 embeddings take several hundred milliseconds together.
    expect(longestGap).toBeLessThan(150);
  });

  it('refuses work beyond its queue instead of falling behind', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 60 }, (_, i) => embedder.embed(`queued ${i}`)),
    );
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(32);
  });

  it('reports a missing model at startup', async () => {
    const broken = new LocalEmbedder({ workers: 1, modelDir: '/no/such/folder', logger });
    await expect(broken.start()).rejects.toThrow();
    await expect(broken.embed('x')).rejects.toThrow('not ready');
    await broken.close();
  });
});

const long = (i: number) => `${i} ${'a longer text to embed '.repeat(30)}`;
