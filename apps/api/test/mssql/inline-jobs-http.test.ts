import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetConfigCache } from '../../src/config.js';
import { Engine } from '../../src/db/engine.js';
import { asJob } from '../../src/db/job-context.js';
import {
  PENDING_EXPORTS_PER_ORGANISATION,
  PENDING_EXPORTS_PER_PERSON,
} from '../../src/exports/exports.service.js';
import { JobsService } from '../../src/jobs/jobs.service.js';
import { createQuestionnaire, post } from './fixtures.js';
import {
  bootstrap,
  configured,
  createProject,
  createTenant,
  createUser,
  login,
  type MssqlTestApp,
  type Session,
  type TestUser,
} from './harness.js';

/**
 * Jobs run by an API without Redis (P8), and the limits of exports (L5), over HTTP on SQL Server:
 * a job works on the jobs' own pool (`wansurvey-jobs`) with the worker's statement time limit,
 * its application lock included; a person may have 2 exports waiting per project and an
 * organisation 10 (429 TOO_MANY_EXPORTS), and a session asks for EXPORT_RATE_LIMIT a minute.
 */
describe.skipIf(!configured)('SQL Server: inline jobs and the limits of exports', () => {
  let t: MssqlTestApp;
  let engine: Engine;
  let jobs: JobsService;
  let tenant: { id: string; slug: string };
  const projects: string[] = [];
  const questionnaires: string[] = [];
  let pmUser: TestUser;
  let pm: Session;

  /** Exports waiting to be built, as if their jobs had not run yet. */
  const waiting = async (n: number, projectId: string, by: string) => {
    for (let i = 0; i < n; i++)
      await sql`INSERT INTO exports (id, tenant_id, project_id, questionnaire_id, requested_by, options, status)
                VALUES (${randomUUID()}, ${tenant.id}, ${projectId}, ${questionnaires[projects.indexOf(projectId)]!},
                  ${by}, ${'{"format":"csv"}'}, 'queued')`.execute(t.owner);
  };
  /** Every export of the organisation built. */
  const settle = async () => {
    await jobs.drain();
    await sql`UPDATE exports SET status = 'done', finished_at = SYSDATETIMEOFFSET()
              WHERE tenant_id = ${tenant.id} AND status IN ('queued', 'running')`.execute(t.owner);
  };
  /** The suite's own value (high, so the other suites never meet it). */
  const rateLimit = process.env.EXPORT_RATE_LIMIT ?? '1000';
  const exportIn = (s: Session, projectId: string) =>
    post(s, `/projects/${projectId}/exports`, { format: 'csv' });

  beforeAll(async () => {
    // A request's statements may take 1 s here, a job's 20 s.
    process.env.DB_STATEMENT_TIMEOUT_MS = '1000';
    process.env.DB_WORKER_STATEMENT_TIMEOUT_MS = '20000';
    resetConfigCache();
    t = await bootstrap();
    engine = t.app.get(Engine);
    jobs = t.app.get(JobsService);
    tenant = await createTenant(t.owner);
    for (let i = 0; i < 3; i++) {
      const p = await createProject(t.owner, tenant.id);
      projects.push(p);
      questionnaires.push(await createQuestionnaire(t.owner, tenant.id, p, { publish: true }));
    }
    pmUser = await createUser(
      t.owner,
      tenant.id,
      projects.map((projectId) => ({ role: 'project_manager', projectId })),
    );
    pm = await login(t, pmUser, tenant.slug);
  });
  afterAll(async () => {
    await t?.close();
    delete process.env.DB_STATEMENT_TIMEOUT_MS;
    delete process.env.DB_WORKER_STATEMENT_TIMEOUT_MS;
    resetConfigCache();
  });

  it('runs a heavy job on the jobs’ pool, with the worker’s statement time limit', async () => {
    expect(engine.jobs).not.toBeNull();
    const seen: { app?: string; slept?: boolean; error?: string } = {};
    // `papi.scan` is a heavy job: it runs in the heavy lane.
    jobs.register('papi.scan', async () => {
      await engine.sql.withTenant(tenant.id, async (tx) => {
        seen.app = (await sql<{ app: string }>`SELECT APP_NAME() AS app`.execute(tx)).rows[0]!.app;
        // Longer than a request may take (1 s here), within a job's limit.
        await sql`WAITFOR DELAY '00:00:02'`.execute(tx);
        seen.slept = true;
      });
    });
    await jobs.enqueue('papi.scan', { batchId: randomUUID() });
    await jobs.drain();
    expect(seen).toEqual({ app: 'wansurvey-jobs', slept: true });
    // Outside a job the same statement is a request's, and is stopped after 1 s.
    const outside = await engine.sql
      .withTenant(tenant.id, async (tx) => {
        expect(
          (await sql<{ app: string }>`SELECT APP_NAME() AS app`.execute(tx)).rows[0]!.app,
        ).toBe('wansurvey-api');
        await sql`WAITFOR DELAY '00:00:02'`.execute(tx);
      })
      .then(
        () => 'finished',
        (e: Error) => e.message,
      );
    expect(outside).toMatch(/timeout/i);
  }, 30_000);

  it('holds the application lock of a job on the jobs’ pool', async () => {
    const resource = `wansurvey-test:${randomUUID().slice(0, 8)}`;
    const holder = await asJob(() =>
      engine.withAppLock(resource, async () => {
        const r = await sql<{ program: string }>`
          SELECT s.program_name AS program
          FROM sys.dm_tran_locks l JOIN sys.dm_exec_sessions s ON s.session_id = l.request_session_id
          WHERE l.resource_type = 'APPLICATION' AND l.resource_description LIKE ${`%${resource}%`}`.execute(
          t.owner,
        );
        return r.rows.map((x) => x.program);
      }),
    );
    expect(holder).toEqual({ ran: true, value: ['wansurvey-jobs'] });
  });

  it(`keeps ${PENDING_EXPORTS_PER_PERSON} exports waiting per person and project (429 TOO_MANY_EXPORTS)`, async () => {
    const [a, b] = projects as [string, string];
    await waiting(PENDING_EXPORTS_PER_PERSON, a, pmUser.id);
    const refused = await exportIn(pm, a);
    expect(refused.status).toBe(429);
    expect(refused.body).toMatchObject({ code: 'TOO_MANY_EXPORTS' });
    // Another project of the same person, and another person in the same project, still may.
    const other = await exportIn(pm, b);
    expect(other.status, JSON.stringify(other.body)).toBe(201);
    const colleague = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'project_manager', projectId: a }]),
      tenant.slug,
    );
    const theirs = await exportIn(colleague, a);
    expect(theirs.status, JSON.stringify(theirs.body)).toBe(201);
    // Once they are built, there is room again.
    await settle();
    const again = await exportIn(pm, a);
    expect(again.status, JSON.stringify(again.body)).toBe(201);
    await settle();
  });

  it(`keeps ${PENDING_EXPORTS_PER_ORGANISATION} exports waiting per organisation`, async () => {
    const [a, b, c] = projects as [string, string, string];
    // Ten waiting, from people and projects other than the next request's.
    for (let i = 0; i < PENDING_EXPORTS_PER_ORGANISATION / 2; i++)
      await waiting(2, i % 2 ? a : b, randomUUID());
    const refused = await exportIn(pm, c);
    expect(refused.status).toBe(429);
    expect(refused.body).toMatchObject({ code: 'TOO_MANY_EXPORTS' });
    // Another organisation is not held back.
    const elsewhere = await createTenant(t.owner);
    const p = await createProject(t.owner, elsewhere.id);
    await createQuestionnaire(t.owner, elsewhere.id, p, { publish: true });
    const outsider = await login(
      t,
      await createUser(t.owner, elsewhere.id, [{ role: 'project_manager', projectId: p }]),
      elsewhere.slug,
    );
    const theirs = await exportIn(outsider, p);
    expect(theirs.status, JSON.stringify(theirs.body)).toBe(201);
    await jobs.drain();
    await settle();
    const after = await exportIn(pm, c);
    expect(after.status, JSON.stringify(after.body)).toBe(201);
    await settle();
  });

  it('takes EXPORT_RATE_LIMIT export requests a minute per session (429 beyond)', async () => {
    const count = async () =>
      (
        await sql<{
          n: number;
        }>`SELECT COUNT(*) AS n FROM exports WHERE tenant_id = ${tenant.id}`.execute(t.owner)
      ).rows[0]!.n;
    const before = await count();
    process.env.EXPORT_RATE_LIMIT = '3';
    resetConfigCache();
    try {
      const s = await login(t, pmUser, tenant.slug);
      for (let i = 0; i < 3; i++) {
        const ok = await exportIn(s, projects[2]!);
        expect(ok.status, JSON.stringify(ok.body)).toBe(201);
        await settle();
      }
      const refused = await exportIn(s, projects[2]!);
      expect(refused.status).toBe(429);
      expect(refused.headers['retry-after']).toBeDefined();
      // Nothing was recorded for it.
      expect(await count()).toBe(before + 3);
      // Another session has its own allowance.
      const other = await exportIn(await login(t, pmUser, tenant.slug), projects[2]!);
      expect(other.status, JSON.stringify(other.body)).toBe(201);
      await settle();
    } finally {
      process.env.EXPORT_RATE_LIMIT = rateLimit;
      resetConfigCache();
    }
  });
});
