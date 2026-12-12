import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // `pnpm test:coverage` (CI job `coverage`): thresholds a little under the measured numbers.
    coverage: {
      provider: 'v8',
      include: ['src/**'],
      reporter: ['text-summary', 'json-summary'],
      thresholds: { lines: 95, branches: 77, functions: 93, statements: 93 },
    },
  },
});
