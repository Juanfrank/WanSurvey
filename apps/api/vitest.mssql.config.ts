import { tmpdir } from 'node:os';
import { join } from 'node:path';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

/** The SQL Server tests (CI job `sqlserver`). */
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  test: {
    include: ['test/mssql/**/*.test.ts'],
    globalSetup: ['./test/mssql/global-setup.ts'],
    // Checks what the driver returns for each raw query against its row type (row-check.ts).
    setupFiles: ['./test/mssql/row-check.ts'],
    fileParallelism: false,
    testTimeout: 60_000,
    hookTimeout: 120_000,
    // The application itself starts on SQL Server in some tests; modules that read
    // the configuration when they are imported need these before anything is.
    env: {
      NODE_ENV: 'test',
      WEBHOOK_ALLOW_PRIVATE_URLS: 'true',
      LOG_LEVEL: 'error',
      DATABASE_URL: process.env.MSSQL_URL ?? '',
      DATABASE_ADMIN_URL: process.env.MSSQL_ADMIN_URL ?? '',
      ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
      // Password sign-in is off unless turned on; most tests sign people in with one.
      LOCAL_LOGIN_ENABLED: 'true',
      LOGIN_RATE_LIMIT: '1000',
      EXPORT_RATE_LIMIT: '1000',
      RATE_LIMIT_PER_IP: '100000',
      RATE_LIMIT_PER_IP_TOTAL: '0',
      LOGIN_LOCK_AFTER: '3',
      // Most tests sign people in without a second factor; auth-enrol-http starts an app with
      // the rule for every password sign-in (the default, and the only value in production).
      PASSWORD_2FA_REQUIRED: 'false',
      JOB_RETRY_MS: '0',
      DATA_DIR: join(tmpdir(), 'wansurvey-test-exports'),
    },
  },
});
