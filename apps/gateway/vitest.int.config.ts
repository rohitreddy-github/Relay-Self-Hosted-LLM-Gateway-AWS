import { defineConfig } from 'vitest/config';

/** Tests against real PostgreSQL and Redis servers. */
export default defineConfig({
  test: {
    include: ['src/**/*.int.test.ts'],
    globalSetup: 'src/testing/services.ts',
    maxWorkers: 2,
    testTimeout: 20_000,
    hookTimeout: 60_000,
  },
});
