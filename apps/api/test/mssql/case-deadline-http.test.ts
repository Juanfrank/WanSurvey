import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExpiryService } from '../../src/cases/expiry.service.js';
import { createQuestionnaire, get, patch, post, setSettings } from './fixtures.js';
import {
  auditActions,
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

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/**
 * Case deadlines with a starting point, business days, holidays and the end of the day
 * (`fieldwork.caseExpiry`), kept per case in `cases.due_at`, on SQL Server.
 */
describe.skipIf(!configured)('SQL Server: case deadlines', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  let iv1: TestUser;
  let iv2: TestUser;
  let pm: Session;
  let expiry: ExpiryService;

  beforeAll(async () => {
    t = await bootstrap();
    tenant = await createTenant(t.owner);
    iv1 = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
    iv2 = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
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

  /** A project in Lima (UTC-5 all year) with the deadline rule given, set through the API. */
  async function project(caseExpiry: object | null, timezone = 'America/Lima') {
    const id = await createProject(t.owner, tenant.id);
    const r = await patch(pm, `/projects/${id}`, {
      timezone,
      settings: { fieldwork: { caseExpiry } },
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return id;
  }

  async function newCase(
    projectId: string,
    o: {
      createdAt?: Date;
      assignedAt?: Date | null;
      holder?: string | null;
      status?: string;
      device?: string;
      lockedFor?: string;
    } = {},
  ) {
    const id = randomUUID();
    const holder = o.holder === undefined ? (o.assignedAt ? iv1.id : null) : o.holder;
    const status = o.status ?? (holder ? 'assigned' : 'fresh');
    await sql`INSERT INTO cases (id, tenant_id, project_id, external_id, sample, status, assigned_to,
        assigned_at, created_at, checked_out_device, call_lock_user_id, call_lock_until)
      VALUES (${id}, ${tenant.id}, ${projectId}, ${'D' + id.slice(-8)}, '{}', ${status}, ${holder},
        ${o.assignedAt ? sql`CAST(${o.assignedAt.toISOString()} AS datetimeoffset(3))` : null},
        CAST(${(o.createdAt ?? new Date()).toISOString()} AS datetimeoffset(3)),
        ${o.device ?? null}, ${o.lockedFor ?? null},
        ${o.lockedFor ? sql`DATEADD(minute, 10, SYSDATETIMEOFFSET())` : null})`.execute(t.owner);
    return id;
  }

  const one = async <T>(q: ReturnType<typeof sql>) =>
    ((await q.execute(t.owner)) as { rows: T[] }).rows[0]!;
  const caseRow = (id: string) =>
    one<{
      status: string;
      disposition: string | null;
      due_at: Date | null;
      assigned_at: Date | null;
    }>(sql`SELECT status, disposition, due_at, assigned_at FROM cases WHERE id = ${id}`);

  /** The list's rows by id: what the "due on" column shows. */
  async function listed(projectId: string, query: Record<string, string> = {}) {
    const r = await get(pm, `/projects/${projectId}/cases?limit=200`).query(query);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return {
      body: r.body,
      due: new Map<string, string | null>(
        r.body.rows.map((x: { id: string; dueAt: string | null }) => [x.id, x.dueAt]),
      ),
    };
  }

  it('counts from the assignment by default: reassigning starts again', async () => {
    const p = await project({ amount: 2, unit: 'days' });
    const c = await newCase(p);
    // Not assigned: no deadline.
    expect((await listed(p)).due.get(c)).toBeNull();
    const a = await post(pm, `/projects/${p}/cases/assign`, { caseIds: [c], userId: iv1.id });
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    const first = await caseRow(c);
    expect(first.due_at!.getTime() - first.assigned_at!.getTime()).toBe(2 * DAY);
    expect((await listed(p)).due.get(c)).toBe(first.due_at!.toISOString());
    // Assigned a day earlier (by hand), then reassigned: counted again from the new assignment.
    await sql`UPDATE cases SET assigned_at = DATEADD(day, -1, assigned_at) WHERE id = ${c}`.execute(
      t.owner,
    );
    await post(pm, `/projects/${p}/cases/assign`, { caseIds: [c], userId: iv2.id });
    const second = await caseRow(c);
    expect(second.due_at!.getTime() - second.assigned_at!.getTime()).toBe(2 * DAY);
    expect(second.due_at!.getTime()).toBeGreaterThan(first.due_at!.getTime() - 1000);
    // Taking it back ends the deadline.
    await post(pm, `/projects/${p}/cases/assign`, { caseIds: [c], userId: null });
    expect((await caseRow(c)).due_at).toBeNull();
  });

  it('counts from when the case was added, in business days without holidays, to the end of the day', async () => {
    // Friday 13 March 2026, 10:00 in Lima, + 1 business day with Monday a holiday: Tuesday 23:59:59.
    const p = await project({
      from: 'added',
      amount: 1,
      unit: 'days',
      dayKind: 'business',
      holidays: ['2026-03-16'],
      exactTime: false,
    });
    const c = await newCase(p, { createdAt: new Date('2026-03-13T15:00:00Z') });
    expect((await listed(p)).due.get(c)).toBe('2026-03-18T04:59:59.000Z');
    // Assigning it does not move the deadline.
    await post(pm, `/projects/${p}/cases/assign`, { caseIds: [c], userId: iv1.id });
    await post(pm, `/projects/${p}/cases/assign`, { caseIds: [c], userId: iv2.id });
    expect((await caseRow(c)).due_at!.toISOString()).toBe('2026-03-18T04:59:59.000Z');
  });

  it('counts the exact time or the end of the day, and computes open cases again when the rule changes', async () => {
    const p = await project({ amount: 1, unit: 'days', exactTime: true });
    // Monday 9 March 2026, 10:00 in Lima.
    const c = await newCase(p, { assignedAt: new Date('2026-03-09T15:00:00Z') });
    const done = await newCase(p, {
      assignedAt: new Date('2026-03-09T15:00:00Z'),
      status: 'finalised',
    });
    expect((await listed(p)).due.get(c)).toBe('2026-03-10T15:00:00.000Z');
    const r = await patch(pm, `/projects/${p}`, {
      settings: { fieldwork: { caseExpiry: { amount: 1, unit: 'days', exactTime: false } } },
    });
    expect(r.status).toBe(200);
    // Computed again in the request: Tuesday 23:59:59 in Lima. Finished cases are left alone.
    expect((await caseRow(c)).due_at!.toISOString()).toBe('2026-03-11T04:59:59.000Z');
    expect((await caseRow(done)).due_at).toBeNull();
    // The time zone counts too: the end of Tuesday in Madrid.
    await patch(pm, `/projects/${p}`, { timezone: 'Europe/Madrid' });
    expect((await caseRow(c)).due_at!.toISOString()).toBe('2026-03-10T22:59:59.000Z');
    // Hours, business days: Monday 10:00 + 20 business hours is Tuesday 06:00 (in Madrid: 16:00 Mon).
    await patch(pm, `/projects/${p}`, {
      timezone: 'America/Lima',
      settings: { fieldwork: { caseExpiry: { amount: 20, unit: 'hours', dayKind: 'business' } } },
    });
    expect((await caseRow(c)).due_at!.toISOString()).toBe('2026-03-10T11:00:00.000Z');
    // The change is in the activity log, as any other.
    expect(await auditActions(t.owner, tenant.id)).toContain('project.updated');
    // No deadline at all: none on the cases either.
    await patch(pm, `/projects/${p}`, { settings: { fieldwork: { caseExpiry: null } } });
    expect((await caseRow(c)).due_at).toBeNull();
  });

  it('counts from a date of the project, or to a fixed deadline; unassigned cases expire too', async () => {
    const p = await project({ from: 'date', fromDate: '2026-03-10', amount: 5, exactTime: false });
    const free = await newCase(p);
    const held = await newCase(p, { assignedAt: new Date() });
    const { due } = await listed(p);
    expect(due.get(free)).toBe('2026-03-16T04:59:59.000Z');
    expect(due.get(held)).toBe('2026-03-16T04:59:59.000Z');
    // That date is past: both close as EXPIRED, held or not.
    await expiry.expireAll();
    expect(await caseRow(free)).toMatchObject({ status: 'finalised', disposition: 'EXPIRED' });
    expect(await caseRow(held)).toMatchObject({ status: 'finalised', disposition: 'EXPIRED' });
    const [ev] = (
      (await sql`SELECT details FROM case_events WHERE case_id = ${free} AND type = 'expired'`.execute(
        t.owner,
      )) as { rows: { details: string }[] }
    ).rows;
    expect(JSON.parse(ev!.details)).toMatchObject({
      from: 'date',
      dueAt: '2026-03-16T04:59:59.000Z',
      assignedTo: null,
    });

    const q = await project({ from: 'deadline', fromDate: '2099-12-31', fromTime: '18:00' });
    const c = await newCase(q);
    expect((await listed(q)).due.get(c)).toBe('2099-12-31T23:00:00.000Z');
    expect(await expiry.expireAll()).toBeGreaterThanOrEqual(0);
    expect((await caseRow(c)).status).toBe('fresh');
  });

  it('leaves cases on a device, being called or interviewed, and expires the rest', async () => {
    const p = await project({ from: 'added', amount: 1, unit: 'days' });
    const longAgo = new Date(Date.now() - 10 * DAY);
    const plain = await newCase(p, { createdAt: longAgo });
    const onDevice = await newCase(p, { createdAt: longAgo, assignedAt: longAgo, device: 'tab' });
    const called = await newCase(p, { createdAt: longAgo, assignedAt: longAgo, lockedFor: iv2.id });
    const interviewed = await newCase(p, {
      createdAt: longAgo,
      assignedAt: longAgo,
      status: 'in_progress',
    });
    const recent = await newCase(p, { createdAt: new Date(Date.now() - HOUR) });
    const qid = await createQuestionnaire(t.owner, tenant.id, p, { publish: true });
    const v = await one<{ id: string }>(
      sql`SELECT id FROM questionnaire_versions WHERE questionnaire_id = ${qid}`,
    );
    await sql`INSERT INTO interviews (id, tenant_id, project_id, case_id, questionnaire_version_id,
        mode, interviewer_id, status, language, device_id)
      VALUES (${randomUUID()}, ${tenant.id}, ${p}, ${interviewed}, ${v.id}, 'CAPI', ${iv1.id},
        'in_progress', 'es', 'd1')`.execute(t.owner);
    await expiry.expireAll();
    expect(await caseRow(plain)).toMatchObject({ status: 'finalised', disposition: 'EXPIRED' });
    for (const id of [onDevice, called]) expect((await caseRow(id)).status).toBe('assigned');
    expect((await caseRow(interviewed)).status).toBe('in_progress');
    expect((await caseRow(recent)).status).toBe('fresh');
  });

  it('filters the cases due within 48 hours and the overdue ones by their deadline', async () => {
    const p = await project({ from: 'added', amount: 2, unit: 'days' });
    const soon = await newCase(p, { createdAt: new Date(Date.now() - DAY) });
    const late = await newCase(p, { createdAt: new Date(Date.now() - 3 * DAY), device: 'tab' });
    const far = await newCase(p, { createdAt: new Date(Date.now() + 5 * DAY) });
    const ids = async (quick: string) => [...(await listed(p, { quick })).due.keys()].sort();
    expect(await ids('due_soon')).toEqual([soon]);
    expect(await ids('overdue')).toEqual([late]);
    expect(await ids('due_soon')).not.toContain(far);
    // The dashboard reads the same deadline.
    const risks = await get(pm, `/projects/${p}/live/risks`);
    expect(risks.status, JSON.stringify(risks.body)).toBe(200);
    expect(risks.body.expiringSoon).toBe(1);
  });

  it('gives a reopened case the same period from its reopening', async () => {
    const p = await project({ from: 'added', amount: 1, unit: 'days' });
    const c = await newCase(p, { createdAt: new Date(Date.now() - 10 * DAY) });
    await expiry.expireAll();
    expect((await caseRow(c)).disposition).toBe('EXPIRED');
    const before = Date.now();
    const r = await patch(pm, `/projects/${p}/cases/${c}`, { status: 'fresh' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const row = await caseRow(c);
    expect(row.status).toBe('fresh');
    expect(row.due_at!.getTime()).toBeGreaterThanOrEqual(before + DAY - 1000);
    expect(row.due_at!.getTime()).toBeLessThanOrEqual(Date.now() + DAY + 1000);
    await expiry.expireAll();
    expect((await caseRow(c)).status).toBe('fresh');
    // The detail shows it.
    const d = await get(pm, `/projects/${p}/cases/${c}`);
    expect(d.body.dueAt).toBe(row.due_at!.toISOString());
    expect(d.body.caseExpiry).toMatchObject({ from: 'added', amount: 1 });
  });

  it('keeps projects with the older hours as they were, and lets older clients set them', async () => {
    const p = await createProject(t.owner, tenant.id);
    await setSettings(t.owner, p, { fieldwork: { caseExpiryHours: 48 } });
    const at = new Date(Date.now() - 47 * HOUR);
    const c = await newCase(p, { assignedAt: at });
    const late = await newCase(p, { assignedAt: new Date(Date.now() - 49 * HOUR) });
    const { body, due } = await listed(p);
    expect(due.get(c)).toBe(new Date(at.getTime() + 48 * HOUR).toISOString());
    expect(body).toMatchObject({
      caseExpiryHours: 48,
      caseExpiry: { from: 'assigned', amount: 48 },
    });
    await expiry.expireAll();
    expect((await caseRow(late)).disposition).toBe('EXPIRED');
    expect((await caseRow(c)).status).toBe('assigned');

    // A client that sends only the older hours replaces a newer rule.
    await patch(pm, `/projects/${p}`, {
      settings: { fieldwork: { caseExpiry: { from: 'added', amount: 3 } } },
    });
    const r = await patch(pm, `/projects/${p}`, {
      settings: { fieldwork: { caseExpiryHours: 24 } },
    });
    expect(r.status).toBe(200);
    expect(r.body.settings.fieldwork).toMatchObject({ caseExpiry: null, caseExpiryHours: 24 });
    expect((await caseRow(c)).due_at!.toISOString()).toBe(
      new Date(at.getTime() + 24 * HOUR).toISOString(),
    );
    // And one that sets the rule (here: none) leaves no older hours behind to count again.
    const off = await patch(pm, `/projects/${p}`, {
      settings: { fieldwork: { caseExpiry: null } },
    });
    expect(off.body.settings.fieldwork).toMatchObject({ caseExpiry: null, caseExpiryHours: null });
    expect((await caseRow(c)).due_at).toBeNull();
  });

  it('refuses a rule that does not hold together', async () => {
    const p = await createProject(t.owner, tenant.id);
    const bad = async (caseExpiry: object) =>
      (await patch(pm, `/projects/${p}`, { settings: { fieldwork: { caseExpiry } } })).status;
    expect(await bad({ from: 'date', amount: 2 })).toBe(400);
    expect(await bad({ from: 'added', amount: 0 })).toBe(400);
    expect(await bad({ holidays: ['16/03/2026'] })).toBe(400);
    expect(await bad({ amount: 4000, unit: 'days' })).toBe(400);
    expect(await bad({ from: 'deadline', fromDate: '2026-12-31', amount: 0 })).toBe(200);
  });
});
