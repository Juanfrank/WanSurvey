import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createOwnerDb } from '../../src/db/mssql/owner-schema.js';
import { MssqlDatabase } from '../../src/db/mssql/database.js';
import { runMssqlMigrations } from '../../src/db/mssql/migrate.js';
import { InterviewsStore } from '../../src/interviews/interviews-store.mssql.js';
import { StatsStore } from '../../src/stats/stats-store.mssql.js';
import { createQuestionnaire } from './fixtures.js';
import { analysisTx, exportsTx, papiTx, seedCases, seedInterview } from './tx.js';

/**
 * Paper, statistics and exports on SQL Server (mssql/0008): double-entry differences, daily
 * figures by the project's local day, export jobs and the pages of interviews they read, summary
 * links, and isolation by organisation. Scanned batches and the claims of export and scan jobs
 * are in scans-http.test.ts and job-claims.test.ts. Runs only where a SQL Server is given.
 */
const ADMIN = process.env.MSSQL_ADMIN_URL;
const APP = process.env.MSSQL_URL;
const dup = (e: unknown) => [2601, 2627].includes((e as { number?: number }).number ?? 0);

describe.skipIf(!ADMIN || !APP)('SQL Server: paper, statistics and exports', () => {
  let app: MssqlDatabase;
  const stats = new StatsStore();
  const interviews = new InterviewsStore();
  const stamp = Date.now().toString(36);
  const TZ = 'America/Guatemala';
  const a = { id: randomUUID(), slug: `pa-${stamp}`, project: randomUUID() };
  const b = { id: randomUUID(), slug: `pb-${stamp}`, project: randomUUID() };
  const user = randomUUID();
  const ana = randomUUID();
  const luis = randomUUID();
  let q: string;
  let versionId: string;

  const owner = async <T>(
    fn: (db: ReturnType<typeof createOwnerDb<Record<string, never>>>) => Promise<T>,
  ) => {
    const db = createOwnerDb<Record<string, never>>(ADMIN!, { max: 1 });
    try {
      return await fn(db);
    } finally {
      await db.destroy();
    }
  };

  beforeAll(async () => {
    await runMssqlMigrations(ADMIN!, APP!);
    app = new MssqlDatabase(APP!, { max: 8 });
    await owner(async (db) => {
      for (const x of [a, b]) {
        await sql`INSERT INTO tenants (id, name, slug) VALUES (${x.id}, ${x.slug}, ${x.slug})`.execute(
          db,
        );
        await sql`INSERT INTO projects (id, tenant_id, status, name, code, timezone) VALUES (${x.project}, ${x.id}, 'active', 'P', ${'P-' + x.slug}, ${TZ})`.execute(
          db,
        );
      }
      for (const [i, id] of [user, ana, luis].entries()) {
        await sql`INSERT INTO users (id, email, name) VALUES (${id}, ${`s${i}-${stamp}@example.org`}, ${`S${i}`})`.execute(
          db,
        );
        await sql`INSERT INTO tenant_members (id, tenant_id, user_id, status) VALUES (${randomUUID()}, ${a.id}, ${id}, 'active')`.execute(
          db,
        );
      }
    });
    q = await owner((db) => createQuestionnaire(db, a.id, a.project, { publish: true }));
    versionId = await app.withTenant(a.id, async (tx) =>
      (
        await tx
          .selectFrom('questionnaire_versions')
          .select('id')
          .where('questionnaire_id', '=', q)
          .executeTakeFirstOrThrow()
      ).id.toLowerCase(),
    );
  });
  afterAll(async () => {
    await app?.destroy();
  });

  const project = async (name: string) => {
    const id = randomUUID();
    await owner((db) =>
      sql`INSERT INTO projects (id, tenant_id, status, name, code, timezone) VALUES (${id}, ${a.id}, 'active', ${name}, ${`${name}-${stamp}`}, ${TZ})`.execute(
        db,
      ),
    );
    return id;
  };

  /** An interview in the project, as the owner writes it so its dates and state can be chosen. */
  const iv = async (
    projectId: string,
    over: {
      status?: string;
      mode?: string;
      interviewer?: string | null;
      submittedAt?: string;
      disposition?: string;
      activeMs?: number;
      entryPass?: number;
      answers?: object;
    } = {},
  ) => {
    const id = randomUUID();
    await app.withTenant(a.id, (tx) =>
      seedInterview(tx, a.id, {
        id,
        projectId,
        caseId: null,
        questionnaireVersionId: versionId,
        mode: over.mode ?? 'CATI',
        interviewerId: over.interviewer === undefined ? ana : over.interviewer,
        ...(over.entryPass === undefined ? {} : { entryPass: over.entryPass }),
      }),
    );
    await owner((db) =>
      sql`UPDATE interviews SET status = ${over.status ?? 'submitted'}, disposition = ${over.disposition ?? 'COMPLETE'},
          submitted_at = ${over.submittedAt ?? '2026-11-02T15:00:00Z'}, active_ms = ${over.activeMs ?? 1000},
          answers = ${JSON.stringify(over.answers ?? { P1: 1 })} WHERE id = ${id}`.execute(db),
    );
    return id;
  };

  describe('paper', () => {
    it('records the differences of a double entry once per variable, and lists and resolves them', async () => {
      const proj = await project('dbl');
      const [caseId] = await app.withTenant(a.id, (tx) =>
        seedCases(tx, a.id, proj, [{ externalId: 'form-1' }]),
      );
      const first = await iv(proj);
      const second = await iv(proj, { entryPass: 2 });
      const differences = [
        { variable: 'P1', firstValue: 'a', secondValue: 'b' },
        { variable: 'P2', firstValue: { code: 1 }, secondValue: null },
      ];
      const add = (d = differences) =>
        app.withTenant(a.id, (tx) =>
          papiTx(tx, a.id).insertMismatches(
            d.map((x) => ({
              projectId: proj,
              caseId: caseId!,
              firstInterviewId: first,
              secondInterviewId: second,
              ...x,
            })),
          ),
        );
      await add();
      await expect(add()).rejects.toSatisfy(dup);
      await add([]);
      const open = await app.withTenant(a.id, (tx) => papiTx(tx, a.id).mismatches(proj, 'open'));
      expect(open.map((m) => [m.externalId, m.variable, m.firstValue, m.secondValue])).toEqual([
        ['form-1', 'P1', 'a', 'b'],
        ['form-1', 'P2', { code: 1 }, null],
      ]);
      expect(await app.withTenant(a.id, (tx) => papiTx(tx, a.id).openMismatches(second))).toBe(2);
      await app.withTenant(a.id, async (tx) => {
        const t = papiTx(tx, a.id);
        expect(await t.lockMismatch(proj, open[0]!.id)).toMatchObject({ status: 'open' });
        await t.resolveMismatch(open[0]!.id, { value: 'a', by: user, at: new Date() });
      });
      expect(await app.withTenant(a.id, (tx) => papiTx(tx, a.id).openMismatches(second))).toBe(1);
      const resolved = await app.withTenant(a.id, (tx) =>
        papiTx(tx, a.id).mismatches(proj, 'resolved'),
      );
      expect(resolved).toHaveLength(1);
      expect(resolved[0]).toMatchObject({ variable: 'P1', status: 'resolved', resolvedBy: 'S0' });
      expect(
        await app.withTenant(a.id, (tx) => papiTx(tx, a.id).mismatches(proj, 'all')),
      ).toHaveLength(2);
    });
  });

  /** The daily figures of a project as stored, for assertions. */
  const daily = (
    tenant: string,
    f: { projectId: string; from?: string; to?: string; mode?: string },
  ) =>
    app.withTenant(tenant, async (tx) => {
      let query = tx
        .selectFrom('stats_daily')
        .select([
          sql<string>`CONVERT(varchar(10), day, 23)`.as('day'),
          'mode',
          'interviewer_id',
          'submitted',
          'completes',
          'approved',
          'rejected',
          'active_ms',
        ])
        .where('project_id', '=', f.projectId);
      if (f.from) query = query.where('day', '>=', sql<Date>`CAST(${f.from} AS date)`);
      if (f.to) query = query.where('day', '<=', sql<Date>`CAST(${f.to} AS date)`);
      if (f.mode) query = query.where('mode', '=', f.mode);
      const rows = await query.orderBy('day').orderBy('mode').orderBy('interviewer_id').execute();
      return rows.map((r) => ({
        ...r,
        interviewer_id: r.interviewer_id?.toLowerCase() ?? null,
        active_ms: Number(r.active_ms),
      }));
    });
  const sum = (rows: Awaited<ReturnType<typeof daily>>) => ({
    submitted: rows.reduce((n, r) => n + r.submitted, 0),
    completes: rows.reduce((n, r) => n + r.completes, 0),
    approved: rows.reduce((n, r) => n + r.approved, 0),
    rejected: rows.reduce((n, r) => n + r.rejected, 0),
    activeMs: rows.reduce((n, r) => n + r.active_ms, 0),
  });

  describe('statistics', () => {
    it('buckets submissions by the project’s local day and counts each kind', async () => {
      const proj = await project('stats');
      // Guatemala is UTC-6: 05:30Z on the 2nd is still the 1st there; 06:00Z starts the 2nd.
      await iv(proj, { submittedAt: '2026-11-02T05:30:00Z', activeMs: 100 });
      await iv(proj, { submittedAt: '2026-11-02T06:00:00Z', activeMs: 2000 });
      await iv(proj, { submittedAt: '2026-11-02T20:00:00Z', activeMs: 3000, status: 'approved' });
      await iv(proj, { submittedAt: '2026-11-02T21:00:00Z', status: 'rejected' });
      await iv(proj, { submittedAt: '2026-11-02T21:30:00Z', status: 'returned' });
      await iv(proj, {
        submittedAt: '2026-11-02T22:00:00Z',
        disposition: 'REFUSAL',
        activeMs: 500,
      });
      await iv(proj, {
        submittedAt: '2026-11-02T22:30:00Z',
        mode: 'CAWI',
        interviewer: null,
        activeMs: 4000,
      });
      await iv(proj, { submittedAt: '2026-11-02T23:00:00Z', entryPass: 2 });
      await iv(proj, { submittedAt: '2026-11-03T05:59:00Z', status: 'in_progress' });
      const refresh = (day: string) =>
        app.withTenant(a.id, (tx) =>
          stats.refreshDay(tx, { tenantId: a.id, projectId: proj, day, timezone: TZ }),
        );
      await refresh('2026-11-01');
      await refresh('2026-11-02');
      await refresh('2026-11-02');
      const rows = await daily(a.id, { projectId: proj });
      expect(
        rows.map((r) => [
          r.day,
          r.mode,
          r.interviewer_id,
          r.submitted,
          r.completes,
          r.approved,
          r.rejected,
          r.active_ms,
        ]),
      ).toEqual([
        ['2026-11-01', 'CATI', ana, 1, 1, 0, 0, 100],
        ['2026-11-02', 'CATI', ana, 4, 2, 1, 1, 5000],
        ['2026-11-02', 'CAWI', null, 1, 1, 0, 0, 4000],
      ]);
      expect(sum(rows)).toEqual({
        submitted: 6,
        completes: 4,
        approved: 1,
        rejected: 1,
        activeMs: 9100,
      });
      expect(
        sum(await daily(a.id, { projectId: proj, from: '2026-11-02', to: '2026-11-02' })),
      ).toMatchObject({ submitted: 5 });
      expect(await daily(a.id, { projectId: proj, mode: 'CAWI' })).toHaveLength(1);
      expect(await app.withTenant(a.id, (tx) => stats.timezone(tx, proj))).toBe(TZ);
      expect(await app.withTenant(a.id, (tx) => stats.timezone(tx, randomUUID()))).toBeUndefined();
      // Refreshes of the same day at once (two jobs, I14): each waits for the one before, none
      // trips over the rows of another (stats_daily_uq), and the figures are the same.
      await app.withTenant(a.id, (tx) =>
        tx.deleteFrom('stats_daily').where('project_id', '=', proj).execute(),
      );
      await Promise.all(Array.from({ length: 4 }, () => refresh('2026-11-02')));
      expect(
        sum(await daily(a.id, { projectId: proj, from: '2026-11-02', to: '2026-11-02' })),
      ).toMatchObject({ submitted: 5 });
    });

    it('recomputes every day from scratch, and keeps one row for interviews without an interviewer', async () => {
      const proj = await project('all');
      await iv(proj, { submittedAt: '2026-10-30T12:00:00Z', mode: 'CAWI', interviewer: null });
      await iv(proj, { submittedAt: '2026-10-30T13:00:00Z', mode: 'CAWI', interviewer: null });
      await iv(proj, { submittedAt: '2026-11-02T12:00:00Z' });
      const all = () =>
        app.withTenant(a.id, (tx) =>
          stats.refreshAll(tx, { tenantId: a.id, projectId: proj, timezone: TZ }),
        );
      expect(await all()).toBe(4);
      expect(await all()).toBe(4);
      const rows = await daily(a.id, { projectId: proj });
      expect(rows.map((r) => [r.day, r.mode, r.submitted])).toEqual([
        ['2026-10-30', 'CAWI', 2],
        ['2026-11-02', 'CATI', 1],
      ]);
      const empty = await project('empty');
      expect(
        await app.withTenant(a.id, (tx) =>
          stats.refreshAll(tx, { tenantId: a.id, projectId: empty, timezone: TZ }),
        ),
      ).toBe(0);
    });
  });

  describe('exports', () => {
    const create = (proj: string) =>
      app.withTenant(
        a.id,
        async (tx) =>
          (
            await exportsTx(tx, a.id).createExport({
              projectId: proj,
              questionnaireId: q,
              requestedBy: user,
              options: { format: 'csv' },
            })
          ).id,
      );

    it('takes an export once, and again after a failed attempt is requeued', async () => {
      const proj = await project('job');
      const id = await create(proj);
      const claims = await Promise.all(
        Array.from({ length: 5 }, () =>
          app.withTenant(a.id, (tx) => exportsTx(tx, a.id).claimExport(id)),
        ),
      );
      expect(claims.filter((c) => c)).toHaveLength(1);
      const got = claims.find((c) => c)!;
      expect(got).toMatchObject({ status: 'running', attempts: 1, options: { format: 'csv' } });
      expect(await app.withTenant(a.id, (tx) => exportsTx(tx, a.id).claimExport(id))).toBeNull();
      expect(
        await app.withTenant(a.id, (tx) => exportsTx(tx, a.id).requeueExport(id, got.claimToken!)),
      ).toBe(true);
      expect(await app.withTenant(a.id, (tx) => exportsTx(tx, a.id).exportRow(id))).toMatchObject({
        status: 'queued',
      });
      const second = await app.withTenant(a.id, (tx) => exportsTx(tx, a.id).claimExport(id));
      expect(second).toMatchObject({ attempts: 2 });
      expect(
        await app.withTenant(a.id, (tx) =>
          exportsTx(tx, a.id).finishExport(id, second!.claimToken!, {
            fileName: 'datos.zip',
            contentType: 'application/zip',
            storageKey: `exports/${id}.zip`,
            size: 1234,
            rows: 99,
          }),
        ),
      ).toBe(true);
      expect(await app.withTenant(a.id, (tx) => exportsTx(tx, a.id).exportRow(id))).toMatchObject({
        status: 'done',
        fileName: 'datos.zip',
        rows: 99,
        error: null,
      });
      const list = await app.withTenant(a.id, (tx) => exportsTx(tx, a.id).listExports(proj));
      expect(list.map((e) => e.status)).toEqual(['done']);
    });

    it('expires old exports and returns the files to delete', async () => {
      const proj = await project('purge');
      const old = await create(proj);
      const fresh = await create(proj);
      for (const [id, days] of [
        [old, 40],
        [fresh, 1],
      ] as const) {
        await app.withTenant(a.id, async (tx) => {
          const t = exportsTx(tx, a.id);
          const taken = await t.claimExport(id);
          await t.finishExport(id, taken!.claimToken!, {
            fileName: 'f',
            contentType: 'x',
            storageKey: `k/${id}`,
            size: 1,
            rows: 1,
          });
        });
        await owner((db) =>
          sql`UPDATE exports SET finished_at = DATEADD(day, ${-days}, SYSDATETIMEOFFSET()) WHERE id = ${id}`.execute(
            db,
          ),
        );
      }
      const expired = await app.withTenant(a.id, (tx) =>
        exportsTx(tx, a.id).expireExports(new Date(Date.now() - 8 * 86_400_000)),
      );
      expect(expired.filter((e) => e.key?.toLowerCase() === `k/${old}`)).toHaveLength(1);
      expect(expired.some((e) => e.key?.toLowerCase() === `k/${fresh}`)).toBe(false);
      const list = await app.withTenant(a.id, (tx) => exportsTx(tx, a.id).listExports(proj));
      expect(Object.fromEntries(list.map((e) => [e.id, e.status]))).toEqual({
        [old]: 'expired',
        [fresh]: 'done',
      });
    });

    describe('pages of interviews', () => {
      const proj = randomUUID();
      const ids: string[] = [];
      const filter = (over: object = {}) => ({ questionnaireId: q, ...over });
      const read = (
        f: ReturnType<typeof filter>,
        size: number,
        after: { at: string; id: string } | null = null,
        paradata = false,
      ) =>
        app.withTenant(a.id, async (tx) => {
          const t = analysisTx(tx, a.id);
          const v = (await t.latestVersion(a.project, q))!;
          return t.readInterviews(
            proj,
            { questionnaireId: q, versionId: v.id, name: v.name, compiled: v.compiled, tz: TZ },
            f,
            { paradata },
            { after, size },
          );
        });
      const readAll = async (f: ReturnType<typeof filter>, size: number) => {
        const seen: string[] = [];
        let after: { at: string; id: string } | null = null;
        for (let guard = 0; guard < 100; guard++) {
          const page: Awaited<ReturnType<typeof read>> = await read(f, size, after);
          seen.push(...page.interviews.map((i) => i.id));
          after = page.after;
          if (!after) break;
        }
        return seen;
      };

      beforeAll(async () => {
        await owner((db) =>
          sql`INSERT INTO projects (id, tenant_id, status, name, code, timezone) VALUES (${proj}, ${a.id}, 'active', 'Pages', ${'PG-' + stamp}, ${TZ})`.execute(
            db,
          ),
        );
        // Eight at the very same instant (the page key must still tell them apart), then 17 more.
        for (let i = 0; i < 8; i++)
          ids.push(await iv(proj, { submittedAt: '2026-11-02T10:00:00Z' }));
        for (let i = 0; i < 17; i++)
          ids.push(
            await iv(proj, {
              submittedAt: `2026-11-02T${String(11 + (i % 10)).padStart(2, '0')}:${String(i).padStart(2, '0')}:00Z`,
              mode: i % 2 ? 'CAPI' : 'CATI',
              interviewer: i % 3 === 0 ? luis : ana,
            }),
          );
        // Not data: still in progress, returned, rejected, second keying.
        await iv(proj, { status: 'in_progress' });
        await iv(proj, { status: 'returned' });
        await iv(proj, { status: 'rejected' });
        await iv(proj, { entryPass: 2 });
      });

      it('reads every counted interview exactly once, whatever the page size and ties in time', async () => {
        for (const size of [1, 3, 10, 25, 100]) {
          const seen = await readAll(filter(), size);
          expect(seen).toHaveLength(25);
          expect(new Set(seen).size).toBe(25);
          expect([...seen].sort()).toEqual([...ids].sort());
        }
        const first = await read(filter(), 100);
        const times = first.interviews.map((i) => new Date(i.submittedAt!).getTime());
        expect(times).toEqual([...times].sort((x, y) => x - y));
        expect(first.after).toBeNull();
        expect(first.interviews[0]).toMatchObject({
          version: 1,
          language: 'es',
          answers: { P1: 1 },
          sampling: { role: null },
          interviewer: 'S1',
        });
      });

      it('filters by mode, interviewer and local days', async () => {
        const n = async (over: object) => (await readAll(filter(over), 50)).length;
        expect(await n({ mode: 'CAPI' })).toBe(8);
        expect(await n({ interviewerId: luis })).toBe(6);
        expect(await n({ approvedOnly: true })).toBe(0);
        // Guatemala: 10:00Z on the 2nd is 04:00 there, still the 2nd; the 1st and 3rd hold nothing.
        expect(await n({ from: '2026-11-02', to: '2026-11-02' })).toBe(25);
        expect(await n({ from: '2026-11-03' })).toBe(0);
        expect(await n({ to: '2026-11-01' })).toBe(0);
      });

      it('counts the paradata of each interview when asked', async () => {
        const target = ids[0]!;
        await app.withTenant(a.id, (tx) =>
          interviews.appendParadata(tx, {
            tenantId: a.id,
            interviewId: target,
            deviceId: 'd',
            ops: [
              { seq: 1, type: 'navigate_back', at: '2026-11-02T10:00:01Z' },
              { seq: 2, type: 'navigate_back', at: '2026-11-02T10:00:02Z' },
              { seq: 3, type: 'pause', at: '2026-11-02T10:00:03Z' },
              { seq: 4, type: 'warning_confirmed', at: '2026-11-02T10:00:04Z' },
            ],
          }),
        );
        const page = await read(filter(), 100, null, true);
        const mine = page.interviews.find((i) => i.id === target)!;
        expect(mine.paradata).toEqual({ backMoves: 2, notes: 0, pauses: 1, warnings: 1 });
        expect(page.interviews.find((i) => i.id !== target)!.paradata).toEqual({
          backMoves: 0,
          notes: 0,
          pauses: 0,
          warnings: 0,
        });
      });
    });

    it('lets a client open a summary link until it is revoked or expires', async () => {
      const proj = await project('share');
      const link = (h: string, expiresAt: Date | null = null) =>
        app.withTenant(a.id, (tx) =>
          analysisTx(tx, a.id).createShareLink({
            projectId: proj,
            tokenHash: h,
            tokenEnc: 'enc',
            createdBy: user,
            expiresAt,
            approvedOnly: false,
          }),
        );
      const live = randomUUID().replace(/-/g, '');
      const expired = randomUUID().replace(/-/g, '');
      const revoked = randomUUID().replace(/-/g, '');
      const liveId = await link(live);
      await link(expired, new Date(Date.now() - 1000));
      const revokedId = await link(revoked, new Date(Date.now() + 3_600_000));
      await expect(link(live)).rejects.toSatisfy(dup);
      expect(await app.withTenantOf('share_link_by_hash', live, async (_tx, f) => f)).toMatchObject(
        { id: liveId, tenantId: a.id },
      );
      expect(await app.withTenantOf('share_link_by_hash', expired, async (_tx, f) => f)).toBeNull();
      expect(
        await app.withTenantOf('share_link_by_hash', revoked, async (_tx, f) => f),
      ).toMatchObject({ id: revokedId });
      expect(
        await app.withTenant(a.id, (tx) => analysisTx(tx, a.id).revokeShareLink(proj, revokedId)),
      ).toBe(true);
      expect(
        await app.withTenant(a.id, (tx) => analysisTx(tx, a.id).revokeShareLink(proj, revokedId)),
      ).toBe(false);
      expect(await app.withTenantOf('share_link_by_hash', revoked, async (_tx, f) => f)).toBeNull();
      expect(
        (await app.withTenant(a.id, (tx) => analysisTx(tx, a.id).shareLinks(proj))).filter(
          (s) => s.revokedAt,
        ).length,
      ).toBe(1);
    });
  });

  it('lists every organisation for the nightly jobs, and shows another one nothing', async () => {
    const res = await sql<{ tenant_id: string }>`EXEC dbo.all_tenant_ids`.execute(app.db);
    const ids = res.rows.map((r) => r.tenant_id.toLowerCase());
    expect(ids).toContain(a.id);
    expect(ids).toContain(b.id);
    expect(
      await app.withTenant(b.id, (tx) => papiTx(tx, b.id).mismatches(a.project, 'all')),
    ).toEqual([]);
    expect(await daily(b.id, { projectId: a.project })).toEqual([]);
    expect(await app.withTenant(b.id, (tx) => exportsTx(tx, b.id).listExports(a.project))).toEqual(
      [],
    );
    await expect(
      app.withTenant(b.id, (tx) =>
        tx
          .insertInto('exports')
          .values({
            id: randomUUID(),
            tenant_id: a.id,
            project_id: a.project,
            questionnaire_id: q,
            requested_by: user,
            options: '{}',
            file_name: null,
            content_type: null,
            storage_key: null,
            size: null,
            rows: null,
            error: null,
            finished_at: null,
            started_at: null,
          })
          .execute(),
      ),
    ).rejects.toThrow();
  });
});
