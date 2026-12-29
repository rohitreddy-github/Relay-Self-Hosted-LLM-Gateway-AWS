import { defineConfig } from 'vitest/config';

/** Few workers, so the suites also run comfortably on a laptop with other apps open. */
export default defineConfig({
  test: {
    include: ['src/**/*.test.ts'],
    exclude: ['**/*.int.test.ts'],
    maxWorkers: 2,
    passWithNoTests: true,
  },
});
