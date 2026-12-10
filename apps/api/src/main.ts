import { must } from '@wansurvey/schema';
import { startHeartbeat, webWorkerIndex } from './cluster/worker.js';
import { log, maskEmail } from './common/log.js';
import { setupRequired } from './setup/setup.js';
import type * as ConfigModule from './config.js';
import type * as InitialAdminModule from './db/initial-admin.js';
import type * as MigrateModule from './db/mssql/migrate.js';

/** The configuration is wrong (not the database's state): that stops the process with its message. */
class ConfigError extends Error {}

// The installation wizard runs instead of the application while the database is not set up, and
// starts the application by itself when it is: without DATABASE_URL (it needs no other setting);
// with one that does not work yet and nobody to migrate (no DATABASE_ADMIN_URL); and with an owner
// whose migrations fail (the server cannot be reached, the owner is refused, a migration fails).
// With WEB_CONCURRENCY above 1 all of that happens in the first process (the primary), which then
// forks the HTTP workers (`serve`); each worker only listens (`cluster/primary.ts`).
async function boot(): Promise<void> {
  // First, before the wizard too: without NODE_ENV the process would not know it is in production
  // (cookies not marked Secure, no HSTS, the production refusals off).
  (await import('./config.js')).requireNodeEnv();
  if (webWorkerIndex() !== null) {
    startHeartbeat();
    // Ctrl-C reaches every process of the terminal: the primary passes it on as SIGTERM, once.
    process.on('SIGINT', () => undefined);
    await listen({ worker: true });
    return;
  }
  if (setupRequired()) {
    const { startSetup } = await import('./setup/setup-app.js');
    await startSetup();
  } else {
    const adminUrl = process.env.DATABASE_ADMIN_URL;
    const { checkOwner, diagnose, ownerFailure } = await import('./setup/diagnose.js');
    const url = must(process.env.DATABASE_URL, 'DATABASE_URL (checked by setupRequired)');
    if (adminUrl?.trim()) {
      // Where nothing else runs the migrations (App Service from a zip), the owner applies them at start.
      try {
        await checkOwner(adminUrl);
        await prepare();
        await serve();
      } catch (e) {
        if (e instanceof ConfigError) throw e;
        log().error(
          { context: 'Start' },
          `The installation is not ready; the wizard runs meanwhile: ${message(e)}`,
        );
        const { startSetup } = await import('./setup/setup-app.js');
        let last = '';
        await startSetup(process.env, {
          probe: async () => {
            try {
              await checkOwner(adminUrl);
              await prepare();
            } catch (err) {
              if (err instanceof ConfigError) throw err;
              // Said once per distinct failure, not every ten seconds.
              if (message(err) !== last)
                log().error({ context: 'Start' }, `Migrations failed: ${(last = message(err))}`);
              return ownerFailure(err);
            }
            return diagnose(url);
          },
          onReady: serve,
        });
      }
    } else {
      const first = await diagnose(url).catch(() => null);
      if (first?.ready) await serve();
      else {
        const { startSetup } = await import('./setup/setup-app.js');
        await startSetup(process.env, { probe: () => diagnose(url), onReady: serve });
      }
    }
  }
}

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Loaded only now: some modules read the configuration when they are imported. */
let loaded: Promise<{
  loadConfig: typeof ConfigModule.loadConfig;
  forgetOwnerConnection: typeof ConfigModule.forgetOwnerConnection;
  ensureInitialAdmin: typeof InitialAdminModule.ensureInitialAdmin;
  runMssqlMigrations: typeof MigrateModule.runMssqlMigrations;
  VERSION: string;
}> | null = null;
function modules() {
  loaded ??= (async () => {
    const [{ loadConfig, forgetOwnerConnection }, { ensureInitialAdmin }, { runMssqlMigrations }] =
      await Promise.all([
        import('./config.js'),
        import('./db/initial-admin.js'),
        import('./db/mssql/migrate.js'),
      ]);
    const { VERSION } = await import('./version.js');
    return {
      loadConfig,
      forgetOwnerConnection,
      ensureInitialAdmin,
      runMssqlMigrations,
      VERSION,
    };
  })();
  return loaded;
}

