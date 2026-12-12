import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExpiryService } from '../../src/cases/expiry.service.js';
import { createQuestionnaire, setSettings } from './fixtures.js';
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

const DAY = 86_400_000;

/** Cases expire after their deadline from assignment, on SQL Server (test/expiry.test.ts). */
describe.skipIf(!configured)('SQL Server: cases expire after their deadline', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  let project: string;
  let interviewer: TestUser;
  let pm: Session;
  let expiry: ExpiryService;

  beforeAll(async () => {
    t = await bootstrap();
    tenant = await createTenant(t.owner);
    project = await createProject(t.owner, tenant.id);
    interviewer = await createUser(t.owner, tenant.id, [
      { role: 'interviewer', projectId: project },
    ]);
    pm = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'project_manager' }]),
      tenant.slug,
    );
    expiry = t.app.get(ExpiryService);
  });
  afterAll(async () => {
    await t?.close();
  });

  async function newCase(opts: {
    daysAgo: number;
    hoursAgo?: number;
    status?: string;
    device?: string;
  }) {
    const id = randomUUID();
    const at = new Date(
      Date.now() - opts.daysAgo * DAY - (opts.hoursAgo ?? 0) * 3_600_000,
    ).toISOString();
    await sql`INSERT INTO cases (id, tenant_id, project_id, external_id, sample, status, assigned_to, assigned_at, checked_out_device)
      VALUES (${id}, ${tenant.id}, ${project}, ${'E' + id.slice(-6)}, '{}',
              ${opts.status ?? 'assigned'}, ${interviewer.id}, CAST(${at} AS datetimeoffset(3)),
              ${opts.device ?? null})`.execute(t.owner);
    return id;
  }
  const row = async (id: string) => {
    const r = (
      (await sql`SELECT status, disposition, assigned_to FROM cases WHERE id = ${id}`.execute(
        t.owner,
      )) as { rows: { status: string; disposition: string | null; assigned_to: string | null }[] }
    ).rows[0]!;
    return r;
  };

  it('closes overdue cases as EXPIRED, leaves the rest, and a supervisor can reopen one', async () => {
    const old = await newCase({ daysAgo: 8 });
    const recent = await newCase({ daysAgo: 2 });
    const onDevice = await newCase({ daysAgo: 9, device: 'device-x' });
    // Without a deadline nothing expires.
    expect(await expiry.expireAll()).toBe(0);

    await setSettings(t.owner, project, { fieldwork: { caseExpiryDays: 7 } });
    expect(await expiry.expireAll()).toBeGreaterThanOrEqual(1);
    expect(await row(old)).toMatchObject({ status: 'finalised', disposition: 'EXPIRED' });
    expect((await row(recent)).status).toBe('assigned');
    expect((await row(onDevice)).status).toBe('assigned');
    const ev = (
      (await sql`SELECT type FROM case_events WHERE case_id = ${old}`.execute(t.owner)) as {
        rows: { type: string }[];
      }
    ).rows[0]!;
    expect(ev.type).toBe('expired');

    // The list says when the others expire.
    const list = await pm.agent.get(`/api/v1/projects/${project}/cases`);
    expect(list.body.caseExpiryDays).toBe(7);

    const reopen = await pm.agent
      .patch(`/api/v1/projects/${project}/cases/${old}`)
      .set('x-csrf-token', pm.csrf)
      .send({ status: 'fresh' });
    expect(reopen.status, JSON.stringify(reopen.body)).toBe(200);
    expect(await row(old)).toMatchObject({ status: 'fresh', disposition: null, assigned_to: null });
  });

  it('keeps what was learnt about a case when it expires, and classifies web interviews left behind', async () => {
    const p = await createProject(t.owner, tenant.id);
    const num = (id: string) => ({
      kind: 'question',
      id,
      name: id,
      type: 'numeric',
      text: { es: id },
    });
    const qid = await createQuestionnaire(t.owner, tenant.id, p, {
      publish: true,
      definition: {
        id: 'WEB',
        title: { es: 'Web' },
        defaultLanguage: 'es',
        languages: ['es'],
        sections: [{ id: 'S', title: { es: 'S' }, items: ['Q1', 'Q2', 'Q3', 'Q4'].map(num) }],
      },
    });
    const [v] = (
      (await sql`SELECT id FROM questionnaire_versions WHERE questionnaire_id = ${qid}`.execute(
        t.owner,
      )) as { rows: { id: string }[] }
    ).rows;
    const mk = async () => {
      const id = randomUUID();
      await sql`INSERT INTO cases (id, tenant_id, project_id, external_id, sample, status, assigned_to, assigned_at)
        VALUES (${id}, ${tenant.id}, ${p}, ${'W' + id.slice(-6)}, '{}', 'in_progress', ${interviewer.id},
                DATEADD(day, -10, SYSDATETIMEOFFSET()))`.execute(t.owner);
      return id;
    };
    const web = async (caseId: string, answers: object, idleDays: number) => {
      const id = randomUUID();
      await sql`INSERT INTO interviews (id, tenant_id, project_id, case_id, questionnaire_version_id, mode,
                  language, context, state, answers, device_id, started_at, updated_at)
        VALUES (${id}, ${tenant.id}, ${p}, ${caseId}, ${v!.id}, 'CAWI', 'es', '{}',
                ${JSON.stringify({ answers })}, ${JSON.stringify(answers)}, 'web',
                DATEADD(day, -3, SYSDATETIMEOFFSET()), DATEADD(day, ${-idleDays}, SYSDATETIMEOFFSET()))`.execute(
        t.owner,
      );
      return id;
    };
    // Someone at the number asked to call back, and nothing came of it: an eligible
    // non-contact (2.20), not "expired" (3.90).
    const called = await mk();
    await sql`INSERT INTO call_attempts (id, tenant_id, project_id, case_id, interviewer_id, started_at, ended_at, outcome, disposition)
      VALUES (${randomUUID()}, ${tenant.id}, ${p}, ${called}, ${interviewer.id},
              DATEADD(day, -5, SYSDATETIMEOFFSET()), DATEADD(day, -5, SYSDATETIMEOFFSET()), 'callback', 'CALLBACK')`.execute(
      t.owner,
    );
    // Web surveys left three questions in (partial) and one in (break-off) two days ago; one
    // being answered now keeps its case open.
    const partialCase = await mk();
    const partial = await web(partialCase, { Q1: 1, Q2: 2, Q3: 3 }, 2);
    const brokenCase = await mk();
    const broken = await web(brokenCase, { Q1: 1 }, 2);
    const activeCase = await mk();
    const active = await web(activeCase, { Q1: 1 }, 0);
    const nothing = await mk();
    await setSettings(t.owner, p, { fieldwork: { caseExpiryDays: 7 } });
    await expiry.expireAll();

    const state = async (id: string) =>
      (
        (await sql`SELECT status, disposition, closure FROM cases WHERE id = ${id}`.execute(
          t.owner,
        )) as { rows: { status: string; disposition: string | null; closure: string | null }[] }
      ).rows[0]!;
    const interview = async (id: string) =>
      (
        (await sql`SELECT status, disposition FROM interviews WHERE id = ${id}`.execute(
          t.owner,
        )) as {
          rows: { status: string; disposition: string | null }[];
        }
      ).rows[0]!;
    expect(await state(called)).toEqual({
      status: 'finalised',
      disposition: 'NON_CONTACT',
      closure: 'expired',
    });
    expect(await state(nothing)).toEqual({
      status: 'finalised',
      disposition: 'EXPIRED',
      closure: 'expired',
    });
    expect(await interview(partial)).toEqual({ status: 'broken_off', disposition: 'PARTIAL' });
    expect(await state(partialCase)).toMatchObject({ disposition: 'PARTIAL', closure: 'expired' });
    expect(await interview(broken)).toEqual({ status: 'broken_off', disposition: 'BREAK_OFF' });
    expect(await state(brokenCase)).toMatchObject({ disposition: 'BREAK_OFF', closure: 'expired' });
    expect(await interview(active)).toEqual({ status: 'in_progress', disposition: null });
    expect((await state(activeCase)).status).toBe('in_progress');
    // The event says with what it closed.
    const [ev] = (
      (await sql`SELECT details FROM case_events WHERE case_id = ${called} AND type = 'expired'`.execute(
        t.owner,
      )) as { rows: { details: string }[] }
    ).rows;
    expect(JSON.parse(ev!.details)).toMatchObject({ disposition: 'NON_CONTACT' });
    await sql`UPDATE projects SET settings = '{}' WHERE id = ${p}`.execute(t.owner);
  });

  it('counts the deadline in hours when the project sets hours, and hours win over days', async () => {
    const project2 = await createProject(t.owner, tenant.id);
    const mk = async (hoursAgo: number) => {
      const id = randomUUID();
      const at = new Date(Date.now() - hoursAgo * 3_600_000).toISOString();
      await sql`INSERT INTO cases (id, tenant_id, project_id, external_id, sample, status, assigned_to, assigned_at)
        VALUES (${id}, ${tenant.id}, ${project2}, ${'H' + id.slice(-6)}, '{}', 'assigned',
                ${interviewer.id}, CAST(${at} AS datetimeoffset(3)))`.execute(t.owner);
      return id;
    };
    const late = await mk(49);
    const inTime = await mk(47);
    // 30 days is the older setting; 48 hours is the one that counts.
    await setSettings(t.owner, project2, {
      fieldwork: { caseExpiryDays: 30, caseExpiryHours: 48 },
    });
    await expiry.expireAll();
    expect(await row(late)).toMatchObject({ status: 'finalised', disposition: 'EXPIRED' });
    expect((await row(inTime)).status).toBe('assigned');
    const list = await pm.agent.get(`/api/v1/projects/${project2}/cases`);
    expect(list.body).toMatchObject({ caseExpiryDays: 30, caseExpiryHours: 48 });
    const [ev] = (
      (await sql`SELECT details FROM case_events WHERE case_id = ${late}`.execute(t.owner)) as {
        rows: { details: string }[];
      }
    ).rows;
    expect(JSON.parse(ev!.details)).toMatchObject({ hours: 48 });
  });
});
