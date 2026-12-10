import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMssqlDb } from '../../src/db/mssql/connection.js';

/**
 * The multi-process mode (WEB_CONCURRENCY=2) as an instance runs it: the built application
 * (`dist/main.js`, so build the API first) started on a new database of its own. The primary
 * migrates once and forks two HTTP workers that share the port; a worker that dies is replaced;
 * SIGTERM stops everything within the shutdown time.
 */
const ADMIN = process.env.MSSQL_ADMIN_URL;
const APP = process.env.MSSQL_URL;
const API = fileURLToPath(new URL('../../', import.meta.url));
const MAIN = join(API, 'dist/main.js');
const SHUTDOWN_TIMEOUT_MS = 5_000;
const STALL_MS = 6_000;

/** The same server, another database. */
const withDatabase = (url: string, db: string) => {
  const u = new URL(url);
  u.pathname = `/${db}`;
  return u.toString();
};

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const address = server.address();
  await new Promise<void>((ok) => server.close(() => ok()));
  if (!address || typeof address === 'string') throw new Error('No port');
  return address.port;
}

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe.skipIf(!ADMIN || !APP)('SQL Server: several HTTP processes on one instance', () => {
  const name = `${decodeURIComponent(new URL(ADMIN ?? 'mssql://x/x').pathname.slice(1))}_cluster`;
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
  const pids = new Set<number>();

  /** Resolves with the match once the output has `n` lines matching `re` (global). */
  const waitFor = (re: RegExp, n = 1, ms = 120_000) =>
    new Promise<RegExpMatchArray[]>((ok, fail) => {
      const started = Date.now();
      const look = () => {
        const found = [...out.matchAll(new RegExp(re.source, 'gm'))];
        if (found.length >= n) return ok(found);
        if (child?.exitCode !== null && child?.exitCode !== undefined)
          return fail(new Error(`The application exited (${child.exitCode}):\n${out}`));
        if (Date.now() - started > ms) return fail(new Error(`No ${re} after ${ms} ms:\n${out}`));
        setTimeout(look, 100);
      };
      look();
    });

  const workerPids = async (n: number) => {
    const lines = await waitFor(/\[Cluster\] Worker (\d) \(pid (\d+)\) listening/, n);
    const byIndex = new Map<number, number>();
    for (const m of lines) byIndex.set(Number(m[1]), Number(m[2]));
    for (const pid of byIndex.values()) pids.add(pid);
    return byIndex;
  };

  const health = async () => {
    const res = await fetch(`http://127.0.0.1:${port}/health`);
    return { status: res.status, body: (await res.json()) as unknown };
  };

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
    port = await freePort();
    child = spawn(process.execPath, [MAIN], {
      cwd: API,
      // Only what the application needs, not the test runner's environment.
      env: {
        PATH: process.env.PATH,
        NODE_ENV: 'development',
        PORT: String(port),
        WEB_CONCURRENCY: '2',
        WORKER_STALL_MS: String(STALL_MS),
        SHUTDOWN_TIMEOUT_MS: String(SHUTDOWN_TIMEOUT_MS),
        DATABASE_URL: withDatabase(APP ?? '', name),
        DATABASE_ADMIN_URL: withDatabase(ADMIN ?? '', name),
        ENCRYPTION_KEY: 'MDEyMzQ1Njc4OWFiY2RlZjAxMjM0NTY3ODlhYmNkZWY=',
        LOCAL_LOGIN_ENABLED: 'true',
        LOG_LEVEL: 'info',
        DATA_DIR: join(tmpdir(), 'wansurvey-test-cluster'),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout?.on('data', (d: Buffer) => (out += d.toString()));
    child.stderr?.on('data', (d: Buffer) => (out += d.toString()));
    await waitFor(/\[Cluster\] All 2 workers listening on port/, 1, 180_000);
  }, 240_000);

  afterAll(async () => {
    // Whatever is left, killed, whatever the tests did.
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    for (const pid of pids) if (alive(pid)) process.kill(pid, 'SIGKILL');
    await new Promise((r) => setTimeout(r, 500));
    await drop();
  }, 60_000);

  it('migrates once, in the primary, then starts two workers that listen', async () => {
    const workers = await workerPids(2);
    expect([...workers.keys()].sort()).toEqual([1, 2]);
    // The new database took the baseline (and any migration after it) once, in the primary: no
    // worker line says anything of the migrations.
    expect(out.match(/\[Migrations\] Baseline applied/g)).toHaveLength(1);
    expect(out).not.toMatch(/ w\d \[Migrations\]/);
    expect(out.match(/Owner connection used for the migrations, then forgotten/g)).toHaveLength(1);
    expect(out).toMatch(/2 HTTP workers: at most \d+ database connections from this instance/);
    // Each worker says it listens, with its number on the line.
    expect(out).toMatch(/ w1 \[Start\] WanSurvey \S+ listening on port/);
    expect(out).toMatch(/ w2 \[Start\] WanSurvey \S+ listening on port/);
    // Without Redis, the schedules run in worker 1 only.
    expect(out).toMatch(/ w1 \[Jobs\] Schedules and start runs of this instance: here/);
    expect(out).toMatch(/ w2 \[Jobs\] Schedules and start runs: in worker 1 of this instance/);
    expect(out).not.toMatch(/ w2 \[Jobs\] Schedules and start runs of this instance: here/);
  });

  it('answers requests from the workers', async () => {
    const answers = await Promise.all(Array.from({ length: 20 }, () => health()));
    for (const a of answers) expect(a).toEqual({ status: 200, body: { status: 'ok', db: true } });
  });

  it('replaces a worker that dies, with the same number', async () => {
    const before = await workerPids(2);
    const old = before.get(2) ?? 0;
    process.kill(old, 'SIGKILL');
    await waitFor(
      /\[Cluster\] Worker 2 \(pid \d+\) exited \(signal SIGKILL\); another starts in \d+ ms/,
    );
    const after = await workerPids(3);
    expect(after.get(2)).not.toBe(old);
    expect(alive(old)).toBe(false);
    await waitFor(/ w2 \[Start\] WanSurvey \S+ listening on port/, 2);
    const answers = await Promise.all(Array.from({ length: 10 }, () => health()));
    for (const a of answers) expect(a.status).toBe(200);
  });

  it('kills a worker that hangs and starts another, with the same number', async () => {
    const before = await workerPids(3);
    const stuck = before.get(1) ?? 0;
    // A stopped process stands for one whose event loop is stuck: it keeps its share of the port.
    process.kill(stuck, 'SIGSTOP');
    const began = Date.now();
    await waitFor(
      new RegExp(
        `\\[Cluster\\] Worker 1 \\(pid ${stuck}\\) has given no sign of life for more than 6 s \\(WORKER_STALL_MS\\): killed`,
      ),
      1,
      30_000,
    );
    expect(Date.now() - began).toBeLessThan(STALL_MS + 5_000);
    await waitFor(
      new RegExp(
        `\\[Cluster\\] Worker 1 \\(pid ${stuck}\\) exited \\(signal SIGKILL\\); another starts`,
      ),
    );
    const after = await workerPids(4);
    expect(after.get(1)).not.toBe(stuck);
    expect(alive(stuck)).toBe(false);
    await waitFor(/ w1 \[Start\] WanSurvey \S+ listening on port/, 2);
    const answers = await Promise.all(Array.from({ length: 10 }, () => health()));
    for (const a of answers) expect(a.status).toBe(200);
    // The healthy workers were never taken for hung ones.
    expect(out.match(/has given no sign of life/g)).toHaveLength(1);
  });

  it('stops every process on SIGTERM, within the shutdown time', async () => {
    const workers = await workerPids(4);
    const proc = child;
    if (!proc) throw new Error('Not started');
    const began = Date.now();
    const exited = new Promise<number | null>((ok) => proc.once('exit', (code) => ok(code)));
    proc.kill('SIGTERM');
    const code = await exited;
    expect(code).toBe(0);
    expect(Date.now() - began).toBeLessThan(SHUTDOWN_TIMEOUT_MS + 3_000);
    expect(out).toMatch(/\[Cluster\] Every worker has stopped/);
    for (const pid of workers.values()) expect(alive(pid)).toBe(false);
    // Each worker ran its own graceful shutdown.
    expect(out).toMatch(/ w1 \[Shutdown\] SIGTERM received/);
    expect(out).toMatch(/ w2 \[Shutdown\] SIGTERM received/);
  });
});