let observed = false;
let watched = false;
let prepared = false;

/** The migrations and the first administrator, with the owner. Repeatable; done once it has worked. */
async function prepare(): Promise<void> {
  if (prepared) return;
  const m = await modules().catch((e: unknown) => {
    throw new ConfigError(message(e));
  });
  let config;
  try {
    config = m.loadConfig();
  } catch (e) {
    throw new ConfigError(message(e));
  }
  if (!observed) {
    observed = true;
    (await import('./observability.js')).initObservability(config);
  }
  if (config.DATABASE_ADMIN_URL)
    await m.runMssqlMigrations(config.DATABASE_ADMIN_URL, config.DATABASE_URL, {
      schema: config.DATABASE_SCHEMA,
      manageUsers: config.DATABASE_MANAGE_USERS,
      ...(config.DATABASE_READONLY_URL ? { readonlyUrl: config.DATABASE_READONLY_URL } : {}),
    });
  // A new installation has nobody to create the first organisation: INITIAL_ADMIN_USER does.
  if (config.INITIAL_ADMIN_USER && config.DATABASE_ADMIN_URL) {
    const outcome = await m.ensureInitialAdmin(
      config.DATABASE_ADMIN_URL,
      config.INITIAL_ADMIN_USER,
      {
        // Checked by the configuration with INITIAL_ADMIN_USER.
        entraTenantId: must(config.ENTRA_TENANT_ID, 'ENTRA_TENANT_ID'),
        clientId: must(config.ENTRA_CLIENT_ID, 'ENTRA_CLIENT_ID'),
      },
      config.DATABASE_SCHEMA,
    );
    if (outcome === 'created')
      log().info(
        { context: 'Start' },
        `Initial administrator ${maskEmail(config.INITIAL_ADMIN_USER)}: organisation and owner created`,
      );
    else if (outcome === 'ignored')
      log().warn(
        { context: 'Start' },
        'INITIAL_ADMIN_USER is ignored: the installation already has organisations (remove the setting)',
      );
  } else if (config.INITIAL_ADMIN_USER)
    log().warn(
      { context: 'Start' },
      'INITIAL_ADMIN_USER is ignored without DATABASE_ADMIN_URL: on a new installation, have the DBA run infra/sql/06-initial-admin.sql (until then Microsoft sign-in answers sso_not_configured)',
    );
  prepared = true;
  // The owner's connection is needed no more in this process (migrations and the first
  // administrator are done): it is forgotten before the application serves anyone.
  if (config.DATABASE_ADMIN_URL) {
    m.forgetOwnerConnection();
    log().info({ context: 'Start' }, 'Owner connection used for the migrations, then forgotten');
  }
}

/** The configuration, read once the start's checks are done; a wrong one stops the process. */
async function readConfig() {
  const m = await modules();
  let config;
  try {
    config = m.loadConfig();
  } catch (e) {
    throw new ConfigError(message(e));
  }
  if (!observed) {
    observed = true;
    (await import('./observability.js')).initObservability(config);
  }
  return config;
}

/**
 * Once the database is ready: this process serves (WEB_CONCURRENCY 1), or it forks the HTTP
 * workers and watches them, after checking the application's user here, once for all of them.
 */
