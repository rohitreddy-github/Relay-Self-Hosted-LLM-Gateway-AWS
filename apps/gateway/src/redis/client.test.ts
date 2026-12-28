import { pino } from 'pino';
import RedisMock from 'ioredis-mock';
import { describe, expect, it, vi } from 'vitest';
import { connectRedis, loadScript } from './client.js';

const scripts = new URL('../testing/scripts/', import.meta.url);

describe('loadScript', () => {
  it('runs a Lua script with keys and arguments', async () => {
    const redis = new RedisMock();
    const add = loadScript(redis, 'add', 1, scripts);
    expect(await add(['counter'], [5])).toEqual([0, 5]);
    expect(await add(['counter'], [2])).toEqual([5, 7]);
  });

  it('fails at startup when the script is missing', () => {
    const redis = new RedisMock();
    expect(() => loadScript(redis, 'nope', 1, scripts)).toThrow(/nope\.lua/);
  });
});

describe('connectRedis', () => {
  it('fails fast and does not crash when the server is unreachable', async () => {
    const logger = pino({ level: 'silent' });
    const warn = vi.spyOn(logger, 'warn');
    const redis = connectRedis('redis://127.0.0.1:59998', logger);
    const startedAt = performance.now();
    await expect(redis.ping()).rejects.toThrow();
    expect(performance.now() - startedAt).toBeLessThan(1000);
    await vi.waitFor(() => expect(warn).toHaveBeenCalled());
    redis.disconnect();
  });
});
