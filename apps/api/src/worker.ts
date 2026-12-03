import 'reflect-metadata';
import { createServer } from 'node:http';
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { loadConfig, requireNodeEnv } from './config.js';
import { Engine } from './db/engine.js';
import { initObservability } from './observability.js';
import { appUserRole, ownerAsAppUser } from './setup/diagnose.js';
import { setupRequired } from './setup/setup.js';
import { log } from './common/log.js';
import { armShutdownWatchdog } from './common/shutdown.js';
import { appLogger } from './common/nest-logger.js';

/**
 * The background worker (M1): the API's services without HTTP, running the BullMQ jobs
 * (e-mail dispatch, stats, exports) and their schedules. Needs REDIS_URL.
 */
// Production must say so (Secure cookies, HSTS, the production checks): no default.
requireNodeEnv();
if (setupRequired()) {
  // The installation wizard (on the API) comes first: nothing to do until DATABASE_URL is set, and
  // exiting would only make the host restart this process in a loop.
  log().info(
    { context: 'Worker' },
    'The worker is waiting for the installation: DATABASE_URL is not set',
  );
  await new Promise<never>(() => setInterval(() => undefined, 1 << 30));
}
const config = loadConfig();
if (!config.REDIS_URL) {
  log().error({ context: 'Worker' }, 'The worker needs REDIS_URL');
  process.exit(1);
}
// As the API does: never as the database's owner (row-level security would not apply to it).
// A database not reachable yet is not this check's concern: the jobs wait for it as before.
const ownerProblem = await appUserRole(config.DATABASE_URL).then(ownerAsAppUser, () => null);
if (ownerProblem && config.NODE_ENV === 'production') {
  log().error({ context: 'Worker' }, `Invalid configuration: ${ownerProblem}`);
  process.exit(1);
} else if (ownerProblem) log().warn({ context: 'Worker' }, ownerProblem);
initObservability(config, 'worker');
const app = await NestFactory.createApplicationContext(AppModule.register({ role: 'worker' }), {
  bufferLogs: true,
});
app.useLogger(appLogger(app));
// On SIGTERM: no new jobs, those running finish (up to 80 % of SHUTDOWN_TIMEOUT_MS), then Redis
// and the database pool close (ShutdownSequence); the watchdog exits at the timeout regardless.
app.enableShutdownHooks([], { useProcessExit: true });
armShutdownWatchdog(config.SHUTDOWN_TIMEOUT_MS);
try {
  await app.init();
} catch (e) {
  // SINGLE_TENANT cannot tell which organisation to serve: a setting to change, not a wait.
  if (e instanceof Error && e.name === 'SingleTenantError') {
    log().error({ context: 'Worker' }, `Invalid configuration: ${e.message}`);
    await app.close().catch(() => undefined);
    process.exit(1);
  }
  throw e;
}

// Health for hosts that expect every container to answer HTTP (Azure App Service).
if (config.WORKER_HEALTH_PORT) {
  const database = app.get(Engine);
  const server = createServer((req, res) => {
    if (req.url !== '/health') {
      res.writeHead(404).end();
      return;
    }
    void database
      .probe()
      .then((ok) =>
        ok
          ? res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"ok"}')
          : res.writeHead(503, { 'content-type': 'application/json' }).end('{"status":"db"}'),
      );
  });
  server.listen(config.WORKER_HEALTH_PORT);
  process.once('SIGTERM', () => server.close());
}
