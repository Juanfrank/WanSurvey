import { Connection, Request } from 'tedious';
import { parseMssqlUrl } from '../db/mssql/connection.js';

/** The steps of an installation that the wizard can see from the application's own user. */
export type StepId = 'server' | 'migrations' | 'login' | 'tables';
export type StepState = 'ok' | 'pending' | 'blocked';
export interface Step {
  id: StepId;
  state: StepState;
  /** Why it is pending, in a code the web app words: no secrets, no names. */
  reason?:
    | 'unreachable'
    | 'login_failed'
    | 'not_visible'
    | 'other'
    | 'owner_login_failed'
    | 'migration_failed';
}
export interface Diagnosis {
  ready: boolean;
  steps: Step[];
}

interface DriverError {
  code?: string;
  number?: number;
  message?: string;
  originalError?: DriverError;
  cause?: DriverError;
}

/** What went wrong with the database, from the error the driver gave. */
export function classify(e: unknown): 'unreachable' | 'login_failed' | 'not_visible' | 'other' {
  // Anything can be thrown, `null` and `undefined` included.
  const err = e as DriverError | null | undefined;
  const inner = err?.originalError ?? err?.cause ?? err;
  const code = String(err?.code ?? inner?.code ?? '');
  const number = Number(err?.number ?? inner?.number ?? 0);
  const message = `${err?.message ?? ''} ${inner?.message ?? ''}`;
  if (code === 'ELOGIN' || number === 18456 || /Login failed/i.test(message)) return 'login_failed';
  // Invalid object name, or no permission on it: the user cannot see the tables.
  if ([208, 229, 230, 262, 297].includes(number)) return 'not_visible';
  if (
    ['ESOCKET', 'ETIMEOUT', 'ECONNRESET', 'ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN'].includes(
      code,
    ) ||
    /Failed to connect|Could not connect|getaddrinfo|ECONNREFUSED|timeout/i.test(message)
  )
    return 'unreachable';
  return 'other';
}

/** One connection (no pool: a pool keeps retrying a failed sign-in for as long as it may wait). */
function open(url: string): Promise<Connection> {
  const config = parseMssqlUrl(url);
  const options = { ...config.options, connectTimeout: 5_000, requestTimeout: 8_000 };
  const conn = new Connection({ ...config, options });
  return new Promise((ok, fail) => {
    conn.on('error', () => undefined);
    conn.connect((e) => (e ? fail(e) : ok(conn)));
  });
}

const run = (conn: Connection, text: string) =>
  new Promise<void>((ok, fail) => {
    conn.execSql(new Request(text, (e) => (e ? fail(e) : ok())));
  });

/**
 * Where an installation stands, seen with the application's own user (DATABASE_URL): the server
 * answers, the user can sign in, and it can read the tables. Nothing is written. Without the owner
 * (not available here) the last step cannot tell "the tables are not made" from "the permissions are
 * not granted": the wizard says both and gives both scripts.
 */
export async function diagnose(url: string): Promise<Diagnosis> {
  const steps: Step[] = [
    { id: 'server', state: 'pending' },
    { id: 'login', state: 'blocked' },
    { id: 'tables', state: 'blocked' },
  ];
  let conn: Connection;
  try {
    conn = await open(url);
  } catch (e) {
    const reason = classify(e);
    // A refused sign-in means the server answered.
    if (reason === 'login_failed') {
      steps[0] = { id: 'server', state: 'ok' };
      steps[1] = { id: 'login', state: 'pending', reason };
    } else steps[0] = { id: 'server', state: 'pending', reason };
    return { ready: false, steps };
  }
  try {
    steps[0] = { id: 'server', state: 'ok' };
    steps[1] = { id: 'login', state: 'ok' };
    try {
      // No row is read: the statement only has to resolve (the default schema of the user) and be allowed.
      await run(conn, 'SELECT TOP 0 1 AS x FROM tenants');
    } catch (e) {
      steps[2] = { id: 'tables', state: 'pending', reason: classify(e) };
      return { ready: false, steps };
    }
    steps[2] = { id: 'tables', state: 'ok' };
    return { ready: true, steps };
  } finally {
    conn.close();
  }
}

/**
 * Where the installation stands when the migrations (run with the owner, DATABASE_ADMIN_URL) failed:
 * the server could not be reached, the owner was refused, or a migration failed (its error is in the
 * log, not here).
 */
export function ownerFailure(e: unknown): Diagnosis {
  const reason = classify(e);
  const rest: Step[] = [
    { id: 'login', state: 'blocked' },
    { id: 'tables', state: 'blocked' },
  ];
  if (reason === 'unreachable')
    return {
      ready: false,
      steps: [
        { id: 'server', state: 'pending', reason },
        { id: 'migrations', state: 'blocked' },
        ...rest,
      ],
    };
  return {
    ready: false,
    steps: [
      { id: 'server', state: 'ok' },
      {
        id: 'migrations',
        state: 'pending',
        reason: reason === 'login_failed' ? 'owner_login_failed' : 'migration_failed',
      },
      ...rest,
    ],
  };
}

/**
 * Whether the owner (DATABASE_ADMIN_URL) can sign in, with one connection that gives up in a few
 * seconds: a pool would keep trying a failed sign-in for as long as it may wait. Throws what the
 * driver threw.
 */
export async function checkOwner(url: string): Promise<void> {
  (await open(url)).close();
}

/** Who the application's own user (DATABASE_URL) is in the database. */
export interface AppUserRole {
  user: string;
  sysadmin: boolean;
  dbOwner: boolean;
}

/**
 * Whether DATABASE_URL signs in as the database's owner (`dbo`, a sysadmin, or a member of
 * db_owner). The row-level security policy lets `dbo` see every organisation's rows, and db_owner
 * can drop the policy: the application must run as its restricted user, never as the owner.
 */
export async function appUserRole(url: string): Promise<AppUserRole> {
  const conn = await open(url);
  try {
    return await new Promise<AppUserRole>((ok, fail) => {
      let row: AppUserRole | null = null;
      const req = new Request(
        "SELECT USER_NAME() AS u, IS_SRVROLEMEMBER('sysadmin') AS s, IS_ROLEMEMBER('db_owner') AS o",
        (e) => (e ? fail(e) : row ? ok(row) : fail(new Error('No answer'))),
      );
      req.on('row', (cols: { value: unknown }[]) => {
        row = {
          user: String(cols[0]?.value ?? ''),
          sysadmin: cols[1]?.value === 1,
          dbOwner: cols[2]?.value === 1,
        };
      });
      conn.execSql(req);
    });
  } finally {
    conn.close();
  }
}

/** What is wrong with the application's user, in words for the log; null when it is restricted. */
export function ownerAsAppUser(role: AppUserRole): string | null {
  const why = [
    role.user.toLowerCase() === 'dbo' && 'is dbo',
    role.sysadmin && 'is a sysadmin',
    role.dbOwner && 'is a member of db_owner',
  ].filter(Boolean);
  if (!why.length) return null;
  return `DATABASE_URL signs in as the database's owner (the user ${role.user} ${why.join(', ')}): row-level security does not separate the organisations for it. Use the application's restricted user (infra/sql/02-migrate.md); the owner belongs in DATABASE_ADMIN_URL only.`;
}
