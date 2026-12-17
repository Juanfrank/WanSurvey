import { isIP } from 'node:net';
import { availableParallelism } from 'node:os';
import { z } from 'zod';
import { parseWebConcurrency, WEB_CONCURRENCY_MAX } from './cluster/policy.js';
import { parseLogLevel } from './common/log.js';
import { UUID_RE } from './common/uuid.js';

/** An optional setting; empty counts as not set (App Service keeps empty settings). */
const optionalText = (max: number) =>
  z.preprocess((v) => (v === '' ? undefined : v), z.string().min(1).max(max).optional());

/** An optional GUID, such as Entra's ids (a typo would only fail at the first sign-in). */
const optionalGuid = (message: string) =>
  z.preprocess((v) => (v === '' ? undefined : v), z.string().regex(UUID_RE, message).optional());

/** A field encryption key: 32 random bytes in base64, with a message that says how to make one. */
const key32 = (prefix: string) => (v: string, ctx: z.RefinementCtx) => {
  const bytes = Buffer.from(v.trim(), 'base64').length;
  if (bytes !== 32)
    ctx.addIssue({
      code: 'custom',
      // Not 32 characters: 32 random bytes written in base64 (44 characters, ending in "=").
      message: `${prefix}Must be 32 random bytes written in base64: 44 characters ending in "=" (this one is ${v.length} characters, ${bytes} bytes). Generate one with: openssl rand -base64 32  (or: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"). Keep it: data encrypted with it cannot be read with another.`,
    });
};

/**
 * Names that changed so that the same concept has the same name in every app. An old name in
 * the environment stops the app and says which name replaces it: a deployment not renamed would
 * otherwise start with the setting silently missing (no Microsoft sign-in, local files).
 */
export const RENAMED_VARIABLES: Record<string, string> = {
  PUBLIC_WEB_URL: 'PUBLIC_URL',
  APP_ENCRYPTION_KEY: 'ENCRYPTION_KEY',
  EXPORT_DIR: 'DATA_DIR',
  EXPORT_BLOB_CONTAINER: 'AZURE_STORAGE_CONTAINER',
  // EXPORT_BLOB_URL (https://<account>.blob.core.windows.net/<container>) is split in two.
  EXPORT_BLOB_URL: 'AZURE_STORAGE_ACCOUNT_NAME and AZURE_STORAGE_CONTAINER',
  // The organisation is found from the e-mail's domain: nothing replaces these.
  SSO_DEFAULT_ORG: 'nothing (the organisation is found from the e-mail domain; docs/sso-entra.md)',
  ENTRA_ENFORCE: 'nothing (each organisation requires Microsoft in its own settings)',
  PASSWORD_LOGIN: 'LOCAL_LOGIN_ENABLED (on only with NODE_ENV=development)',
  SHUTDOWN_TIMEOUT_MS: 'SHUTDOWN_GRACE_MS',
  APP_BUILD: 'BUILD_ID',
  DB_STATEMENT_TIMEOUT_MS: 'DB_REQUEST_TIMEOUT_MS',
  DB_WORKER_STATEMENT_TIMEOUT_MS: 'DB_WORKER_REQUEST_TIMEOUT_MS',
};

/** Settings that are secrets, and what a placeholder looks like. */
const SECRET_SETTINGS = new Set([
  'ENCRYPTION_KEY',
  'ENCRYPTION_KEY_PREVIOUS',
  'ENCRYPTION_INDEX_KEY',
  'ENTRA_CLIENT_SECRET',
  'MAIL_WEBHOOK_SECRET',
  'SMTP_URL',
  'SMS_CONNECTION_STRING',
  'VAPID_PRIVATE_KEY',
  'SMS_WEBHOOK_SECRET',
  'DATABASE_URL',
  'DATABASE_ADMIN_URL',
  'DATABASE_READONLY_URL',
  'APPLICATIONINSIGHTS_CONNECTION_STRING',
  // A Redis password, and the storage account's key, travel inside these.
  'REDIS_URL',
  'AZURE_STORAGE_CONNECTION_STRING',
]);
/**
 * The example values of this repository, which anyone can read: placeholders, and the passwords of
 * apps/api/.env.example and docker-compose.yml (`Wansurvey_Dev1!`, `Wansurvey-App1!`).
 */
const EXAMPLE_SECRET = /(^|[:/@=])(dev-|change-me|admin1234)|change-me|Wansurvey[-_](Dev|App)1/i;

/** The placeholders of appconfig/*.template.json: `<REQUIRED …>`, `<OPTIONAL …>`, `<CONDITIONAL …>`. */
const TEMPLATE = /^<(REQUIRED|OPTIONAL|CONDITIONAL)\b[\s\S]*>$/;

export const SSO_CALLBACK_PATH = '/api/auth/entra/callback';

/**
 * Who may call /health: IP addresses and CIDR ranges, comma-separated ("10.0.0.0/8,::1").
 * Empty: everyone.
 */
const ipList = z
  .string()
  .default('')
  .transform((v) =>
    v
      .split(',')
      .map((e) => e.trim())
      .filter(Boolean),
  )
  .superRefine((list, ctx) => {
    for (const entry of list) {
      const [addr, bits, extra] = entry.split('/');
      const family = isIP(addr ?? '');
      const max = family === 4 ? 32 : 128;
      const ok =
        family !== 0 &&
        extra === undefined &&
        (bits === undefined || (/^\d{1,3}$/.test(bits) && Number(bits) <= max));
      if (!ok)
        ctx.addIssue({ code: 'custom', message: `Not an IP address or CIDR range: ${entry}` });
    }
  });

