import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { bodyParsers } from '../common/body-limits.js';
import { plainBodiesOnly } from '../common/plain-body.js';
import { compress, isApiPath, serveWeb } from '../common/web.js';
import { VERSION } from '../version.js';
import type { Diagnosis } from './diagnose.js';
import { SetupModule } from './setup.js';
import { setupState } from './state.js';
import { log, NestLog } from '../common/log.js';

/**
 * The API without a database: only the installation wizard. Any other API path answers 428
 * SETUP_REQUIRED, which the web app turns into the wizard. Set DATABASE_URL (and the rest) and
 * restart to leave this mode.
 */
export async function startSetup(
  env: NodeJS.ProcessEnv = process.env,
  hooks?: {
    /** Looks at the installation: the diagnosis, after doing what it can (the migrations, with the owner). */
    probe: () => Promise<Diagnosis>;
    /** Starts the application once the database is ready (the wizard has closed its server). */
    onReady: () => Promise<void>;
  },
): Promise<void> {
  const app = await NestFactory.create<NestExpressApplication>(SetupModule, {
    logger: new NestLog(),
    // The same body parsers as the application's (sizes and depth by route), not Nest's.
    bodyParser: false,
  });
  app.disable('x-powered-by');
  app.use(compress());
  if (env.WEB_DIST) serveWeb(app, env.WEB_DIST, env.NODE_ENV === 'production');
  app.use(plainBodiesOnly());
  app.use(bodyParsers());
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!isApiPath(req.path)) return next();
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.setGlobalPrefix('api/v1', { exclude: ['health'] });
  // Before the 404: what the wizard does not answer is "install first".
  app.use((req: Request, res: Response, next: NextFunction) => {
    if (!req.path.startsWith('/api/') || req.path.startsWith('/api/v1/setup/')) return next();
    res.status(428).json({
      code: 'SETUP_REQUIRED',
      message: 'The installation is not finished: set the database settings (/setup).',
    });
  });
  const port = Number(env.PORT) || 3000;
  const url = env.DATABASE_URL?.trim();
  setupState.mode = url ? 'not-ready' : 'missing';
  setupState.diagnosis = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let busy: Promise<Diagnosis> | null = null;
  let leaving = false;
  if (url && hooks) {
    // Once, whichever check sees the database ready first (another may be waiting meanwhile).
    const leave = () => {
      if (leaving) return;
      leaving = true;
      clearInterval(timer);
      // After the answer has gone out: the server closes and the application takes its port.
      setTimeout(() => {
        void app
          .close()
          .then(hooks.onReady)
          .catch((e: unknown) => {
            log().error(
              { context: 'Start' },
              `The application could not start: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`,
            );
            process.exit(1);
          });
      }, 1_500);
    };
    const check = async () => {
      if (leaving) return setupState.diagnosis;
      busy ??= hooks
        .probe()
        .then((d) => {
          setupState.diagnosis = d;
          return d;
        })
        .finally(() => {
          busy = null;
        });
      const d = await busy;
      if (d.ready) leave();
      return d;
    };
    // POST /setup/check answers anyone (there are no accounts yet), and each look signs in as the
    // owner and may run the migrations: one looks at most every ten seconds; a request in between
    // gets the last answer (or waits for the look already under way).
    const { look, asked } = throttledCheck(check, () => setupState.diagnosis);
    setupState.check = asked;
    timer = setInterval(() => void look().catch(() => undefined), CHECK_INTERVAL_MS);
    void look().catch(() => undefined);
  }
  await app.listen(port);
  log().info(
    { context: 'Setup' },
    url
      ? `WanSurvey ${VERSION}: the database is not ready; installation wizard on port ${port} (the application starts by itself when it is)`
      : `WanSurvey ${VERSION}: installation wizard on port ${port} (DATABASE_URL is not set)`,
  );
}

/** How often the wizard's "look again" may really look (the timer looks at this pace too). */
export const CHECK_INTERVAL_MS = 10_000;

/**
 * `look` always looks (the timer); `asked` (a request) looks only when nothing has looked in the
 * last `interval` ms, and otherwise answers the last diagnosis as it is. A look under way is shared
 * (the caller's `check` coalesces).
 */
export function throttledCheck(
  check: () => Promise<Diagnosis | null>,
  last: () => Diagnosis | null,
  interval = CHECK_INTERVAL_MS,
  now: () => number = Date.now,
) {
  let started = -Infinity;
  const look = () => {
    started = now();
    return check();
  };
  const asked = () => {
    const current = last();
    if (current && now() - started < interval) return Promise.resolve(current);
    return look();
  };
  return { look, asked };
}
