import { sampleTable, toCsv } from '@wansurvey/fixtures';
import { ROLE_PERMISSIONS } from '@wansurvey/schema';
import { writeXlsx } from 'hucre/xlsx';
import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ImportMapping } from '../../src/cases/sample-mapping.js';
import { createQuestionnaire } from './fixtures.js';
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

async function xlsx(table: string[][]): Promise<Buffer> {
  const rows = table.map((r, i) =>
    i === 0 ? r : r.map((c) => (/^\d+$/.test(c) && c.length < 6 ? Number(c) : c)),
  );
  return Buffer.from(await writeXlsx({ sheets: [{ name: 'Sample', rows }] }));
}

/** Importing, listing, revealing, assigning and editing cases over HTTP on SQL Server (test/cases.test.ts). */
describe.skipIf(!configured)('SQL Server: cases over HTTP', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  let project: string;
  let pm: Session;
  let supervisor: Session;
  let clerk: Session;
  let interviewer: TestUser;
  let interviewerS: Session;
  let interviewer2: TestUser;
  let base: string;

  beforeAll(async () => {
    t = await bootstrap();
    tenant = await createTenant(t.owner);
    project = await createProject(t.owner, tenant.id);
    pm = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'project_manager' }]),
      tenant.slug,
    );
    supervisor = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'supervisor' }]),
      tenant.slug,
    );
    const clerkUser = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
    clerk = await login(t, clerkUser, tenant.slug);
    interviewer = await createUser(t.owner, tenant.id, [
      { role: 'interviewer', projectId: project },
    ]);
    interviewerS = await login(t, interviewer, tenant.slug);
    interviewer2 = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
    base = `/api/v1/projects/${project}`;
  });
  afterAll(async () => {
    await t?.close();
  });
  const rows = async (q: ReturnType<typeof sql>) =>
    ((await q.execute(t.owner)) as { rows: Record<string, unknown>[] }).rows;
  const caseId = async (externalId: string) =>
    (
      (
        await rows(
          sql`SELECT id FROM cases WHERE project_id = ${project} AND external_id = ${externalId}`,
        )
      )[0]!.id as string
    ).toLowerCase();

  const upload = (s: Session, body: Buffer, name: string) =>
    s.agent.post(`${base}/imports`).set('x-csrf-token', s.csrf).attach('file', body, name);
  const put = (s: Session, path: string, body: object) =>
    s.agent.put(path).set('x-csrf-token', s.csrf).send(body);
  const post = (s: Session, path: string, body: object = {}) =>
    s.agent.post(path).set('x-csrf-token', s.csrf).send(body);

  async function importTable(
    table: string[][],
    mapping: Partial<ImportMapping> = {},
    xlsxFile = false,
  ) {
    const up = xlsxFile
      ? await upload(pm, await xlsx(table), 'sample.xlsx')
      : await upload(pm, Buffer.from(toCsv(table)), 'sample.csv');
    expect(up.status, JSON.stringify(up.body)).toBe(201);
    const m = { ...up.body.suggested, ...mapping };
    const report = await put(pm, `${base}/imports/${up.body.id}/mapping`, m);
    expect(report.status, JSON.stringify(report.body)).toBe(200);
    return { id: up.body.id as string, upload: up.body, report: report.body };
  }

  it('imports an XLSX: map, validate, refuse invalid rows, then commit skipping them', async () => {
    const { id, upload: up, report } = await importTable(sampleTable(30, true), {}, true);
    expect(up.headers[0]).toBe('id');
    expect(up.preview).toHaveLength(20);
    expect(report).toMatchObject({ total: 31, valid: 28, invalid: 3 });

    const refused = await post(pm, `${base}/imports/${id}/commit`);
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe('INVALID_ROWS');

    const csv = await pm.agent.get(`${base}/imports/${id}/report.csv`);
    expect(csv.text).toContain('invalid_email');
    expect(csv.text.split('\n').filter((l) => l.includes('invalid_email'))).toHaveLength(2);

    await put(pm, `${base}/imports/${id}/mapping`, { ...up.suggested, skipInvalid: true });
    const done = await post(pm, `${base}/imports/${id}/commit`);
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ created: 28, updated: 0, skipped: 3 });
    expect((await post(pm, `${base}/imports/${id}/commit`)).status).toBe(409);

    const staged = await rows(
      sql`SELECT COUNT(*) AS n FROM sample_import_rows WHERE import_id = ${id}`,
    );
    expect(Number(staged[0]!.n)).toBe(0);
    const fields = await pm.agent.get(`${base}/sample-fields`);
    expect(fields.body.map((f: { name: string }) => f.name)).toContain('first_name');
    expect(fields.body.find((f: { name: string }) => f.name === 'first_name').pii).toBe(true);
  });

  it('updates existing cases on request and warns about a re-uploaded file', async () => {
    const table = sampleTable(3);
    table[1]![4] = 'Trujillo';
    const up = await upload(pm, Buffer.from(toCsv(table)), 'again.csv');
    const r = await put(pm, `${base}/imports/${up.body.id}/mapping`, {
      ...up.body.suggested,
      existing: 'update',
    });
    expect(r.body).toMatchObject({ existing: 3, toCreate: 0, toUpdate: 3 });
    const done = await post(pm, `${base}/imports/${up.body.id}/commit`);
    expect(done.body).toMatchObject({ created: 0, updated: 3 });
    const [c] = await rows(
      sql`SELECT sample FROM cases WHERE project_id = ${project} AND external_id = 'HH0001'`,
    );
    expect((JSON.parse(c!.sample as string) as { city: string }).city).toBe('Trujillo');
    const again = await upload(pm, Buffer.from(toCsv(table)), 'again.csv');
    expect(again.body.duplicateOf).toBe(up.body.id);
  });

  it('keeps a case edit made while an import updates the same case', async () => {
    const table = sampleTable(3);
    for (const r of table.slice(1)) r[4] = 'Cusco';
    const up = await upload(pm, Buffer.from(toCsv(table)), 'race.csv');
    await put(pm, `${base}/imports/${up.body.id}/mapping`, {
      ...up.body.suggested,
      existing: 'update',
    });
    const ids = await Promise.all(['HH0001', 'HH0002', 'HH0003'].map(caseId));
    // The import (city) and edits of another field of the same cases run at once: each case is
    // locked before it is read, so neither writes over the other from a stale read.
    const [done, ...edits] = await Promise.all([
      post(pm, `${base}/imports/${up.body.id}/commit`),
      ...[0, 1, 2, 3, 4, 5].map((i) =>
        pm.agent
          .patch(`${base}/cases/${ids[i % 3]}`)
          .set('x-csrf-token', pm.csrf)
          .send({ sample: { [`race_${i}`]: `r${i}` } }),
      ),
    ]);
    expect(done!.status, JSON.stringify(done!.body)).toBe(200);
    expect(done!.body).toMatchObject({ created: 0, updated: 3 });
    expect(edits.map((e) => e.status)).toEqual([200, 200, 200, 200, 200, 200]);
    for (const [k, id] of ids.entries()) {
      const [c] = await rows(sql`SELECT sample FROM cases WHERE id = ${id}`);
      expect(JSON.parse(c!.sample as string)).toMatchObject({
        city: 'Cusco',
        [`race_${k}`]: `r${k}`,
        [`race_${k + 3}`]: `r${k + 3}`,
      });
    }
  });

  it('lists cases with counts, search and filters; masks personal data', async () => {
    const list = await pm.agent.get(`${base}/cases`).query({ limit: 10 });
    expect(list.status).toBe(200);
    expect(list.body.total).toBe(28);
    expect(list.body.rows).toHaveLength(10);
    expect(list.body.counts.fresh).toBe(28);
    // Even a project manager sees masked personal fields in lists.
    expect(list.body.rows[0].sample.first_name).toBe('•••');
    expect(list.body.rows[0].sample.region).toEqual(expect.any(Number));

    const region = await pm.agent.get(`${base}/cases`).query({ filter: 'case.region == 1' });
    expect(region.body.total).toBe(region.body.rows.length);
    expect(
      region.body.rows.every((r: { sample: { region: number } }) => r.sample.region === 1),
    ).toBe(true);
    const bad = await pm.agent.get(`${base}/cases`).query({ filter: 'Q1 == 1' });
    expect(bad.status).toBe(400);

    const found = await pm.agent.get(`${base}/cases`).query({ q: 'HH0003' });
    expect(found.body.rows.map((r: { externalId: string }) => r.externalId)).toEqual(['HH0003']);
  });

  it('filters by personal fields only as the viewer sees them', async () => {
    const cid = await caseId('HH0001');
    const shown = await pm.agent.get(`${base}/cases/${cid}`).query({ reveal: 'pii' });
    const name = shown.body.sample.first_name as string;
    const filter = `case.first_name == ${JSON.stringify(name)}`;
    const byPm = await pm.agent.get(`${base}/cases`).query({ filter });
    expect(byPm.body.rows.map((r: { externalId: string }) => r.externalId)).toContain('HH0001');
    // Without `pii.view`, a filter cannot test hidden values one guess at a time.
    await sql`UPDATE tenants SET role_permissions = ${JSON.stringify({
      supervisor: ROLE_PERMISSIONS.supervisor.filter((p) => p !== 'pii.view'),
    })} WHERE id = ${tenant.id}`.execute(t.owner);
    try {
      const bySup = await supervisor.agent.get(`${base}/cases`).query({ filter });
      expect(bySup.status).toBe(200);
      expect(bySup.body.total).toBe(0);
      const preview = await post(supervisor, `${base}/assignments/preview`, { filter });
      expect(preview.body.matching).toBe(0);
    } finally {
      await sql`UPDATE tenants SET role_permissions = '{}' WHERE id = ${tenant.id}`.execute(
        t.owner,
      );
    }
  });

  it('reveals personal data only on request, with an audit entry', async () => {
    const c = { id: await caseId('HH0004') };
    const masked = await pm.agent.get(`${base}/cases/${c.id}`);
    expect(masked.body.contacts[0].value).toBe('•••');
    expect(masked.body.pii).toEqual({ masked: true, canReveal: true, auto: false });
    const shown = await pm.agent.get(`${base}/cases/${c.id}`).query({ reveal: 'pii' });
    expect(shown.body.sample.first_name).toBe('Luis');
    expect(shown.body.contacts.map((x: { value: string }) => x.value)).toContain(
      'luis.4@example.org',
    );
    const audit = await rows(
      sql`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'case.pii_viewed' AND target_id = ${c.id}`,
    );
    expect(Number(audit[0]!.n)).toBe(1);
  });

  it('assigns in bulk only to eligible people; interviewers see only their cases', async () => {
    const ids = (
      await pm.agent.get(`${base}/cases`).query({ filter: 'case.region == 2' })
    ).body.rows.map((r: { id: string }) => r.id);
    const notEligible = await post(supervisor, `${base}/cases/assign`, {
      caseIds: ids,
      userId: (await createUser(t.owner, tenant.id, [{ role: 'reviewer' }])).id,
    });
    expect(notEligible.status).toBe(400);
    expect(notEligible.body.code).toBe('NOT_AN_ASSIGNEE');

    const res = await post(supervisor, `${base}/cases/assign`, {
      caseIds: ids,
      userId: interviewer.id,
    });
    expect(res.body.changed).toBe(ids.length);
    const mine = await interviewerS.agent.get(`${base}/cases`);
    expect(mine.status).toBe(200);
    expect(mine.body.total).toBe(ids.length);
    expect(mine.body.rows.every((r: { status: string }) => r.status === 'assigned')).toBe(true);
    const other = (await pm.agent.get(`${base}/cases`).query({ filter: 'case.region == 1' })).body
      .rows[0].id;
    expect((await interviewerS.agent.get(`${base}/cases/${other}`)).status).toBe(404);

    // Another interviewer has no cases and sees none.
    const none = await clerk.agent.get(`${base}/cases`);
    expect(none.body.total).toBe(0);

    const history = await pm.agent.get(`${base}/cases/${ids[0]}`);
    expect(history.body.history[0]).toMatchObject({ type: 'assigned' });

    const un = await post(supervisor, `${base}/cases/assign`, {
      caseIds: ids.slice(0, 1),
      userId: null,
    });
    expect(un.body.changed).toBe(1);
    const back = await pm.agent.get(`${base}/cases/${ids[0]}`);
    expect(back.body).toMatchObject({ status: 'fresh', assignedTo: null });
  });

  it("orders an interviewer's cases by what to do first and counts what is due", async () => {
    const mine = (await interviewerS.agent.get(`${base}/cases`)).body.rows as {
      id: string;
      externalId: string;
    }[];
    expect(mine.length).toBeGreaterThanOrEqual(3);
    const [done, started, due] = [mine[0]!, mine[1]!, mine.at(-1)!];
    await sql`UPDATE cases SET status = 'finalised', disposition = 'COMPLETE'
      WHERE id = ${done.id}`.execute(t.owner);
    await sql`UPDATE cases SET status = 'in_progress' WHERE id = ${started.id}`.execute(t.owner);
    await sql`UPDATE cases SET next_contact_at = DATEADD(hour, 1, SYSDATETIMEOFFSET())
      WHERE id = ${due.id}`.execute(t.owner);
    try {
      const todo = await interviewerS.agent.get(`${base}/cases`).query({ sort: 'todo' });
      expect(todo.status).toBe(200);
      const order = todo.body.rows.map((r: { externalId: string }) => r.externalId);
      expect(order[0]).toBe(due.externalId);
      expect(order[1]).toBe(started.externalId);
      expect(order.at(-1)).toBe(done.externalId);
      expect(todo.body.rows[0].nextContactAt).toBeTruthy();
      expect(todo.body).toMatchObject({ due: 1, returned: 0, completed: 1 });
    } finally {
      await sql`UPDATE cases SET status = 'assigned', disposition = NULL, next_contact_at = NULL
        WHERE id IN (${done.id}, ${started.id}, ${due.id})`.execute(t.owner);
    }
  });

  it('assignment rules pick up matching unassigned cases, respecting quotas', async () => {
    const rule = await post(pm, `${base}/assignments`, {
      userId: interviewer2.id,
      name: 'Region 3',
      filter: 'case.region == 3',
      quota: 4,
    });
    expect(rule.status, JSON.stringify(rule.body)).toBe(201);
    expect(
      (await post(pm, `${base}/assignments`, { userId: interviewer2.id, filter: 'Q1 == 1' }))
        .status,
    ).toBe(400);
    const preview = await post(pm, `${base}/assignments/preview`, { filter: 'case.region == 3' });
    expect(preview.body.matching).toBeGreaterThan(4);

    // A rule may quote a person's data, and the audit log cannot be erased: it keeps the fields the
    // rule reads, its length and a fingerprint, not its text.
    const quoting = 'case.region == 99 and case.first_name == "Rosa Quispe"';
    const none = await post(pm, `${base}/cases/assign`, {
      filter: quoting,
      userId: interviewer2.id,
    });
    expect(none.status, JSON.stringify(none.body)).toBe(200);
    const logged = await rows(
      sql`SELECT action, details FROM audit_log WHERE tenant_id = ${tenant.id}
            AND action IN ('cases.assigned', 'assignment.created') ORDER BY at DESC, id DESC`,
    );
    const assigned = logged.find((l) => l.action === 'cases.assigned')!;
    expect(assigned.details).not.toContain('Rosa');
    expect(JSON.parse(assigned.details as string).filter).toEqual({
      fields: ['case.first_name', 'case.region'],
      length: quoting.length,
      sha256: createHash('sha256').update(quoting).digest('hex'),
    });
    const created = logged.find((l) => l.action === 'assignment.created')!;
    expect(JSON.parse(created.details as string).filter).toMatchObject({
      fields: ['case.region'],
      length: 'case.region == 3'.length,
    });

    const applied = await post(pm, `${base}/assignments/apply`, {});
    expect(applied.body.assigned).toBe(4);
    const rules = await pm.agent.get(`${base}/assignments`);
    expect(rules.body[0]).toMatchObject({ assignedToUser: 4 });

    // New imports are assigned on commit while the quota allows.
    await sql`UPDATE assignments SET quota = NULL WHERE id = ${rule.body.id}`.execute(t.owner);
    const table = [
      [...sampleTable(0)[0]!],
      ['NEW1', 'Ana', 'Q', '3', 'Cusco', '30', '987654321', 'a@example.org', '0'],
    ];
    const { id } = await importTable(table);
    const done = await post(pm, `${base}/imports/${id}/commit`);
    expect(done.body).toMatchObject({ created: 1, assigned: 1 });
    const ppl = await pm.agent.get(`${base}/assignees`);
    const i2 = ppl.body.find((p: { userId: string }) => p.userId === interviewer2.id);
    expect(i2.workload.assigned).toBeGreaterThan(4);
  });

  it('says which assignees interview and which only key paper forms', async () => {
    const of = async () =>
      (await pm.agent.get(`${base}/assignees`).expect(200)).body.find(
        (p: { userId: string }) => p.userId === interviewer2.id,
      );
    expect(await of()).toMatchObject({ roles: ['interviewer'], interviews: true });
    // A data-entry clerk: the role keys forms but does not interview.
    await sql`UPDATE tenants SET role_permissions = ${JSON.stringify({
      interviewer: ROLE_PERMISSIONS.interviewer.filter((p) => p !== 'interviews.conduct'),
    })} WHERE id = ${tenant.id}`.execute(t.owner);
    try {
      expect(await of()).toMatchObject({ roles: ['interviewer'], interviews: false });
    } finally {
      await sql`UPDATE tenants SET role_permissions = '{}' WHERE id = ${tenant.id}`.execute(
        t.owner,
      );
    }
  });

  it('edits cases with history; case history cannot be changed', async () => {
    const c = { id: await caseId('HH0010') };
    // Two edits of different sample fields at once both stay (the case is locked first).
    const edits = await Promise.all(
      [0, 1, 2, 3].map((i) =>
        pm.agent
          .patch(`${base}/cases/${c.id}`)
          .set('x-csrf-token', pm.csrf)
          .send({ sample: { [`note_${i}`]: `n${i}` } }),
      ),
    );
    expect(edits.map((e) => e.status)).toEqual([200, 200, 200, 200]);
    const [stored] = await rows(sql`SELECT sample FROM cases WHERE id = ${c.id}`);
    expect(JSON.parse(stored!.sample as string)).toMatchObject({
      note_0: 'n0',
      note_1: 'n1',
      note_2: 'n2',
      note_3: 'n3',
    });
    const r = await pm.agent
      .patch(`${base}/cases/${c.id}`)
      .set('x-csrf-token', pm.csrf)
      .send({ priority: 9, status: 'withdrawn', reason: '  Vivienda desocupada ' });
    expect(r.body).toMatchObject({ priority: 9, status: 'withdrawn' });
    // The reason given goes with the change of status in the case's history.
    const [moved] = await rows(
      sql`SELECT details FROM case_events WHERE case_id = ${c.id} AND type = 'status_changed'`,
    );
    expect(JSON.parse(moved!.details as string)).toMatchObject({
      to: 'withdrawn',
      reason: 'Vivienda desocupada',
      fields: ['priority', 'status'],
    });
    const assign = await post(supervisor, `${base}/cases/assign`, {
      caseIds: [c!.id],
      userId: interviewer.id,
    });
    expect(assign.body).toMatchObject({ changed: 0, skipped: 1 });
    await expect(
      sql`UPDATE case_events SET type = 'x' WHERE case_id = ${c.id}`.execute(t.owner),
    ).rejects.toThrow(/append-only/);
  });

  it('corrects sample fields, keeping the old value of those that are not personal', async () => {
    const id = await caseId('HH0011');
    const patch = (s: Session, sample: object) =>
      s.agent.patch(`${base}/cases/${id}`).set('x-csrf-token', s.csrf).send({ sample });
    const r = await patch(pm, { city: 'Villa Nueva', first_name: 'Rosa María' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const shown = await pm.agent.get(`${base}/cases/${id}`).query({ reveal: 'pii' });
    expect(shown.body.sample).toMatchObject({ city: 'Villa Nueva', first_name: 'Rosa María' });
    // The history has what the city said before; a personal field is only named.
    const events = await rows(
      sql`SELECT details FROM case_events WHERE case_id = ${id} AND type = 'edited' ORDER BY at`,
    );
    const details = JSON.parse(events.at(-1)!.details as string);
    expect(details.sample.city).toEqual({ from: expect.any(String), to: 'Villa Nueva' });
    expect(details.sample.first_name).toEqual({ personal: true });
    expect(JSON.stringify(details)).not.toContain('Rosa');
    // Without `pii.view` a personal field cannot be written over; the others can.
    await sql`UPDATE tenants SET role_permissions = ${JSON.stringify({
      project_manager: ROLE_PERMISSIONS.project_manager.filter((p) => p !== 'pii.view'),
    })} WHERE id = ${tenant.id}`.execute(t.owner);
    try {
      const refused = await patch(pm, { first_name: 'Otra' });
      expect(refused.status).toBe(403);
      expect(refused.body).toMatchObject({ code: 'FORBIDDEN', fields: ['first_name'] });
      expect((await patch(pm, { city: 'Cusco' })).status).toBe(200);
    } finally {
      await sql`UPDATE tenants SET role_permissions = '{}' WHERE id = ${tenant.id}`.execute(
        t.owner,
      );
    }
    // Nor on a case whose personal data was erased.
    await sql`UPDATE cases SET anonymised_at = SYSDATETIMEOFFSET() WHERE id = ${id}`.execute(
      t.owner,
    );
    const erased = await patch(pm, { first_name: 'Otra' });
    expect(erased.status).toBe(409);
    expect(erased.body.code).toBe('CASE_ERASED');
  });

  const patchProject = (s: Session, settings: object) =>
    s.agent.patch(`/api/v1/projects/${project}`).set('x-csrf-token', s.csrf).send({ settings });
  const autoViews = async (userId: string) =>
    (
      await rows(sql`SELECT target_id FROM audit_log WHERE action = 'case.pii_viewed'
        AND actor_user_id = ${userId} AND JSON_VALUE(details, '$.auto') = 'true'`)
    ).map((r) => (r.target_id as string).toLowerCase());

  it('shows interviewers the personal data of their cases, recording the first view of each', async () => {
    await sql`UPDATE projects SET languages = '["en","es"]', timezone = 'America/Lima' WHERE id = ${project}`.execute(
      t.owner,
    );
    const project0 = await pm.agent.get(`/api/v1/projects/${project}`);
    expect(project0.body.settings).toMatchObject({
      revealToInterviewers: true,
      assignmentMode: 'assigned',
    });
    const list = await interviewerS.agent.get(`${base}/cases`);
    expect(list.body.total).toBeGreaterThan(0);
    expect(
      list.body.rows.every(
        (r: { sample: { first_name: string } }) => r.sample.first_name !== '•••',
      ),
    ).toBe(true);
    const seen = await autoViews(interviewer.id);
    expect(new Set(seen).size).toBe(seen.length);
    // Every case listed to them is recorded (including ones they held earlier in this file).
    expect(seen).toEqual(expect.arrayContaining(list.body.rows.map((r: { id: string }) => r.id)));

    const id = list.body.rows[0].id as string;
    const d1 = await interviewerS.agent.get(`${base}/cases/${id}`);
    await interviewerS.agent.get(`${base}/cases/${id}`);
    expect(d1.body.pii).toEqual({ masked: false, canReveal: false, auto: true });
    expect(d1.body.contacts[0].value).not.toBe('•••');
    expect((await autoViews(interviewer.id)).filter((x) => x === id)).toHaveLength(1);
    // Supervisors and managers still reveal case by case.
    const byPm = await pm.agent.get(`${base}/cases/${id}`);
    expect(byPm.body.pii.masked).toBe(true);

    // Only project managers and admins change settings; unknown keys are refused.
    expect((await patchProject(supervisor, { revealToInterviewers: false })).status).toBe(403);
    expect((await patchProject(pm, { revealAll: true })).status).toBe(400);
    const off = await patchProject(pm, { revealToInterviewers: false });
    expect(off.body.settings).toMatchObject({
      revealToInterviewers: false,
      assignmentMode: 'assigned',
    });
    // Other project fields are left alone.
    expect(off.body).toMatchObject({ languages: ['en', 'es'], timezone: 'America/Lima' });
    const masked = await interviewerS.agent.get(`${base}/cases/${id}`);
    expect(masked.body.pii).toEqual({ masked: true, canReveal: true, auto: false });
    expect((await interviewerS.agent.get(`${base}/cases`)).body.rows[0].sample.first_name).toBe(
      '•••',
    );
    await patchProject(pm, { revealToInterviewers: true });
  });

  it('pool mode: free cases are open to interviewers, the first claim wins', async () => {
    const free = (
      await pm.agent.get(`${base}/cases`).query({ assignedTo: 'none', status: 'fresh' })
    ).body.rows as { id: string }[];
    expect(free.length).toBeGreaterThan(1);
    const notPool = await post(interviewerS, `${base}/cases/${free[0]!.id}/claim`);
    expect(notPool.status).toBe(400);
    expect(notPool.body.code).toBe('NOT_POOL');
    expect((await interviewerS.agent.get(`${base}/cases/${free[0]!.id}`)).status).toBe(404);

    const on = await patchProject(pm, { assignmentMode: 'pool' });
    expect(on.body.settings.assignmentMode).toBe('pool');
    const other = await login(t, interviewer2, tenant.slug);
    const visible = await interviewerS.agent.get(`${base}/cases`).query({ limit: 200 });
    expect(visible.body.assignmentMode).toBe('pool');
    const ids = visible.body.rows.map((r: { id: string }) => r.id);
    expect(ids).toEqual(expect.arrayContaining(free.map((f) => f.id)));
    // Free cases are not theirs yet: masked, and no view is recorded.
    const freeRow = visible.body.rows.find((r: { id: string }) => r.id === free[0]!.id);
    expect(freeRow.sample.first_name).toBe('•••');
    expect(await autoViews(interviewer.id)).not.toContain(free[0]!.id);
    const before = await interviewerS.agent.get(`${base}/cases/${free[0]!.id}`);
    expect(before.body).toMatchObject({ canClaim: true, canRelease: false });
    expect(before.body.pii.masked).toBe(true);

    const target = free[0]!.id;
    // Roles that do not work cases may neither claim nor release.
    const reviewer = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'reviewer' }]),
      tenant.slug,
    );
    expect((await post(reviewer, `${base}/cases/${target}/claim`)).status).toBe(403);
    expect((await post(reviewer, `${base}/cases/${target}/release`)).status).toBe(403);
    const [a, b] = await Promise.all([
      post(interviewerS, `${base}/cases/${target}/claim`),
      post(other, `${base}/cases/${target}/claim`),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const loser = a.status === 409 ? a : b;
    expect(loser.body.code).toBe('ALREADY_TAKEN');
    const [winner, winnerUser, loserS] =
      a.status === 200 ? [interviewerS, interviewer, other] : [other, interviewer2, interviewerS];
    expect((await loserS.agent.get(`${base}/cases/${target}`)).status).toBe(404);
    const held = await winner.agent.get(`${base}/cases/${target}`);
    expect(held.body).toMatchObject({
      status: 'assigned',
      assignedTo: winnerUser.id,
      canRelease: true,
      canClaim: false,
    });
    expect(held.body.history[0]).toMatchObject({ type: 'claimed' });
    // The winner's retry (its first answer lost) answers as the first did, recording nothing.
    const again = await post(winner, `${base}/cases/${target}/claim`);
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ claimed: true });
    const heldAgain = await winner.agent.get(`${base}/cases/${target}`);
    expect(
      heldAgain.body.history.filter((h: { type: string }) => h.type === 'claimed'),
    ).toHaveLength(1);

    // Someone else's case cannot be released by another interviewer; the holder can.
    expect((await post(loserS, `${base}/cases/${target}/release`)).status).toBe(404);
    const rel = await post(winner, `${base}/cases/${target}/release`);
    expect(rel.body).toEqual({ released: true });
    const back = await pm.agent.get(`${base}/cases/${target}`);
    expect(back.body).toMatchObject({ status: 'fresh', assignedTo: null });
    expect(back.body.history[0]).toMatchObject({ type: 'released' });
    const audit = await rows(
      sql`SELECT action FROM audit_log WHERE target_id = ${target} AND action IN ('case.claimed', 'case.released')`,
    );
    expect(audit.map((r) => r.action).sort()).toEqual(['case.claimed', 'case.released']);

    // Imports do not run the rules in pool mode.
    const table = [
      [...sampleTable(0)[0]!],
      ['POOL1', 'Eva', 'R', '3', 'Cusco', '41', '987654322', 'e@example.org', '0'],
    ];
    const { id } = await importTable(table);
    const done = await post(pm, `${base}/imports/${id}/commit`);
    expect(done.body).toMatchObject({ created: 1, assigned: 0 });
    await patchProject(pm, { assignmentMode: 'assigned' });
  });

  it('previews and shares out by capacity, productivity and the fair method', async () => {
    const ids = (await pm.agent.get(`${base}/cases`).query({ pageSize: 200 })).body.rows
      .filter((r: { status: string }) => r.status === 'fresh' || r.status === 'assigned')
      .map((r: { id: string }) => r.id);
    expect(ids.length).toBeGreaterThan(2);
    const people = [interviewer.id, interviewer2.id];
    const preview = (body: object) =>
      post(pm, `${base}/cases/distribute/preview`, { caseIds: ids, userIds: people, ...body });
    type Row = { userId: string; receive: number; limit: number | null };
    const by = (rows: Row[]): Record<string, Row> =>
      Object.fromEntries(rows.map((r) => [r.userId, r]));

    // Manual weights 3 to 1.
    const manual = await preview({
      method: 'capacity',
      weights: { [people[0]!]: 3, [people[1]!]: 1 },
    });
    expect(manual.status, JSON.stringify(manual.body)).toBe(200);
    const m = by(manual.body.rows);
    expect(m[people[0]!]!.receive + m[people[1]!]!.receive).toBe(ids.length);
    expect(m[people[0]!]!.receive).toBe(Math.round((ids.length * 3) / 4));
    expect(m[people[0]!]!).toMatchObject({ source: 'manual', share: 0.75 });

    // From goals: one person has a goal of their own, the other shares the team's.
    const day = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
    const goal = (userId: string | null, target: number) =>
      post(pm, `/api/v1/projects/${project}/goals`, {
        userId,
        frequency: 'daily',
        startsOn: day(-2),
        endsOn: day(2),
        target,
      }).expect(201);
    const g1 = await goal(people[0]!, 6);
    const g2 = await goal(null, 4);
    const goals = by((await preview({ method: 'capacity' })).body.rows);
    expect(goals[people[0]!]!).toMatchObject({ source: 'goal', weight: 6 });
    expect(goals[people[1]!]!).toMatchObject({ source: 'team_goal', weight: 2 });
    for (const g of [g1, g2])
      await pm.agent
        .delete(`/api/v1/projects/${project}/goals/${g.body.id}`)
        .set('x-csrf-token', pm.csrf)
        .expect(200);

    // No interviews yet: productivity weighs everyone the same.
    const perf = by((await preview({ method: 'performance', days: 30 })).body.rows);
    expect(perf[people[0]!]!).toMatchObject({ source: 'output', weight: 1 });
    expect(Math.abs(perf[people[0]!]!.receive - perf[people[1]!]!.receive)).toBeLessThanOrEqual(1);

    // The fair method with a cap of 1 open case: the rest stays free.
    const fair = await preview({ method: 'fair', cap: 1 });
    const f = by(fair.body.rows);
    expect(f[people[0]!]!.limit).toBeLessThanOrEqual(1);
    expect(fair.body.free).toBe(ids.length - f[people[0]!]!.receive - f[people[1]!]!.receive);

    // A preview assigns nothing; the share-out does, and says what stayed free.
    const done = await post(pm, `${base}/cases/distribute`, {
      caseIds: ids,
      userIds: people,
      method: 'capacity',
      weights: { [people[0]!]: 3, [people[1]!]: 1 },
    });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body.perPerson[people[0]!]).toBe(m[people[0]!]!.receive);
    expect(done.body.free).toBe(0);
    expect(
      (await post(interviewerS, `${base}/cases/distribute/preview`, { userIds: people })).status,
    ).toBe(403);
  });

  it('distributes cases at random and evenly among the people chosen', async () => {
    const ids = (await pm.agent.get(`${base}/cases`).query({ pageSize: 200 })).body.rows
      .filter((r: { status: string }) => r.status === 'fresh' || r.status === 'assigned')
      .map((r: { id: string }) => r.id);
    expect(ids.length).toBeGreaterThan(2);
    const res = await post(supervisor, `${base}/cases/distribute`, {
      caseIds: ids,
      userIds: [interviewer.id, interviewer2.id],
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const counts = Object.values(res.body.perPerson as Record<string, number>);
    expect(counts.reduce((a, b) => a + b, 0)).toBe(ids.length);
    expect(Math.abs(counts[0]! - counts[1]!)).toBeLessThanOrEqual(1);
    expect(
      (
        await post(interviewerS, `${base}/cases/distribute`, {
          caseIds: ids,
          userIds: [interviewer.id],
        })
      ).status,
    ).toBe(403);
  });

  it('a share-out does not take a case claimed while it ran', async () => {
    const other = await createProject(t.owner, tenant.id);
    const ids = [randomUUID(), randomUUID()];
    for (const [i, id] of ids.entries())
      await sql`INSERT INTO cases (id, tenant_id, project_id, external_id, sample, status)
        VALUES (${id}, ${tenant.id}, ${other}, ${'R' + i}, '{}', 'fresh')`.execute(t.owner);
    // An interviewer's claim of the first case, not committed yet.
    let commit!: () => void;
    const go = new Promise<void>((ok) => (commit = ok));
    let locked!: () => void;
    const held = new Promise<void>((ok) => (locked = ok));
    const claim = t.owner.transaction().execute(async (x) => {
      await sql`UPDATE cases SET assigned_to = ${interviewer.id}, status = 'assigned' WHERE id = ${ids[0]!}`.execute(
        x,
      );
      locked();
      await go;
    });
    await held;
    const share = post(supervisor, `/api/v1/projects/${other}/cases/distribute`, {
      userIds: [interviewer2.id],
    }).then((r) => r);
    await new Promise((ok) => setTimeout(ok, 300));
    commit();
    await claim;
    const res = await share;
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // SQL Server skips a locked row, so the plan holds only the free one: one case changes
    // hands.
    expect(res.body.perPerson[interviewer2.id]).toBeGreaterThanOrEqual(1);
    expect(res.body.changed).toBe(1);
    const owners = await rows(
      sql`SELECT id, assigned_to FROM cases WHERE project_id = ${other} ORDER BY external_id`,
    );
    expect(owners.map((r) => (r.assigned_to as string).toLowerCase())).toEqual([
      interviewer.id,
      interviewer2.id,
    ]);
  });

  it('moves the not-started cases of one person to another; assignees carry their teams', async () => {
    const other = await createProject(t.owner, tenant.id);
    const ids = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const statuses = ['assigned', 'assigned', 'in_progress', 'fresh'];
    for (const [i, id] of ids.entries())
      await sql`INSERT INTO cases (id, tenant_id, project_id, external_id, sample, status, assigned_to)
        VALUES (${id}, ${tenant.id}, ${other}, ${'M' + i}, '{}', ${statuses[i]!},
          ${statuses[i] === 'fresh' ? null : interviewer.id})`.execute(t.owner);
    const team = randomUUID();
    await sql`INSERT INTO teams (id, tenant_id, name) VALUES (${team}, ${tenant.id}, 'Cuadrilla Norte')`.execute(
      t.owner,
    );
    await sql`INSERT INTO team_members (team_id, user_id, tenant_id) VALUES (${team}, ${interviewer2.id}, ${tenant.id})`.execute(
      t.owner,
    );
    const ppl = await pm.agent.get(`/api/v1/projects/${other}/assignees`);
    expect(ppl.status).toBe(200);
    const i2 = ppl.body.find((p: { userId: string }) => p.userId === interviewer2.id);
    expect(i2.teams).toEqual([{ id: team, name: 'Cuadrilla Norte' }]);

    const url = `/api/v1/projects/${other}/cases/assign`;
    // Not to themselves, and not mixed with a list.
    expect(
      (await post(supervisor, url, { fromUserId: interviewer.id, userId: interviewer.id })).status,
    ).toBe(400);
    expect(
      (
        await post(supervisor, url, {
          fromUserId: interviewer.id,
          caseIds: ids,
          userId: interviewer2.id,
        })
      ).status,
    ).toBe(400);
    const res = await post(supervisor, url, {
      fromUserId: interviewer.id,
      userId: interviewer2.id,
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.changed).toBe(2);
    const after = await rows(
      sql`SELECT assigned_to FROM cases WHERE project_id = ${other} ORDER BY external_id`,
    );
    // The interview already started stays; the free case is not touched.
    expect(after.map((r) => (r.assigned_to as string | null)?.toLowerCase() ?? null)).toEqual([
      interviewer2.id,
      interviewer2.id,
      interviewer.id,
      null,
    ]);
    expect(
      (await post(interviewerS, url, { fromUserId: interviewer2.id, userId: interviewer.id }))
        .status,
    ).toBe(403);
    // Handing out a list: the log says whose cases they were, per person (the free one and
    // those already theirs do not count).
    const all = await post(supervisor, url, { caseIds: ids, userId: interviewer2.id });
    expect(all.body.changed, JSON.stringify(all.body)).toBe(2);
    const [entry] = await rows(
      sql`SELECT TOP 1 details FROM audit_log WHERE action = 'cases.assigned' AND target_id = ${other}
        ORDER BY at DESC, id DESC`,
    );
    expect(JSON.parse(entry!.details as string)).toMatchObject({
      to: interviewer2.id,
      count: 2,
      from: { [interviewer.id]: 1 },
    });
  });

  it('filters by team, deadline and untried cases; the workload has field figures; exhausted cases reopen', async () => {
    const other = await createProject(t.owner, tenant.id);
    await sql`UPDATE projects SET settings = ${JSON.stringify({
      fieldwork: { caseExpiryHours: 72 },
      cati: { maxAttempts: 2 },
    })} WHERE id = ${other}`.execute(t.owner);
    const iv3 = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
    const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
    // F0 overdue, F1 due within 48 h, F2 untried and far from its deadline, F3 exhausted.
    const spec = [
      { status: 'assigned', at: hoursAgo(80), who: iv3.id, attempts: 1 },
      { status: 'in_progress', at: hoursAgo(30), who: iv3.id, attempts: 0 },
      { status: 'assigned', at: hoursAgo(1), who: interviewer2.id, attempts: 0 },
      { status: 'finalised', at: hoursAgo(5), who: interviewer2.id, attempts: 2 },
    ];
    const ids = spec.map(() => randomUUID());
    for (const [i, c] of spec.entries())
      await sql`INSERT INTO cases (id, tenant_id, project_id, external_id, sample, status, assigned_to,
          assigned_at, attempts, disposition, closure, next_contact_at)
        VALUES (${ids[i]!}, ${tenant.id}, ${other}, ${'F' + i}, '{}', ${c.status}, ${c.who},
          CAST(${c.at} AS datetimeoffset(3)), ${c.attempts},
          ${c.status === 'finalised' ? 'NON_CONTACT' : null},
          ${c.status === 'finalised' ? 'attempts_exhausted' : null},
          ${i === 0 ? sql`DATEADD(hour, 2, SYSDATETIMEOFFSET())` : null})`.execute(t.owner);
    await sql`INSERT INTO call_attempts (id, tenant_id, project_id, case_id, interviewer_id, started_at)
      VALUES (${randomUUID()}, ${tenant.id}, ${other}, ${ids[0]!}, ${iv3.id}, SYSDATETIMEOFFSET())`.execute(
      t.owner,
    );
    await sql`INSERT INTO call_attempts (id, tenant_id, project_id, case_id, interviewer_id, started_at)
      VALUES (${randomUUID()}, ${tenant.id}, ${other}, ${ids[3]!}, ${interviewer2.id}, SYSDATETIMEOFFSET())`.execute(
      t.owner,
    );
    const team = randomUUID();
    await sql`INSERT INTO teams (id, tenant_id, name) VALUES (${team}, ${tenant.id}, 'Turno tarde')`.execute(
      t.owner,
    );
    await sql`INSERT INTO team_members (team_id, user_id, tenant_id) VALUES (${team}, ${interviewer2.id}, ${tenant.id})`.execute(
      t.owner,
    );
    const url = `/api/v1/projects/${other}/cases`;
    const ext = async (s: Session, q: Record<string, string>) => {
      const r = await s.agent.get(url).query(q);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      return r.body.rows.map((x: { externalId: string }) => x.externalId).sort();
    };
    expect(await ext(supervisor, { quick: 'overdue' })).toEqual(['F0']);
    expect(await ext(supervisor, { quick: 'due_soon' })).toEqual(['F1']);
    expect(await ext(supervisor, { quick: 'no_attempt' })).toEqual(['F2']);
    // interviewer2 is in the team.
    expect(await ext(supervisor, { team })).toEqual(['F2', 'F3']);
    // An interviewer's own list ignores the team.
    const i2s = await login(t, interviewer2, tenant.slug);
    expect(await ext(i2s, { team: randomUUID() })).toEqual(['F2', 'F3']);
    expect((await supervisor.agent.get(url).query({ quick: 'late' })).status).toBe(400);

    // interviewer2 completed an interview a minute ago: today, in the project's time zone.
    const qid = await createQuestionnaire(t.owner, tenant.id, other, { publish: true });
    const [version] = (
      await sql<{
        id: string;
      }>`SELECT id FROM questionnaire_versions WHERE questionnaire_id = ${qid}`.execute(t.owner)
    ).rows;
    // On a case of its own (F4): an interview counts as an attempt on its case.
    const reviewed = randomUUID();
    await sql`INSERT INTO cases (id, tenant_id, project_id, external_id, sample, status, assigned_to,
        assigned_at)
      VALUES (${reviewed}, ${tenant.id}, ${other}, 'F4', '{}', 'finalised', ${interviewer2.id},
        SYSDATETIMEOFFSET())`.execute(t.owner);
    await sql`INSERT INTO interviews (id, tenant_id, project_id, case_id, questionnaire_version_id,
        mode, interviewer_id, status, disposition, language, device_id, submitted_at)
      VALUES (${randomUUID()}, ${tenant.id}, ${other}, ${reviewed}, ${version?.id}, 'CAPI',
        ${interviewer2.id}, 'submitted', 'COMPLETE', 'es', 'dev-load',
        DATEADD(minute, -1, SYSDATETIMEOFFSET()))`.execute(t.owner);
    // Its case shows the interview waiting for review; the others have none.
    const listed = await supervisor.agent.get(url);
    const reviewOf = (ext: string) =>
      listed.body.rows.find((r: { externalId: string }) => r.externalId === ext)?.review;
    expect(reviewOf('F4')).toBe('pending');
    expect(reviewOf('F0')).toBeNull();

    const ppl = await supervisor.agent.get(`/api/v1/projects/${other}/assignees`);
    expect(ppl.status).toBe(200);
    const i1 = ppl.body.find((p: { userId: string }) => p.userId === iv3.id);
    expect(i1).toMatchObject({ overdue: 1, callbacks: 1, completesToday: 0 });
    expect(i1.lastContactAt).toBeTruthy();
    const i2 = ppl.body.find((p: { userId: string }) => p.userId === interviewer2.id);
    expect(i2).toMatchObject({ overdue: 0, callbacks: 0, completesToday: 1 });

    // The exhausted case: whoever runs the project sees the limit and gives it a new round; a
    // supervisor sees the limit but is not offered the reopening, nor allowed it.
    const detail = await pm.agent.get(`${url}/${ids[3]}`);
    expect(detail.body).toMatchObject({ attempts: 2, maxAttempts: 2, canReopenAttempts: true });
    expect((await supervisor.agent.get(`${url}/${ids[3]}`)).body).toMatchObject({
      maxAttempts: 2,
      canReopenAttempts: false,
    });
    expect((await pm.agent.get(`${url}/${ids[0]}`)).body.canReopenAttempts).toBe(false);
    expect((await post(interviewerS, `${url}/${ids[0]}/reopen-attempts`)).status).toBe(403);
    expect((await post(supervisor, `${url}/${ids[3]}/reopen-attempts`)).status).toBe(403);
    expect((await post(pm, `${url}/${ids[0]}/reopen-attempts`)).status).toBe(400);
    const re = await post(pm, `${url}/${ids[3]}/reopen-attempts`);
    expect(re.status, JSON.stringify(re.body)).toBe(200);
    const [after] = await rows(
      sql`SELECT status, disposition, attempts, assigned_to FROM cases WHERE id = ${ids[3]!}`,
    );
    expect(after).toMatchObject({ status: 'assigned', disposition: null, attempts: 0 });
    expect((after!.assigned_to as string).toLowerCase()).toBe(interviewer2.id);
    const audit = await rows(
      sql`SELECT details FROM audit_log WHERE target_id = ${ids[3]!} AND action = 'case.updated'`,
    );
    expect(JSON.parse(audit[0]!.details as string)).toMatchObject({
      reopened: 'attempts',
      previousAttempts: 2,
    });
    expect((await post(pm, `${url}/${ids[3]}/reopen-attempts`)).status).toBe(400);
    // Its deadline counts from the reopening, and its calls keep it out of "not tried yet".
    expect(await ext(supervisor, { quick: 'overdue' })).toEqual(['F0']);
    expect(await ext(supervisor, { quick: 'no_attempt' })).toEqual(['F2']);
    // No deadline left behind for the expiry job of other tests sharing the database.
    await sql`UPDATE projects SET settings = '{}' WHERE id = ${other}`.execute(t.owner);
  });

  it('keeps cases inside their tenant', async () => {
    const other = await createTenant(t.owner);
    const s = await login(t, await createUser(t.owner, other.id, [{ role: 'admin' }]), other.slug);
    expect((await s.agent.get(`${base}/cases`)).status).toBe(404);
  });
});
