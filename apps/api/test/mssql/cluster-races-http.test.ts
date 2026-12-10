import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createServer as createHttpServer, type Server } from 'node:http';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { totp } from '../../src/common/crypto.js';
import { createMssqlDb } from '../../src/db/mssql/connection.js';
import { createOwnerDb } from '../../src/db/mssql/owner-schema.js';
import { newCase, newContact } from './fixtures.js';
import { createProject, createTenant, createUser, PASSWORD, type TestUser } from './harness.js';

/**
 * What must hold when one instance runs several HTTP processes (WEB_CONCURRENCY=4) and each
 * request may land on any of them: the built application (`dist/main.js`, build the API first) on
 * a new database of its own. Every request goes on a new connection, which the primary hands to
 * the workers in turn, so requests sent at once reach different processes.
 */
const ADMIN = process.env.MSSQL_ADMIN_URL;
const APP = process.env.MSSQL_URL;
const API = fileURLToPath(new URL('../../', import.meta.url));
const MAIN = join(API, 'dist/main.js');
const WORKERS = 4;
/** An answer's body, read field by field as the tests need. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = Record<string, any>;

const withDatabase = (url: string, db: string) => {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
};

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((ok) => server.close(() => ok()));
  return port;
}

/** A stand-in for Nominatim's /search that takes its time, so a run spans many requests. */
async function slowNominatim(ms: number) {
  const seen: string[] = [];
  const server: Server = createHttpServer((req, res) => {
    seen.push(new URL(req.url!, 'http://x').searchParams.get('q') ?? '');
    setTimeout(() => {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([{ lat: '-12.07', lon: '-77.03', addresstype: 'house' }]));
    }, ms);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { url, seen, close: () => new Promise((r) => server.close(r)) };
}

describe.skipIf(!ADMIN || !APP)(`SQL Server: races across ${WORKERS} HTTP processes`, () => {
  const name = `${decodeURIComponent(new URL(ADMIN ?? 'mssql://x/x').pathname.slice(1))}_procs`;
  const master = () =>
    createMssqlDb<Record<string, never>>(withDatabase(ADMIN ?? '', 'master'), { max: 1 });
  const drop = async () => {
    const db = master();
    try {
      await sql
        .raw(
          `IF DB_ID(N'${name}') IS NOT NULL BEGIN ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE [${name}]; END`,
        )
        .execute(db);
    } finally {
      await db.destroy();
    }
  };

  let child: ChildProcess | undefined;
  let out = '';
  let port = 0;
  let owner: ReturnType<typeof createOwnerDb<Record<string, never>>>;
  let geocoder: Awaited<ReturnType<typeof slowNominatim>>;
  const mailDir = mkdtempSync(join(tmpdir(), 'wansurvey-procs-mail-'));
  let tenant: { id: string; slug: string };
  let projectId: string;
  let admin: TestUser;
  let pm: TestUser;
  const ADDRESSES = 6;

  const waitFor = (re: RegExp, ms = 180_000) =>
    new Promise<void>((ok, fail) => {
      const started = Date.now();
      const look = () => {
        if (re.test(out)) return ok();
        if (child?.exitCode !== null && child?.exitCode !== undefined)
          return fail(new Error(`The application exited (${child.exitCode}):\n${out}`));
        if (Date.now() - started > ms) return fail(new Error(`No ${re} after ${ms} ms:\n${out}`));
        setTimeout(look, 100);
      };
      look();
    });

  /** One request on a connection of its own (so on the next worker), as JSON. */
  async function call(
    method: string,
    path: string,
    opts: { session?: Session; body?: unknown; headers?: Record<string, string> } = {},
  ) {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1${path}`, {
      method,
      headers: {
        connection: 'close',
        'content-type': 'application/json',
        ...(opts.session ? { cookie: opts.session.cookie, 'x-csrf-token': opts.session.csrf } : {}),
        ...opts.headers,
      },
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    });
    const text = await res.text();
    return { status: res.status, body: (text ? JSON.parse(text) : null) as Json };
  }

  interface Session {
    cookie: string;
    csrf: string;
  }
  async function signIn(user: TestUser): Promise<Session> {
    const res = await fetch(`http://127.0.0.1:${port}/api/v1/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', connection: 'close' },
      body: JSON.stringify({ email: user.email, password: PASSWORD, tenant: tenant.slug }),
    });
    const body = (await res.json()) as { csrfToken: string; mfaState?: string };
    expect(res.status, JSON.stringify(body)).toBe(200);
    const s = {
      cookie: res.headers
        .getSetCookie()
        .map((c) => c.split(';')[0])
        .join('; '),
      csrf: body.csrfToken,
    };
    if (body.mfaState === 'pending') {
      // Each code works once, and the tests sign the same person in more than once in 30 s.
      await sql`UPDATE users SET totp_last_step = NULL WHERE id = ${user.id}`.execute(owner);
      const v = await call('POST', '/auth/2fa/verify', {
        session: s,
        body: { code: totp(user.totpSecret!) },
      });
      expect(v.status, JSON.stringify(v.body)).toBe(204);
    }
    return s;
  }

  beforeAll(async () => {
    if (!existsSync(MAIN))
      throw new Error(
        `${MAIN} is missing: build the API first (pnpm --filter @wansurvey/api build)`,
      );
    await drop();
    const db = master();
    try {
      await sql.raw(`CREATE DATABASE [${name}]`).execute(db);
    } finally {
      await db.destroy();
    }
    geocoder = await slowNominatim(150);
    port = await freePort();
    child = spawn(process.execPath, [MAIN], {
      cwd: API,
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'development',
        PORT: String(port),
        WEB_CONCURRENCY: String(WORKERS),
        DATABASE_URL: withDatabase(APP ?? '', name),
        DATABASE_ADMIN_URL: withDatabase(ADMIN ?? '', name),
        // The fixtures below seal contacts with the test runner's key.
        ENCRYPTION_KEY: process.env.ENCRYPTION_KEY,
        LOCAL_LOGIN_ENABLED: 'true',
        LOG_LEVEL: 'info',
        DATA_DIR: join(tmpdir(), 'wansurvey-test-procs'),
        GEOCODER: 'nominatim',
        GEOCODER_URL: geocoder.url,
        GEOCODER_EMAIL: 'ops@example.org',
        MAILER: 'file',
        MAIL_OUTBOX_DIR: mailDir,
        RATE_LIMIT_PER_IP_TOTAL: '0',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr?.on('data', (d: Buffer) => (out += d.toString()));
    await waitFor(new RegExp(`\\[Cluster\\] All ${WORKERS} workers listening on port`));

    owner = createOwnerDb<Record<string, never>>(withDatabase(ADMIN ?? '', name));
    tenant = await createTenant(owner);
    projectId = await createProject(owner, tenant.id);
    admin = await createUser(owner, tenant.id, [{ role: 'owner' }]);
    pm = await createUser(owner, tenant.id, [{ role: 'project_manager', projectId }], {
      totp: true,
    });
    for (let i = 0; i < ADDRESSES; i++) {
      const caseId = await newCase(owner, tenant.id, projectId);
      await newContact(owner, tenant.id, caseId, { type: 'address', value: `Calle ${i}, Lima` });
    }
  }, 300_000);

  afterAll(async () => {
    if (child && child.exitCode === null) {
      const exited = new Promise((ok) => child!.once('exit', ok));
      child.kill('SIGTERM');
      await Promise.race([exited, new Promise((r) => setTimeout(r, 20_000))]);
      if (child.exitCode === null) child.kill('SIGKILL');
    }
    await owner?.destroy();
    await geocoder?.close();
    rmSync(mailDir, { recursive: true, force: true });
    await drop();
  }, 60_000);

  it('runs one geocoding run per project, which every process reports and none starts twice', async () => {
    const s = await signIn(pm);
    const base = `/projects/${projectId}/geocode`;
    const starts = await Promise.all(
      Array.from({ length: 8 }, () => call('POST', base, { session: s, body: {} })),
    );
    const codes = starts.map((r) => r.status).sort();
    expect(codes, JSON.stringify(starts.map((r) => r.body))).toEqual([
      202,
      ...Array<number>(7).fill(409),
    ]);
    for (const r of starts.filter((x) => x.status === 409))
      expect(r.body.code).toBe('GEOCODE_RUNNING');
    // While it runs, whichever process answers sees the same run.
    const polls = await Promise.all(
      Array.from({ length: 2 * WORKERS }, () => call('GET', `${base}/status`, { session: s })),
    );
    const started = new Set(polls.map((p) => p.body.job?.startedAt));
    expect(started.size).toBe(1);
    expect(polls.every((p) => p.body.job?.running === true)).toBe(true);
    await expect
      .poll(async () => (await call('GET', `${base}/status`, { session: s })).body.job.running, {
        timeout: 30_000,
        interval: 200,
      })
      .toBe(false);
    expect((await call('GET', `${base}/status`, { session: s })).body.job).toMatchObject({
      total: ADDRESSES,
      done: ADDRESSES,
      found: ADDRESSES,
      failed: 0,
    });
    // Each address went to the geocoder once, and one start is in the activity log.
    expect(geocoder.seen).toHaveLength(ADDRESSES);
    expect(new Set(geocoder.seen).size).toBe(ADDRESSES);
    const logged = await sql<{ n: number }>`
      SELECT COUNT(*) AS n FROM audit_log WHERE tenant_id = ${tenant.id} AND action = 'cases.geocoded'`.execute(
      owner,
    );
    expect(Number(logged.rows[0]!.n)).toBe(1);
  });

  it('keeps every part of the organisation’s branding changed at once from several processes', async () => {
    const s = await signIn(admin);
    const keys = Array.from({ length: 8 }, (_, i) => `part${i}`);
    const res = await Promise.all(
      keys.map((k) => call('PATCH', '/tenant', { session: s, body: { branding: { [k]: k } } })),
    );
    for (const r of res) expect(r.status, JSON.stringify(r.body)).toBe(200);
    const after = await call('GET', '/tenant', { session: s });
    for (const k of keys) expect(after.body.branding?.[k], k).toBe(k);
  });

  it('makes one API key for one Idempotency-Key sent to every process at once', async () => {
    const s = await signIn(admin);
    const key = randomUUID();
    const body = {
      name: 'Across processes',
      scopes: ['projects:read'],
      expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString(),
    };
    const res = await Promise.all(
      Array.from({ length: 2 * WORKERS }, () =>
        call('POST', '/api-keys', { session: s, body, headers: { 'Idempotency-Key': key } }),
      ),
    );
    // The first makes it; the others replay it, or are told it is still being made.
    const made = res.filter((r) => r.status === 201);
    expect(made.length).toBeGreaterThanOrEqual(1);
    expect(new Set(made.map((r) => r.body.key)).size).toBe(1);
    for (const r of res.filter((x) => x.status !== 201)) expect(r.status).toBe(409);
    const n = await sql<{ n: number }>`
      SELECT COUNT(*) AS n FROM api_keys WHERE tenant_id = ${tenant.id} AND name = 'Across processes'`.execute(
      owner,
    );
    expect(Number(n.rows[0]!.n)).toBe(1);
  });

  it('keeps every e-mail that processes write to one outbox folder at the same moment', async () => {
    const people = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        createUser(owner, tenant.id, [{ role: 'interviewer', projectId }], {
          email: `reset-${i}-${randomUUID().slice(0, 6)}@example.org`,
        }),
      ),
    );
    const before = readdirSync(mailDir).length;
    const res = await Promise.all(
      people.map((p, i) =>
        call('POST', '/auth/password/forgot', {
          body: { email: p.email },
          headers: { 'x-forwarded-for': `198.51.100.${20 + i}` },
        }),
      ),
    );
    for (const r of res) expect(r.status).toBeLessThan(300);
    await expect
      .poll(() => readdirSync(mailDir).length - before, { timeout: 30_000, interval: 200 })
      .toBe(people.length);
    const to = readdirSync(mailDir).map(
      (f) => (JSON.parse(readFileSync(join(mailDir, f), 'utf8')) as { to: string }).to,
    );
    for (const p of people) expect(to).toContain(p.email);
  });

  it('sends at most three reset links an hour to one address, however many processes are asked', async () => {
    const person = await createUser(owner, tenant.id, [{ role: 'interviewer', projectId }], {
      email: `reset-many-${randomUUID().slice(0, 6)}@example.org`,
    });
    const mailsTo = () =>
      readdirSync(mailDir).filter(
        (f) =>
          (JSON.parse(readFileSync(join(mailDir, f), 'utf8')) as { to: string }).to ===
          person.email,
      ).length;
    // Twelve requests from twelve addresses, three on each process: each process's own count
    // lets three through.
    const res = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        call('POST', '/auth/password/forgot', {
          body: { email: person.email },
          headers: { 'x-forwarded-for': `198.51.100.${60 + i}` },
        }),
      ),
    );
    for (const r of res) expect(r.status).toBeLessThan(300);
    await expect.poll(mailsTo, { timeout: 30_000, interval: 200 }).toBeGreaterThanOrEqual(3);
    // Every job has run by now (the jobs wait a moment, then send).
    await new Promise((r) => setTimeout(r, 5_000));
    expect(mailsTo()).toBe(3);
  });
});
