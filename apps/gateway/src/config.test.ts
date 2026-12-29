import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { describe, expect, it } from 'vitest';
import { loadConfig, providerSecret } from './config.js';

const valid = {
  DATABASE_URL: 'postgres://relay:relay@localhost:5432/relay',
  REDIS_URL: 'redis://localhost:6379',
  SESSION_SECRET: 'x'.repeat(32),
};

describe('loadConfig', () => {
  it('applies defaults and converts numbers', () => {
    expect(loadConfig({ ...valid, PORT: '9000' })).toMatchObject({
      PORT: 9000,
      SEMANTIC_THRESHOLD: 0.89,
      MAX_ATTEMPTS: 3,
    });
  });

  it('accepts .env.example as it is', () => {
    const example = readFileSync(new URL('../../../.env.example', import.meta.url), 'utf8');
    expect(loadConfig(parseEnv(example)).NODE_ENV).toBe('development');
  });

  it('treats empty values as unset', () => {
    expect(loadConfig({ ...valid, PORT: '' }).PORT).toBe(8080);
  });

  it('names every bad variable without printing its value', () => {
    const load = () =>
      loadConfig({ ...valid, SESSION_SECRET: 'hunter2', DATABASE_URL: 'mysql://x' });
    expect(load).toThrow(/DATABASE_URL[\s\S]*SESSION_SECRET/);
    expect(load).not.toThrow(/hunter2/);
  });

  it('refuses the development session secret in production', () => {
    const env = { ...valid, SESSION_SECRET: 'change-me-dev-only-32-chars-minimum' };
    expect(loadConfig(env).NODE_ENV).toBe('development');
    expect(() => loadConfig({ ...env, NODE_ENV: 'production' })).toThrow(/SESSION_SECRET/);
  });
});

describe('providerSecret', () => {
  const env = { GROQ_API_KEY: 'k', OPENAI_API_KEY: '', SESSION_SECRET: 's' };

  it('resolves provider keys only', () => {
    expect(providerSecret(env, 'GROQ_API_KEY')).toBe('k');
    expect(providerSecret(env, 'OPENAI_API_KEY')).toBeUndefined();
    expect(providerSecret(env, 'SESSION_SECRET')).toBeUndefined();
  });
});
