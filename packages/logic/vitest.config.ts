import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // `pnpm test:coverage` (CI job `coverage`): thresholds a little under the measured numbers.
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      reporter: ['text-summary', 'json-summary'],
      thresholds: { lines: 90, branches: 79, functions: 91, statements: 88 },
    },
  },
});
