import { defineConfig, devices } from '@playwright/test';
import { MAIL_DIR } from './e2e/mail.js';

const API_PORT = 3100;
const WEB_PORT = 4173;
const GEO_PORT = 3200;
const redisUrl = process.env.E2E_REDIS_URL ?? 'redis://localhost:6379/1';
const appUrl =
  process.env.E2E_MSSQL_URL ??
  'mssql://wansurvey_app:Tr0ub4dor-Stronger%21@localhost:1433/wansurvey_e2e?trustServerCertificate=true';

function apiEnv(): Record<string, string> {
  return {
    // Required (no default): development, as a developer runs it (password sign-in on).
    NODE_ENV: 'development',
    DATABASE_URL: appUrl,
    // No DATABASE_ADMIN_URL: the API would migrate at start, before global setup has made the
    // database; global setup migrates it.
    ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
    // The demo people sign in with their passwords (off unless turned on).
    LOCAL_LOGIN_ENABLED: 'true',
    PUBLIC_URL: `http://localhost:${WEB_PORT}`,
    LOGIN_RATE_LIMIT: '1000',
    RATE_LIMIT_PER_IP: '100000',
    RATE_LIMIT_PER_IP_TOTAL: '0',
    AUTH_FAILURES_PER_IP: '0',
    GEOCODER: 'nominatim',
    GEOCODER_URL: `http://localhost:${GEO_PORT}`,
    GEOCODER_EMAIL: 'e2e@example.org',
    LOG_LEVEL: 'warn',
    // E-mail goes to files the tests read; the dispatcher runs every second.
    MAILER: 'file',
    MAIL_OUTBOX_DIR: MAIL_DIR,
    DISPATCH_INTERVAL_MS: '1000',
    MAIL_WEBHOOK_SECRET: 'e2e-webhook-secret-0123456789',
    REDIS_URL: redisUrl,
    // The demo people sign in with a password many times in a run: two-step verification is
    // asked only of owners and administrators here (refused in production; API tests cover
    // the rule for everyone).
    PASSWORD_2FA_REQUIRED: 'false',
    // The demo administrator runs the installation: changes its settings (Ajustes de la instalación).
    INSTALLATION_OPERATORS: 'admin@demo.wansurvey.test',
  };
}

/**
 * End-to-end tests against the built API and web app on a fresh `wansurvey_e2e` database.
 * Run `pnpm build` first.
 */
export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : 'list',
  globalSetup: './e2e/global-setup.ts',
  use: {
    baseURL: `http://localhost:${WEB_PORT}`,
    trace: 'retain-on-failure',
    // The interface defaults to Spanish; these tests use it in English (one test checks the default).
    storageState: './e2e/english-ui.json',
    ...devices['Desktop Chrome'],
  },
  webServer: [
    {
      command: 'node e2e/mock-nominatim.mjs',
      url: `http://localhost:${GEO_PORT}/status`,
      reuseExistingServer: false,
      env: { PORT: String(GEO_PORT) },
    },
    // The background worker (jobs: e-mail, stats, exports) with the same settings as the API.
    {
      command: 'node ../api/dist/worker.js',
      reuseExistingServer: false,
      env: apiEnv(),
    },
    {
      command: 'node ../api/dist/main.js',
      // The database does not exist yet (global setup makes it after the servers start): the API
      // runs the installation wizard, which answers /health at once, and starts the application by
      // itself when the database is ready. Global setup waits for that.
      url: `http://localhost:${API_PORT}/health`,
      reuseExistingServer: false,
      env: { PORT: String(API_PORT), ...apiEnv() },
    },
    {
      command: `pnpm exec vite preview --port ${WEB_PORT} --strictPort`,
      url: `http://localhost:${WEB_PORT}`,
      reuseExistingServer: false,
      env: { API_URL: `http://localhost:${API_PORT}` },
    },
  ],
});