export const NODE_ENV_MESSAGE =
  'must be set: production on a real installation (Secure cookies, HSTS, the production checks); development or test on a developer machine';

/**
 * Stops the start unless NODE_ENV is one of the three values: read before anything else (the
 * installation wizard runs before the rest of the configuration is read).
 */
export function requireNodeEnv(env: NodeJS.ProcessEnv = process.env): void {
  if (!['development', 'test', 'production'].includes(env.NODE_ENV ?? ''))
    throw new Error(`Invalid configuration:\n  NODE_ENV: ${NODE_ENV_MESSAGE}`);
}

/** MAX_CONCURRENT_REQUESTS when not set: this many per connection of the API's pool. */
export const REQUESTS_PER_CONNECTION = 5;

const Env = z.object({
  /**
   * Required, no default: a missing one used to mean development, so an App Service without it
   * ran with cookies not marked Secure, no HSTS and the production refusals off.
   */
  NODE_ENV: z.enum(['development', 'test', 'production'], {
    error: NODE_ENV_MESSAGE,
  }),
  PORT: z.coerce.number().int().default(3000),
  /** `mssql://…` as the restricted application user (the security policy applies to it). */
  DATABASE_URL: z.string().url(),
  /** `mssql://…` as the database owner, used only for migrations and seeding. */
  DATABASE_ADMIN_URL: z.string().url().optional(),
  /**
   * The schema of the application's tables, procedures and views (default `dbo`). The application
   * itself names none: its database user has this schema as its default, which the migrations set,
   * so choose it before the first migration and keep it.
   */
  DATABASE_SCHEMA: z
    .string()
    .regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/, 'Letters, digits and underscores')
    .default('dbo'),
  /**
   * `mssql://…` for a read-only user of the analysis model (schema `bi`): the migrations make it, with
   * the name and password given here, and it sees nothing else. Optional.
   */
  DATABASE_READONLY_URL: z.string().url().optional(),
  /**
   * 'false': the DBA makes the SQL users (any kind: from a server login, or contained) and the
   * migrations only make the schema and the tables and grant the permissions to them. The users
   * must exist, with the application's schema as default schema; their passwords are not needed
   * here (the URL of the application still has the name), and the owner needs no server
   * permission. No login, user or server setting is created or changed. Default 'true': the
   * migrations make them: a server login and its user on SQL Server and Managed Instance (the owner
   * needs ALTER ANY LOGIN), a contained user on Azure SQL Database (02-migrate.md).
   */
  DATABASE_MANAGE_USERS: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  /**
   * Database connections per process (API, worker). Size them so that, over every instance of
   * both, they stay under what the database allows (Azure SQL: the limit of the service tier).
   */
  DB_POOL_MAX: z.coerce.number().int().min(1).max(200).default(10),
  DB_WORKER_POOL_MAX: z.coerce.number().int().min(1).max(200).default(5),
  /** A request's statement and lock waits are cut after these (ms); jobs get a longer time. */
  DB_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(0).default(30_000),
  DB_WORKER_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(0).default(600_000),
  DB_LOCK_TIMEOUT_MS: z.coerce.number().int().min(0).default(5_000),
  /**
   * Requests handled at once per API process; beyond it the API answers 503 with Retry-After
   * instead of queueing without limit (load shedding). 0 turns it off. Not set: five per database
   * connection (5 × DB_POOL_MAX; 50 with the default pool), as more would only queue for a
   * connection (docs/operations.md, "Pool size and concurrency").
   */
  MAX_CONCURRENT_REQUESTS: z.coerce
    .number()
    .int()
    .min(0)
    .default(REQUESTS_PER_CONNECTION * 10),
  /**
   * HTTP processes of one API instance (`node:cluster`), sharing its port: a whole number, or
   * `auto` for one per core the process may use. Default 1: one process, as before. With more,
   * the first process migrates and then only watches the others, which serve; every setting
   * "per process" (the pools, MAX_CONCURRENT_REQUESTS, the live stream limits, and without Redis
   * the rate limits) counts per worker (docs/concurrency.md, "Several processes on one instance").
   */
  WEB_CONCURRENCY: z
    .string()
    .optional()
    .transform((v, ctx) => {
      const n = parseWebConcurrency(v, availableParallelism());
      if (n !== null) return n;
      ctx.addIssue({
        code: 'custom',
        message: `a whole number from 1 to ${WEB_CONCURRENCY_MAX}, or auto (one per core)`,
      });
      return z.NEVER;
    }),
  /**
   * With WEB_CONCURRENCY above 1: a worker that gives no sign of life for longer than this (ms;
   * its event loop stuck, or the process stopped) is killed by the primary and started again.
   * 0: never. Each worker says it runs four times within it, at most every 5 s.
   */
  WORKER_STALL_MS: z.coerce
    .number()
    .int()
    .min(0)
    .max(3_600_000)
    .refine((v) => v === 0 || v >= 2_000, { message: '0 (never), or at least 2000' })
    .default(60_000),
  /**
   * HTTP keep-alive (ms): longer than the load balancer's idle timeout in front of the API, so
   * the balancer never reuses a connection the API has just closed (sporadic 502s).
   */
  HTTP_KEEPALIVE_MS: z.coerce.number().int().min(1000).default(65_000),
  /**
   * Longest time (ms) to receive a whole request, headers and body: a client that sends slower is
   * answered 408. Node's own 300 s by default, as large uploads of scanned forms (100 MB) reach the
   * API at the client's speed; 200 s on App Service, so the API lets go of a request before the
   * front end gives up on it at 230 s (Node checks every 30 s). Does not limit the time to answer.
   */
  HTTP_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(10_000).default(300_000),
  /**
   * Live dashboard streams (Server-Sent Events) open at once in one API process: per person, and
   * in all. Past either, 429 `TOO_MANY_STREAMS`. Each stream also ends after 25-30 minutes and the
   * browser opens it again (docs/concurrency.md).
   */
  LIVE_STREAMS_PER_USER: z.coerce.number().int().min(1).max(1000).default(5),
  LIVE_STREAMS_MAX: z.coerce.number().int().min(1).max(100_000).default(500),
  /**
   * Graceful shutdown (ms): on SIGTERM the process stops taking requests, lets those under way
   * finish (up to 40 % of this), then the inline jobs (up to 40 %; the worker's jobs up to 80 %),
   * then closes its database pool and Redis. Past this it exits anyway. Keep it below App
   * Service's WEBSITES_CONTAINER_STOP_TIME_LIMIT, after which the platform kills the process.
   */
  SHUTDOWN_GRACE_MS: z.coerce.number().int().min(1000).max(600_000).default(25_000),
  /**
   * 32-byte key (base64) for field-level encryption: secrets such as TOTP seeds, personal sample
   * fields and contacts. New values are sealed with it.
   */
  ENCRYPTION_KEY: z.string().superRefine(key32('')),
  /**
   * The keys ENCRYPTION_KEY replaced, comma-separated, during a rotation: they only open values
   * the `crypto.rekey` job has not moved to the current key yet (docs/operations.md).
   */
  ENCRYPTION_KEY_PREVIOUS: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z
      .string()
      .optional()
      .superRefine((v, ctx) => {
        if (v === undefined) return;
        v.split(',').forEach((k, i) => key32(`key ${i + 1}: `)(k.trim(), ctx));
      })
      .transform((v) =>
        v
          ? v
              .split(',')
              .map((k) => k.trim())
              .filter(Boolean)
          : [],
      ),
  ),
  /**
   * The root of the keyed hashes (lookup and search indexes, PAPI page codes, the signed ids of
   * e-mail links), which must stay the same when ENCRYPTION_KEY rotates. Without it,
   * ENCRYPTION_KEY is the root: set this to the original ENCRYPTION_KEY before the first rotation.
   */
  ENCRYPTION_INDEX_KEY: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.string().superRefine(key32('')).optional(),
  ),
  /**
   * The app's public address: links in e-mails and the Microsoft redirect URI
   * ({PUBLIC_URL}/api/auth/entra/callback). The API answers /api on this same address:
   * itself from the zip, through Vite's proxy in development.
   */
  // Without the final slash: addresses are made as PUBLIC_URL + '/path' (no "//" in them).
  PUBLIC_URL: z
    .string()
    .url()
    .default('http://localhost:5173')
    .transform((v) => v.replace(/\/+$/, '')),
  /**
   * The organisation that runs this installation, for the About and Privacy pages: who answers
   * for the personal data (the controller) and where people write about it. Left out, the pages
   * say the installation's administrator holds them.
   * Default of a setting editable in the app (Ajustes de la instalación).
   */
  ORG_NAME: z.string().max(200).optional(),
  /** Default of a setting editable in the app (Ajustes de la instalación). */
  PRIVACY_CONTACT: z.string().max(200).optional(),
  /** The build this installation runs (a commit or pipeline id), shown to signed-in people only. */
  BUILD_ID: z.string().trim().max(100).optional(),
  /**
   * Who holds the rights over the application (titular), shown on the About page.
   * Default of a setting editable in the app (Ajustes de la instalación).
   */
  APP_HOLDER: z.string().trim().max(200).optional(),
  /** Microsoft identity platform host; overridable for tests or sovereign clouds. */
  ENTRA_AUTHORITY_HOST: z.string().url().default('https://login.microsoftonline.com'),
  /**
   * Sign-in with e-mail and password (local accounts): on only with BOTH LOCAL_LOGIN_ENABLED=true
   * and NODE_ENV=development (or test, the automated tests'); 'true' with NODE_ENV=production
   * stops the start. Off, only Microsoft (Entra ID) is used: the sign-in page shows the Microsoft
   * button alone, the password and two-step endpoints refuse, and nothing about passwords or the
   * app's two-step verification is shown.
   */
  LOCAL_LOGIN_ENABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /**
   * Two-step verification (TOTP) for every account that signs in with a password ('true', the
   * default). Microsoft sign-in never asks for it: the directory applies its own MFA. 'false'
   * relaxes it to owners and administrators, for development, demos and tests only: refused
   * when NODE_ENV=production.
   */
  PASSWORD_2FA_REQUIRED: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  /**
   * Whether organisations may create the account (no role) of whoever first signs in with Microsoft
   * from their domains. Each organisation chooses on its own Organisation page (default: yes);
   * 'false' here forbids it for all of them: only people already added or invited get in, anyone
   * else is refused with `not_provisioned`.
   */
  ENTRA_AUTO_PROVISION: z
    .enum(['true', 'false'])
    .default('true')
    .transform((v) => v === 'true'),
  /**
   * The deployment's Microsoft directory (App Service settings), used by every organisation
   * that turns Microsoft sign-in on instead of a directory of its own: the organisation is found
   * from the e-mail's domain. ENTRA_CLIENT_SECRET is the secret itself or a Key Vault reference
   * (`@Microsoft.KeyVault(SecretUri=...)`, resolved by App Service, or by the app elsewhere).
   */
  ENTRA_TENANT_ID: optionalGuid('Directory (tenant) ID, a GUID'),
  ENTRA_CLIENT_ID: optionalGuid('Application (client) ID, a GUID'),
  ENTRA_CLIENT_SECRET: optionalText(500),
  /**
   * The redirect URI registered in the Entra app, exactly: {public address}/api/auth/entra/callback
   * (the same path in every app). Without the deployment's Microsoft sign-in, organisations'
   * own directories use PUBLIC_URL + that path.
   */
  ENTRA_REDIRECT_URI: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z
      .string()
      .url()
      .refine((v) => v.endsWith(SSO_CALLBACK_PATH), `Must end with ${SSO_CALLBACK_PATH}`)
      .refine(
        (v) => v.startsWith('https://') || /^http:\/\/(localhost|127\.0\.0\.1)[:/]/.test(v),
        'Must be https (http only for localhost)',
      )
      .optional(),
  ),
  /**
   * E-mail domains, comma-separated, whose people may sign in through ENTRA_TENANT_ID (each
   * organisation lists its own as well; both must hold). Empty: the organisations' domains alone.
   */
  ENTRA_ALLOWED_DOMAINS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((d) => d.trim().toLowerCase())
        .filter(Boolean),
    ),
  /**
   * The user principal name (UPN, as in Microsoft Entra ID) of the first administrator: on a new
   * installation with no organisation, one is created from the UPN's domain with that person as
   * its owner, and their first Microsoft sign-in activates the account (no password). It needs the
   * deployment's directory (ENTRA_*). See db/initial-admin.ts.
   */
  INITIAL_ADMIN_USER: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/, 'A user principal name, such as ana@agency.org')
      .optional(),
  ),
  /**
   * 'true': the installation serves one organisation (single-tenant). What exists only because
   * there may be several is hidden and refused: choosing or switching the organisation (those
   * routes answer 404), the organisation in the sign-in and the Microsoft start (always the one),
   * and the "Installation" block of the Organisation page (its settings join the organisation's).
   * With no organisation yet, the first is made as always (INITIAL_ADMIN_USER or the seed). With
   * several, one is served (SINGLE_TENANT_ORG, or the oldest) and every other is closed: sign-in,
   * sessions, keys, public links and the worker's jobs (docs/single-tenant.md). Default 'false'.
   */
  SINGLE_TENANT: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  /**
   * With SINGLE_TENANT=true and several organisations in the database: the one served, by slug or
   * id. Unset: the oldest (by creation), with a warning at the start. One the database does not
   * have stops the start. Ignored without SINGLE_TENANT.
   */
  SINGLE_TENANT_ORG: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z.string().trim().toLowerCase().max(450).optional(),
  ),
  /** Default of a setting editable in the app (Ajustes de la instalación). */
  SESSION_IDLE_MINUTES: z.coerce.number().int().positive().default(60),
  /** Default of a setting editable in the app (Ajustes de la instalación). */
  SESSION_ABSOLUTE_HOURS: z.coerce.number().int().positive().default(12),
  /**
   * How recent, in minutes, the person's last sign-in in the session must be for the sensitive
   * actions (`RequireRecentAuth`: the sign-in settings, API keys, webhooks, roles, exports with
   * personal data); older, the API answers 403 `REAUTH_REQUIRED` and the web app asks them to
   * sign in again.
   * Default of a setting editable in the app (Ajustes de la instalación).
   */
  REAUTH_MAX_AGE_MINUTES: z.coerce.number().int().min(1).max(1440).default(10),
  /**
   * Days the app may open with no connection on a device since its person last signed in
   * there with the server reachable (offline interviewing, security audit M10). After that
   * the device asks for a sign-in again; what it keeps waits, encrypted, until then.
   * Default of a setting editable in the app (Ajustes de la instalación).
   */
  OFFLINE_SIGNIN_DAYS: z.coerce.number().int().min(1).max(90).default(14),
  LOGIN_RATE_LIMIT: z.coerce.number().int().positive().default(10),
  /**
   * Failed passwords or codes in a row that lock an account, from any address; 0: never.
   * Default of a setting editable in the app (Ajustes de la instalación).
   */
  LOGIN_LOCK_AFTER: z.coerce.number().int().min(0).default(10),
  /** Default of a setting editable in the app (Ajustes de la instalación). */
  LOGIN_LOCK_MINUTES: z.coerce.number().int().positive().default(15),
  /**
   * Requests per minute from one IP address (IPv6: its /64) to EACH route, counted per route: a
   * ceiling against floods of one route. A field office behind one address shares it, so it is
   * well above one person's needs. The ceiling over all routes together is
   * `RATE_LIMIT_PER_IP_TOTAL`.
   */
  RATE_LIMIT_PER_IP: z.coerce.number().int().positive().default(5000),
  /**
   * Requests per minute from one IP address (IPv6: its /64) over all routes together, counted
   * before the body is read; beyond it 429 with Retry-After. A field office behind one address
   * shares it. 0 turns it off.
   */
  RATE_LIMIT_PER_IP_TOTAL: z.coerce.number().int().min(0).default(1200),
  /**
   * Failed authentications per minute from one IP address (IPv6: its /64): session cookies that
   * open no session and refused API keys. Past it, 429 `TOO_MANY_REQUESTS` before the database
   * is asked; sessions and keys accepted lately (on any instance, with Redis) go on. 0 turns
   * it off.
   */
  AUTH_FAILURES_PER_IP: z.coerce.number().int().min(0).default(60),
  /**
   * New interviews one open link starts per UTC day, whoever asks: each start keeps an
   * invitation, so many addresses together stop there (on top of 20 a minute per address).
   * Default (and ceiling) of a setting editable in the app (Ajustes de la instalación).
   */
  OPEN_LINK_DAILY_STARTS: z.coerce.number().int().positive().default(5000),
  /** Exports one signed-in session may request per minute (429 beyond it). */
  EXPORT_RATE_LIMIT: z.coerce.number().int().positive().default(5),
  /**
   * Sample import limits.
   * Default (and ceiling) of a setting editable in the app (Ajustes de la instalación).
   */
  IMPORT_MAX_MB: z.coerce.number().positive().default(20),
  /** Default (and ceiling) of a setting editable in the app (Ajustes de la instalación). */
  IMPORT_MAX_ROWS: z.coerce.number().int().positive().default(200_000),
  /** Geocoding of case addresses: off unless set; addresses are sent to the service. */
  GEOCODER: z.enum(['none', 'nominatim']).default('none'),
  GEOCODER_URL: z.string().url().default('https://nominatim.openstreetmap.org'),
  /**
   * Contact e-mail sent to Nominatim, as its usage policy requires.
   * Default of a setting editable in the app (Ajustes de la instalación).
   */
  GEOCODER_EMAIL: z.string().email().optional(),
  /**
   * Addresses geocoded per request at most.
   * Default (and ceiling) of a setting editable in the app (Ajustes de la instalación).
   */
  GEOCODE_MAX: z.coerce.number().int().positive().default(5000),
  /** How e-mail leaves: logged, written as files (development, tests), or SMTP. */
  MAILER: z.enum(['console', 'file', 'smtp']).default('console'),
  /** Folder for MAILER=file (one JSON file per message). */
  MAIL_OUTBOX_DIR: z.string().optional(),
  /** SMTP server, e.g. smtps://user:pass@smtp.example.org:465 (MAILER=smtp). */
  SMTP_URL: z.string().optional(),
  /** Default of a setting editable in the app (Ajustes de la instalación). */
  MAIL_FROM: z.string().default('WanSurvey <encuestas@localhost>'),
  /** Shared secret the mail provider sends in `x-webhook-secret` with delivery events. */
  MAIL_WEBHOOK_SECRET: z.string().min(16).optional(),
  /**
   * Lets webhooks go to http addresses and private networks (tests, local development). Never in
   * production: it would let an organisation make the server call its own network.
   */
  WEBHOOK_ALLOW_PRIVATE_URLS: z.enum(['true', 'false']).default('false'),
  /** Web notifications (Web Push): the VAPID key pair (`npm run vapid` makes one) and a contact. */
  VAPID_PUBLIC_KEY: z.string().min(80).max(100).optional(),
  VAPID_PRIVATE_KEY: z.string().min(40).max(60).optional(),
  /**
   * mailto: or https: address of whoever runs the service, shown to the push services.
   * Default of a setting editable in the app (Ajustes de la instalación).
   */
  VAPID_SUBJECT: z.string().max(200).optional(),
  /** How SMS leaves: logged, written as files (development), or Azure Communication Services. */
  SMS_PROVIDER: z.enum(['console', 'file', 'acs']).default('console'),
  /** Folder for SMS_PROVIDER=file (one JSON file per message). */
  SMS_OUTBOX_DIR: z.string().optional(),
  /** Azure Communication Services: endpoint=https://….communication.azure.com/;accesskey=… */
  SMS_CONNECTION_STRING: z.string().optional(),
  /**
   * Sender number or short code the provider resource owns (SMS_PROVIDER=acs).
   * Default of a setting editable in the app (Ajustes de la instalación).
   */
  SMS_FROM: z.string().optional(),
  /**
   * Price of one message segment, in the organisation's money, for the cost shown before sending.
   * Default of a setting editable in the app (Ajustes de la instalación).
   */
  SMS_PRICE_PER_SEGMENT: z.coerce.number().min(0).default(0),
  /**
   * A wave to more recipients than this asks for a second confirmation before it is sent.
   * Default of a setting editable in the app (Ajustes de la instalación).
   */
  SMS_CONFIRM_ABOVE: z.coerce.number().int().min(0).default(500),
  /** Shared secret the SMS provider sends in `x-webhook-secret` with replies (STOP). */
  SMS_WEBHOOK_SECRET: z.string().min(16).optional(),
  /** Base of respondent links; the web app by default. */
  PUBLIC_SURVEY_URL: z
    .string()
    .url()
    .transform((v) => v.replace(/\/+$/, ''))
    .optional(),
  /**
   * Redis for background jobs and live updates (M1, M2). Without it, jobs run inside the API
   * process (development and tests); production sets it and runs `node dist/worker.js` too.
   */
  REDIS_URL: z.string().url().optional(),
  /**
   * The worker answers `GET /health` on this port when set: hosts such as Azure App Service
   * restart a container that does not answer HTTP.
   */
  WORKER_HEALTH_PORT: z.coerce.number().int().positive().optional(),
  /** IPs and CIDR ranges allowed to call /health (404 for the rest); empty: everyone. */
  HEALTH_ALLOWED_IPS: ipList,
  /**
   * Proxies in front of the API (load balancer, nginx, App Service's front end…), for the client
   * address: one per proxy that adds to X-Forwarded-For (docs/operations.md, "Proxies and
   * timeouts"). Too few and every user counts as the nearest proxy; too many and a client can
   * write its own address.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(1),
  /**
   * Jobs a worker process runs at once: light ones (e-mail, figures, privacy) and heavy ones
   * (exports, which hold a file in memory). Keep the sum within DB_WORKER_POOL_MAX.
   */
  JOB_CONCURRENCY: z.coerce.number().int().min(1).max(50).default(4),
  HEAVY_JOB_CONCURRENCY: z.coerce.number().int().min(1).max(10).default(1),
  /** Without Redis: the wait before a failed job's second try (doubled for the third). */
  JOB_RETRY_MS: z.coerce.number().int().min(0).default(2000),
  /**
   * When the worker refreshes the analysis model (the bi_ tables and views), as cron in UTC (every 6 hours;
   * nothing runs when no data changed); 'off' never.
   */
  BI_REFRESH_CRON: z.string().trim().min(1).default('40 */6 * * *'),
  /**
   * E-mails (comma-separated) of the people who run a multi-organisation installation: only they
   * (with the right to manage their organisation) change the analysis model's refresh frequency
   * in the application, or refresh it now, since that setting spans every organisation. Empty:
   * nobody does from the application, and BI_REFRESH_CRON rules. Ignored with SINGLE_TENANT=true,
   * where whoever manages the organisation does.
   */
  INSTALLATION_OPERATORS: z
    .string()
    .default('')
    .transform((v) =>
      v
        .split(',')
        .map((e) => e.trim().toLowerCase())
        .filter(Boolean),
    ),
  /**
   * Days an export's file is kept before it is deleted (the request stays, as expired); 0 keeps them.
   * Default of a setting editable in the app (Ajustes de la instalación).
   */
  EXPORT_RETENTION_DAYS: z.coerce.number().int().min(0).default(7),
  /**
   * The built web app (apps/web/dist), served by the API itself when set: where nothing else
   * serves it (App Service from a zip, without nginx).
   */
  WEB_DIST: optionalText(1000),
  /**
   * Memory, in MB, the analysis cache (toplines, crosstabs, summaries and share links) may hold
   * in each API process: least recently used datasets go first. 0 keeps nothing (every request
   * reads the data again). A dataset larger than this is still computed, just not kept.
   */
  ANALYSIS_CACHE_MB: z.coerce.number().int().min(0).max(65_536).default(256),
  /** Largest export file in bytes, counted as it is written (under ZIP's 4 GiB). */
  EXPORT_MAX_BYTES: z.coerce.number().int().min(1).max(2_147_483_647).default(2_000_000_000),
  /**
   * Where export files go as they are written: 'blob' (Azure Blob Storage; required in
   * production, where the API and the worker share no disk) or 'local' (a directory, for
   * development and tests on one machine).
   */
  EXPORT_STORAGE: z.enum(['blob', 'local']).optional(),
  /** 'local': the directory for files (created if missing). */
  DATA_DIR: optionalText(1000),
  /**
   * 'blob': the storage account (https://<account>.blob.core.windows.net), reached with the
   * app's managed identity (AZURE_CLIENT_ID for a user-assigned one). Both account and
   * container, or neither.
   */
  AZURE_STORAGE_ACCOUNT_NAME: z.preprocess(
    (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
    z
      .string()
      .trim()
      .regex(
        /^[a-z0-9]{3,24}$/,
        'Only the account name: 3 to 24 lowercase letters and digits, no spaces, dots or "https://" (for https://acme.blob.core.windows.net it is acme)',
      )
      .optional(),
  ),
  /** The container; with a connection string (Azurite) alone, 'exports' if not given. */
  AZURE_STORAGE_CONTAINER: optionalText(63),
  /** Container of the interview recordings in the same account (private, never signed links). */
  AZURE_STORAGE_AUDIO_CONTAINER: z.string().min(3).max(63).default('interview-audio'),
  /** The user-assigned managed identity's client id (App Service sets no default one). */
  AZURE_CLIENT_ID: optionalText(100),
  /** …or a connection string (Azurite in development and tests). */
  AZURE_STORAGE_CONNECTION_STRING: optionalText(2000),
  /** How often the e-mail dispatcher runs (ms); 0 turns it off. */
  DISPATCH_INTERVAL_MS: z.coerce.number().int().min(0).default(15_000),
  /**
   * How much the application writes to the log stream: error, warn, info (the default) or debug;
   * each includes the ones before it (common/log.ts says what each writes). Any case. Any other
   * value stops the start, as every other setting does.
   */
  LOG_LEVEL: z
    .string()
    .optional()
    .transform((v, ctx) => {
      const level = parseLogLevel(v);
      if (level === null) {
        ctx.addIssue({ code: 'custom', message: 'One of error, warn, info, debug' });
        return z.NEVER;
      }
      return level;
    }),
  /**
   * Azure Application Insights, App Service's own name for it: the failures on the server's side (an
   * error nobody handled, a request that ended in 5xx, a job that failed for good) and a sample of
   * the other API requests are reported, without personal data. Off when empty.
   */
  APPLICATIONINSIGHTS_CONNECTION_STRING: optionalText(1000),
  /**
   * Share of the successful API requests reported to Application Insights, in percent, with
   * their SQL statements (failures always are). 0: failures only.
   */
  APPLICATIONINSIGHTS_SAMPLE_PERCENT: z.coerce.number().min(0).max(100).default(10),
  /** Optional: OpenTelemetry is wired only when configured. */
  OTEL_EXPORTER_OTLP_ENDPOINT: z.string().optional(),
});
/** Every setting the app reads, for the checks that the templates and examples list them all. */
export const CONFIG_KEYS = Object.keys(Env.shape);
export type AppConfig = z.infer<typeof Env>;