async function serve(): Promise<void> {
  const c = await readConfig();
  if (c.WEB_CONCURRENCY <= 1) return listen();
  await refuseOwnerAsAppUser(c.DATABASE_URL, c.NODE_ENV === 'production');
  const { connectionBudget } = await import('./cluster/policy.js');
  const budget = connectionBudget(c, c.WEB_CONCURRENCY);
  log().info(
    { context: 'Start' },
    `${c.WEB_CONCURRENCY} HTTP workers: at most ${budget.total} database connections from this instance (${budget.perProcess} per worker: DB_POOL_MAX ${c.DB_POOL_MAX}${budget.jobs ? `, jobs ${budget.jobs}` : ''}, health 1); MAX_CONCURRENT_REQUESTS ${c.MAX_CONCURRENT_REQUESTS} and LIVE_STREAMS_MAX ${c.LIVE_STREAMS_MAX} per worker`,
  );
  if (!c.REDIS_URL)
    log().info(
      { context: 'Start' },
      'Without Redis the rate limits are counted in each worker (up to WEB_CONCURRENCY times looser); live notices pass between the workers, and the schedules run in worker 1',
    );
  const { runPrimary } = await import('./cluster/primary.js');
  runPrimary({
    workers: c.WEB_CONCURRENCY,
    shutdownTimeoutMs: c.SHUTDOWN_TIMEOUT_MS,
    stallMs: c.WORKER_STALL_MS,
    port: c.PORT,
  });
}

/**
 * Serves HTTP in this process. An HTTP worker of the multi-process mode (`worker`) skips the
 * check of the application's user, which its primary made; it stops on SIGTERM only (the primary
 * turns SIGINT into it).
 */
async function listen({ worker = false } = {}): Promise<void> {
  const m = await modules();
  const config = await readConfig();
  if (!worker) await refuseOwnerAsAppUser(config.DATABASE_URL, config.NODE_ENV === 'production');
  const { createApp } = await import('./app.js');
  const app = await createApp();
  // SIGTERM (restart, deploy, slot swap): the shutdown in common/shutdown.ts, cut short at the
  // timeout so the process never waits for the platform to kill it.
  if (!watched) {
    watched = true;
    (await import('./common/shutdown.js')).armShutdownWatchdog(
      config.SHUTDOWN_TIMEOUT_MS,
      undefined,
      worker ? ['SIGTERM'] : undefined,
    );
  }
  try {
    await app.listen(config.PORT);
  } catch (e) {
    // SINGLE_TENANT cannot tell which organisation to serve: a setting to change, not a wait.
    if (e instanceof Error && e.name === 'SingleTenantError') throw new ConfigError(e.message);
    throw e;
  }
  log().info({ context: 'Start' }, `WanSurvey ${m.VERSION} listening on port ${config.PORT}`);
  // The SQL Server certificate unchecked: whoever is between the app and the server could read
  // the passwords and the data (docs: infra/sql/02-migrate.md).
  if (
    config.NODE_ENV === 'production' &&
    [config.DATABASE_URL, config.DATABASE_READONLY_URL].some((u) =>
      /[?&]trustServerCertificate=true/i.test(u ?? ''),
    )
  )
    log().warn(
      { context: 'Start' },
      'A database URL has trustServerCertificate=true in production: the server certificate is not checked. Remove it (the connection stays encrypted and checked by default).',
    );
  if (config.NODE_ENV === 'production' && config.LOG_LEVEL === 'debug')
    log().warn(
      { context: 'Start' },
      'LOG_LEVEL=debug in production: every request, outside call and SQL statement is written. It is for short diagnoses: set it back to info (changing it restarts the app).',
    );
}

/**
 * The application's user must not be the database's owner: row-level security would not separate
 * the organisations, and nothing else would say so. Production refuses to start; elsewhere (a
 * developer's database run as sa) it is said in the log.
 */
async function refuseOwnerAsAppUser(url: string, production: boolean): Promise<void> {
  const { appUserRole, ownerAsAppUser } = await import('./setup/diagnose.js');
  const problem = ownerAsAppUser(await appUserRole(url));
  if (!problem) return;
  if (production) throw new ConfigError(`Invalid configuration:\n  ${problem}`);
  log().warn({ context: 'Start' }, problem);
}

await boot();
