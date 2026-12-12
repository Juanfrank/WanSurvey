import 'reflect-metadata';
import type { INestApplication } from '@nestjs/common';
import { HttpAdapterHost, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import { AppModule, type AppModuleOptions } from './app.module.js';
import { bodyParsers } from './common/body-limits.js';
import { SESSION_COOKIE } from './common/cookies.js';
import { webWorkerIndex } from './cluster/worker.js';
import { bareClientIp, healthAccess } from './common/health-access.js';
import { ipRateLimit } from './common/ip-limit.js';
import { loadShedding } from './common/load-shed.js';
import { compress, isApiPath, isLiveStream, serveWeb } from './common/web.js';
import { runWithTrace, traceOf } from './common/trace.js';
import { plainBodiesOnly } from './common/plain-body.js';
import { throttleStorage } from './common/throttle.js';
import { HttpShutdown, httpDrainMs } from './common/shutdown.js';
import { loadConfig } from './config.js';
import { telemetry } from './observability/app-insights.js';
import { ReportingFilter } from './observability/reporting-filter.js';
import { VERSION } from './version.js';
import { appLogger } from './common/nest-logger.js';

export async function createApp(opts: AppModuleOptions = {}): Promise<INestApplication> {
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(opts), {
    bufferLogs: true,
    // Bodies are read by bodyParsers below, each route within its own size, after the checks
    // that turn requests away unread.
    bodyParser: false,
    // At shutdown, once requests under way have finished (common/shutdown.ts), the connections
    // left (idle keep-alive, live streams) are destroyed so closing the server never hangs.
    forceCloseConnections: true,
  });
  // Paths as written: /HEALTH or /API/V1/… must not reach the routes while the middleware below,
  // which compares paths as written, lets them past (the /health address list, the API headers,
  // load shedding's priorities). Express reads the setting when it makes its router, which Nest's
  // adapter has already done (its first middleware): the router is told too, before any route.
  app.set('case sensitive routing', true);
  (
    app.getHttpAdapter().getInstance() as unknown as { router: { caseSensitive: boolean } }
  ).router.caseSensitive = true;
  app.useLogger(appLogger(app));
  const config = loadConfig();
  app.set('trust proxy', config.TRUST_PROXY_HOPS);
  // Graceful shutdown: before anything else, new requests are refused once closing, and those
  // under way are counted. Nest awaits `beforeClose` first of all, before any shutdown hook.
  const shutdown = new HttpShutdown(app.getHttpServer(), httpDrainMs(config.SHUTDOWN_TIMEOUT_MS));
  app.use(shutdown.middleware);
  const adapter = app.getHttpAdapter();
  const beforeClose = adapter.beforeClose?.bind(adapter);
  adapter.beforeClose = async () => {
    await beforeClose?.();
    await shutdown.close();
  };
  // Nest's `dispose`, after `beforeApplicationShutdown` has ended the live streams.
  // Typed `any` by Nest; Express's adapter returns a promise, or nothing when no server listens.
  const closeServer = adapter.close.bind(adapter) as () => Promise<unknown> | undefined;
  adapter.close = async () => {
    await shutdown.streamsEnded();
    return closeServer();
  };
  // Each request's id and trace (common/trace.ts), for everything after: its log lines, its
  // statements and its telemetry. A sample of the API's requests is reported to Application
  // Insights (failures always), when it is on; not /health, nor the live dashboard's streams,
  // open for as long as someone watches.
  app.use((req: Request, res: Response, next: NextFunction) => {
    const sampled =
      isApiPath(req.path) && req.path !== '/health' && !isLiveStream(req.method, req.path);
    const trace = traceOf(req, res, sampled ? telemetry.samplePercent : 0);
    if (telemetry.enabled) {
      const began = performance.now();
      res.on('finish', () => {
        telemetry.trackRequest({
          method: req.method,
          route: (req.route as { path?: string } | undefined)?.path ?? 'unmatched',
          status: res.statusCode,
          durationMs: performance.now() - began,
          trace,
        });
      });
    }
    runWithTrace(trace, next);
  });
  // Before anything reads the address (rate limits, API keys, sessions, the activity log).
  app.use(bareClientIp());
  app.use(healthAccess(config.HEALTH_ALLOWED_IPS));
  // Failures on the server's side go to the error reporting (Application Insights), when it is on.
  app.useGlobalFilters(new ReportingFilter(app.get(HttpAdapterHost).httpAdapter));
  // Keep-alive longer than the load balancer's idle timeout (and headers a little longer
  // still), so the balancer never sends a request down a connection the API just closed.
  // A whole request within HTTP_REQUEST_TIMEOUT_MS (below App Service's 230 s). Node counts both
  // from a request's first byte, not from the idle time before it, and ignores requestTimeout
  // when headersTimeout is longer: hence headers within the request's time.
  const server = app.getHttpServer();
  server.keepAliveTimeout = config.HTTP_KEEPALIVE_MS;
  server.requestTimeout = config.HTTP_REQUEST_TIMEOUT_MS;
  server.headersTimeout = Math.min(
    config.HTTP_KEEPALIVE_MS + 1_000,
    config.HTTP_REQUEST_TIMEOUT_MS,
  );
  app.use(compress());
  // The web app, when the API is its only server (App Service from a zip); before load
  // shedding, so the app shell always loads.
  if (config.WEB_DIST) serveWeb(app, config.WEB_DIST, config.NODE_ENV === 'production');
  app.disable('x-powered-by');
  app.use(cookieParser());
  const production = config.NODE_ENV === 'production';
  app.use((req: Request, res: Response, next: NextFunction) => {
    // The web app's files carry their own headers (common/web.ts).
    if (!isApiPath(req.path)) return next();
    // API responses are JSON only; a strict CSP and no sniffing are safe defaults.
    // The Swagger UI page (/docs) needs its own scripts and styles.
    if (!req.path.startsWith('/docs')) {
      res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // Answers carry personal data and export files: no browser or proxy keeps a copy (a shared
    // computer's cache, the back button after signing out). A handler that may be cached (logos,
    // QR images) sets its own Cache-Control afterwards, which replaces this one.
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    // The e-mail open pixel and click links are loaded from mail clients on other origins.
    if (!req.path.startsWith('/api/v1/t/'))
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'geolocation=(), camera=(), microphone=()');
    // Behind TLS in production (H4); browsers ignore it over plain HTTP anyway.
    if (production)
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    next();
  });
  // Before any body is read (and after the headers above, which refusals carry too): a flood
  // from one address, an overloaded process and compressed bodies are turned away unread; then
  // each route's body, within its size (common/body-limits.ts).
  app.use(ipRateLimit(config.RATE_LIMIT_PER_IP_TOTAL, throttleStorage(config.REDIS_URL)));
  app.use(loadShedding(config.MAX_CONCURRENT_REQUESTS));
  app.use(plainBodiesOnly());
  app.use(bodyParsers());
  // Microsoft's callback has the same address in every app (outside /api/v1).
  app.setGlobalPrefix('api/v1', { exclude: ['health', 'api/auth/entra/callback'] });
  // Exits once the shutdown is done (Pino flushes on exit); see common/shutdown.ts for the order.
  // An HTTP worker of the multi-process mode stops on SIGTERM only: its primary sends it, and
  // turns a Ctrl-C (which reaches every process of the terminal) into it.
  app.enableShutdownHooks(webWorkerIndex() === null ? [] : ['SIGTERM'], { useProcessExit: true });

  // The API's map (Swagger UI and the OpenAPI file) is for development: in production it would show
  // every route to anyone (the paths simply do not exist there).
  if (!production) setupDocs(app);
  return app;
}

function setupDocs(app: INestApplication): void {
  const doc = new DocumentBuilder()
    .setTitle('WanSurvey API')
    .setVersion(VERSION)
    .setDescription(
      'HTTP API v1: the paths start with /api/v1. The version above is the product version.',
    )
    .addCookieAuth(SESSION_COOKIE)
    .addApiKey({ type: 'apiKey', in: 'header', name: 'X-CSRF-Token' }, 'csrf')
    .build();
  SwaggerModule.setup('docs', app, () => SwaggerModule.createDocument(app, doc), {
    jsonDocumentUrl: 'docs/openapi.json',
  });
}