let cached: AppConfig | null = null;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  if (cached && env === process.env) return cached;
  const former = Object.keys(RENAMED_VARIABLES).filter(
    (k) => env[k] !== undefined && env[k] !== '',
  );
  if (former.length)
    throw new Error(
      `Invalid configuration:\n  ${former.map((k) => `${k}: removed or renamed, see: ${RENAMED_VARIABLES[k]}`).join('\n  ')}`,
    );
  // A placeholder of the templates in appconfig/ that nobody replaced: a REQUIRED one stops the start
  // with the name of the setting; an OPTIONAL or CONDITIONAL one counts as not set (if the condition
  // holds, the rule of that setting says it is missing).
  const left = Object.entries(env).filter(
    (e): e is [string, string] => typeof e[1] === 'string' && TEMPLATE.test(e[1].trim()),
  );
  const required = left.filter(([, v]) => v.trim().startsWith('<REQUIRED'));
  if (required.length)
    throw new Error(
      `Invalid configuration:\n  ${required.map(([k]) => `${k}: still the placeholder of the template (REQUIRED): give it a value`).join('\n  ')}`,
    );
  const unreplaced = new Set(left.map(([k]) => k));
  // App Service keeps a setting that was left empty: it counts as not set.
  const set = Object.fromEntries(
    Object.entries(env).filter(([k, v]) => v !== '' && !unreplaced.has(k)),
  );
  const parsed = Env.safeParse(set);
  if (parsed.success && parsed.data.GEOCODER === 'nominatim' && !parsed.data.GEOCODER_EMAIL) {
    throw new Error('Invalid configuration:\n  GEOCODER_EMAIL: required when GEOCODER=nominatim');
  }
  if (parsed.success && parsed.data.MAILER === 'file' && !parsed.data.MAIL_OUTBOX_DIR)
    throw new Error('Invalid configuration:\n  MAIL_OUTBOX_DIR: required when MAILER=file');
  if (parsed.success && parsed.data.MAILER === 'smtp' && !parsed.data.SMTP_URL)
    throw new Error('Invalid configuration:\n  SMTP_URL: required when MAILER=smtp');
  if (parsed.success) {
    const d = parsed.data;
    if (!/^mssql:/.test(d.DATABASE_URL))
      throw new Error('Invalid configuration:\n  DATABASE_URL: must be an mssql:// URL');
    if (d.DATABASE_ADMIN_URL && !/^mssql:/.test(d.DATABASE_ADMIN_URL))
      throw new Error('Invalid configuration:\n  DATABASE_ADMIN_URL: must be an mssql:// URL');
    // The API and the worker run in separate containers: only Blob Storage is shared.
    if (d.NODE_ENV === 'production' && d.EXPORT_STORAGE !== 'blob')
      throw new Error('Invalid configuration:\n  EXPORT_STORAGE: must be blob in production');
    if (d.NODE_ENV === 'production' && d.WEBHOOK_ALLOW_PRIVATE_URLS === 'true')
      throw new Error(
        'Invalid configuration:\n  WEBHOOK_ALLOW_PRIVATE_URLS: must not be true in production',
      );
    if (d.NODE_ENV === 'production' && !d.PASSWORD_2FA_REQUIRED)
      throw new Error(
        'Invalid configuration:\n  PASSWORD_2FA_REQUIRED: must not be false in production',
      );
    if (!!d.VAPID_PUBLIC_KEY !== !!d.VAPID_PRIVATE_KEY || (d.VAPID_PUBLIC_KEY && !d.VAPID_SUBJECT))
      throw new Error(
        'Invalid configuration:\n  VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY and VAPID_SUBJECT: all three or none',
      );
    if (d.SMS_PROVIDER === 'acs' && (!d.SMS_CONNECTION_STRING || !d.SMS_FROM))
      throw new Error(
        'Invalid configuration:\n  SMS_CONNECTION_STRING and SMS_FROM: required when SMS_PROVIDER=acs',
      );
    if (d.SMS_PROVIDER === 'file' && !d.SMS_OUTBOX_DIR)
      throw new Error('Invalid configuration:\n  SMS_OUTBOX_DIR: required when SMS_PROVIDER=file');
    if (d.AZURE_STORAGE_ACCOUNT_NAME && !d.AZURE_STORAGE_CONTAINER)
      throw new Error(
        'Invalid configuration:\n  AZURE_STORAGE_CONTAINER: required with AZURE_STORAGE_ACCOUNT_NAME (both or neither)',
      );
    if (
      d.AZURE_STORAGE_CONTAINER &&
      !d.AZURE_STORAGE_ACCOUNT_NAME &&
      !d.AZURE_STORAGE_CONNECTION_STRING
    )
      throw new Error(
        'Invalid configuration:\n  AZURE_STORAGE_ACCOUNT_NAME: required with AZURE_STORAGE_CONTAINER (both or neither)',
      );
    if (
      d.EXPORT_STORAGE === 'blob' &&
      !d.AZURE_STORAGE_ACCOUNT_NAME &&
      !d.AZURE_STORAGE_CONNECTION_STRING
    )
      throw new Error(
        'Invalid configuration:\n  AZURE_STORAGE_ACCOUNT_NAME and AZURE_STORAGE_CONTAINER (or AZURE_STORAGE_CONNECTION_STRING): required when EXPORT_STORAGE=blob',
      );
    // Redis carries the sessions' rate limits and the jobs: in production only over TLS
    // (rediss://), unless it runs on the same machine.
    if (d.NODE_ENV === 'production' && d.REDIS_URL && !redisTlsOrLocal(d.REDIS_URL))
      throw new Error(
        'Invalid configuration:\n  REDIS_URL: must use TLS in production (rediss://, port 6380 on Azure Cache for Redis), unless Redis runs on localhost',
      );
    if (d.NODE_ENV === 'production') {
      const examples = Object.entries(d)
        .filter(
          ([k, v]) => SECRET_SETTINGS.has(k) && typeof v === 'string' && EXAMPLE_SECRET.test(v),
        )
        .map(([k]) => k);
      if (examples.length)
        throw new Error(
          `Invalid configuration:\n  ${examples.join(', ')}: still has an example value; use a real secret in production`,
        );
    }
    // The deployment's Microsoft sign-in comes whole, or not at all.
    const deployment = {
      ENTRA_TENANT_ID: d.ENTRA_TENANT_ID,
      ENTRA_CLIENT_ID: d.ENTRA_CLIENT_ID,
      ENTRA_CLIENT_SECRET: d.ENTRA_CLIENT_SECRET,
      ENTRA_REDIRECT_URI: d.ENTRA_REDIRECT_URI,
    };
    const missing = Object.entries(deployment)
      .filter(([, v]) => !v)
      .map(([k]) => k);
    if (missing.length && missing.length < Object.keys(deployment).length)
      throw new Error(
        `Invalid configuration:\n  ${missing.join(', ')}: required with ${Object.keys(deployment)
          .filter((k) => !missing.includes(k))
          .join(', ')}`,
      );
    // The first administrator signs in with Microsoft, through the deployment's directory.
    if (d.INITIAL_ADMIN_USER) {
      if (missing.length)
        throw new Error(
          'Invalid configuration:\n  INITIAL_ADMIN_USER: requires ENTRA_TENANT_ID, ENTRA_CLIENT_ID, ENTRA_CLIENT_SECRET and ENTRA_REDIRECT_URI (the administrator signs in with Microsoft)',
        );
      const domain = d.INITIAL_ADMIN_USER.slice(d.INITIAL_ADMIN_USER.lastIndexOf('@') + 1);
      if (d.ENTRA_ALLOWED_DOMAINS.length && !d.ENTRA_ALLOWED_DOMAINS.includes(domain))
        throw new Error(
          `Invalid configuration:\n  INITIAL_ADMIN_USER: the domain ${domain} is not in ENTRA_ALLOWED_DOMAINS`,
        );
    }
    // Local accounts (e-mail and password) only in development: never in production.
    if (d.LOCAL_LOGIN_ENABLED && d.NODE_ENV === 'production')
      throw new Error(
        'Invalid configuration:\n  LOCAL_LOGIN_ENABLED: sign-in with e-mail and password is only for NODE_ENV=development; remove it (or set it to false) in production',
      );
    // Without passwords and without the deployment's directory nobody could sign in.
    if (!d.LOCAL_LOGIN_ENABLED && missing.length)
      throw new Error(
        'Invalid configuration:\n  LOCAL_LOGIN_ENABLED: sign-in with e-mail and password is off (it is on only with LOCAL_LOGIN_ENABLED=true and NODE_ENV=development), so Microsoft sign-in is needed: ENTRA_TENANT_ID, ENTRA_CLIENT_ID, ENTRA_CLIENT_SECRET and ENTRA_REDIRECT_URI',
      );
  }
  if (!parsed.success) {
    throw new Error(
      `Invalid configuration:\n${parsed.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`).join('\n')}`,
    );
  }
  // Not set: from the pool, so a bigger pool admits more requests (see the setting).
  if (set.MAX_CONCURRENT_REQUESTS === undefined)
    parsed.data.MAX_CONCURRENT_REQUESTS = REQUESTS_PER_CONNECTION * parsed.data.DB_POOL_MAX;
  if (env === process.env) cached = parsed.data;
  return parsed.data;
}

/** rediss://, or plain redis:// to this same machine. */
function redisTlsOrLocal(url: string): boolean {
  const u = new URL(url);
  if (u.protocol === 'rediss:') return true;
  const host = u.hostname.replace(/^\[|\]$/g, '');
  return host === 'localhost' || host === '::1' || /^127\./.test(host);
}

/** Tests change env between apps; production never calls this. */
export function resetConfigCache(): void {
  cached = null;
}

/**
 * Forgets the owner's connection once the migrations ran: the process that serves the internet
 * keeps only the application user's, so a leak of its environment does not give the database
 * owner (who is above row-level security). Run again at the next start.
 */
export function forgetOwnerConnection(): void {
  delete process.env.DATABASE_ADMIN_URL;
  if (cached) cached = { ...cached, DATABASE_ADMIN_URL: undefined };
}

export const CONFIG = Symbol('CONFIG');
