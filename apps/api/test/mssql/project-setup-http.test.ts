import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { household } from '@wansurvey/fixtures';
import { SETUP_STEPS, type SetupStatus } from '@wansurvey/schema';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sha256Hex } from '../../src/common/crypto.js';
import { createQuestionnaire, get, newCase, patch, post } from './fixtures.js';
import {
  auditActions,
  bootstrap,
  configured,
  createTenant,
  createUser,
  login,
  unique,
  type MssqlTestApp,
  type Session,
} from './harness.js';

/**
 * The project setup wizard (ADR 0003): the state of each step, confirming and skipping, the
 * draft that does no fieldwork, opening it, and the migration that opened drafts already working.
 */
describe.skipIf(!configured)('SQL Server: project setup wizard', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  let pm: Session;
  let pmId: string;

  const status = async (id: string): Promise<SetupStatus> => {
    const res = await get(pm, `/projects/${id}/setup`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as SetupStatus;
  };
  const stateOf = (s: SetupStatus) => Object.fromEntries(s.steps.map((x) => [x.step, x.state]));
  const missingOf = (s: SetupStatus, step: string) =>
    s.steps.find((x) => x.step === step)?.missing ?? [];
  const newProject = async (modesEnabled: string[]) => {
    const res = await post(pm, '/projects', { name: 'Setup', code: unique('S'), modesEnabled });
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    expect(res.body.status).toBe('draft');
    return res.body.id as string;
  };
  const interviewerIn = async (project: string) =>
    createUser(t.owner, tenant.id, [{ role: 'interviewer', projectId: project }]);

  beforeAll(async () => {
    t = await bootstrap();
    tenant = await createTenant(t.owner);
    const user = await createUser(t.owner, tenant.id, [{ role: 'project_manager' }]);
    pmId = user.id;
    pm = await login(t, user, tenant.slug);
  });
  afterAll(async () => {
    await t?.close();
  });

  it('walks a telephone project from nothing to ready, then opens it', async () => {
    const id = await newProject(['CATI']);
    let s = await status(id);
    expect(s.steps.map((x) => x.step)).toEqual([...SETUP_STEPS]);
    expect(stateOf(s)).toEqual({
      settings: 'todo',
      members: 'todo',
      questionnaire: 'todo',
      sample: 'todo',
      web: 'not_needed',
      calling: 'todo',
      assignment: 'todo',
      devices: 'not_needed',
      paper: 'not_needed',
      test: 'todo',
      open: 'todo',
    });
    expect(missingOf(s, 'settings')).toEqual(['dates', 'basis_phone']);
    expect(missingOf(s, 'members')).toEqual(['interviewer']);
    expect(missingOf(s, 'questionnaire')).toEqual(['published']);
    expect(missingOf(s, 'assignment')).toEqual(['cases']);
    expect(missingOf(s, 'open')).toEqual(['steps']);
    expect(s).toMatchObject({ ready: false, next: 'settings' });

    // The settings: dates and the basis for calling, as stored (not the defaults).
    expect(
      (
        await patch(pm, `/projects/${id}`, {
          settings: {
            fieldwork: { startsOn: '2027-01-10', endsOn: '2027-02-10' },
            contactBasis: { phone: 'consent' },
          },
        })
      ).status,
    ).toBe(200);
    // Whoever runs the project is not a field role: the members step still asks for one.
    await createUser(t.owner, tenant.id, [{ role: 'supervisor', projectId: id }]);
    s = await status(id);
    expect(stateOf(s)).toMatchObject({ settings: 'done', members: 'todo' });
    expect(s.next).toBe('members');
    const iv = await interviewerIn(id);
    const q = await createQuestionnaire(t.owner, tenant.id, id, { publish: true });
    await newCase(t.owner, tenant.id, id, { questionnaireId: q, holder: iv.id });
    // One open case nobody holds: the assignment is not done in assigned mode.
    const free = await newCase(t.owner, tenant.id, id, { questionnaireId: q });
    s = await status(id);
    expect(stateOf(s)).toMatchObject({
      members: 'done',
      questionnaire: 'done',
      sample: 'done',
      assignment: 'todo',
    });
    expect(missingOf(s, 'assignment')).toEqual(['unassigned']);
    expect(s.next).toBe('calling');
    // Handing cases out is part of setting a draft up.
    expect(
      (await post(pm, `/projects/${id}/cases/assign`, { caseIds: [free], userId: iv.id })).status,
    ).toBe(200);

    // The calling rules and the test are confirmed; the reply is the new state.
    const c = await post(pm, `/projects/${id}/setup/calling/confirm`);
    expect(c.status, JSON.stringify(c.body)).toBe(200);
    expect(stateOf(c.body as SetupStatus)).toMatchObject({ calling: 'done', assignment: 'done' });
    s = (await post(pm, `/projects/${id}/setup/test/confirm`)).body as SetupStatus;
    expect(s).toMatchObject({ ready: true, next: 'open' });
    expect(missingOf(s, 'open')).toEqual(['confirmation']);
    const stored = await sql<{ setup: string }>`
      SELECT JSON_QUERY(settings, '$.setup') AS setup FROM projects WHERE id = ${id}`.execute(
      t.owner,
    );
    const setup = JSON.parse(stored.rows[0]!.setup) as {
      confirmed: Record<string, { at: string; by: string }>;
    };
    expect(setup.confirmed.calling).toMatchObject({ by: pmId });
    expect(Number.isNaN(Date.parse(setup.confirmed.calling!.at))).toBe(false);
    expect(await auditActions(t.owner, tenant.id)).toContain('project.setup_confirmed');
    // A settings change that leaves `setup` out keeps it, and the project shows it.
    await patch(pm, `/projects/${id}`, { settings: { fieldwork: { targetCompletes: 50 } } }).expect(
      200,
    );
    const shown = await get(pm, `/projects/${id}`);
    expect(shown.body.settings.setup.confirmed.calling).toMatchObject({ by: pmId });
    expect(shown.body.settings.fieldwork).toMatchObject({
      startsOn: '2027-01-10',
      targetCompletes: 50,
    });

    // Opening: the project is active, nothing left to do.
    expect((await patch(pm, `/projects/${id}`, { status: 'active' })).status).toBe(200);
    s = await status(id);
    expect(stateOf(s).open).toBe('done');
    expect(s).toMatchObject({ ready: true, next: null });
  });

  it('a web and telephone project: web before phone, its own basis, a link and skipping', async () => {
    const id = await newProject(['CAWI', 'CATI']);
    let s = await status(id);
    const shown = s.steps.filter((x) => x.state !== 'not_needed').map((x) => x.step);
    expect(shown).toEqual([
      'settings',
      'members',
      'questionnaire',
      'sample',
      'web',
      'calling',
      'assignment',
      'test',
      'open',
    ]);
    expect(missingOf(s, 'settings')).toEqual(['dates', 'basis_phone', 'basis_web']);
    expect(missingOf(s, 'web')).toEqual(['wave_or_link']);
    await patch(pm, `/projects/${id}`, {
      settings: {
        fieldwork: { startsOn: '2027-01-10', endsOn: '2027-02-10' },
        contactBasis: { phone: 'consent' },
        cawi: { lawfulBasis: 'consent' },
      },
    }).expect(200);
    await interviewerIn(id);
    // A questionnaire fielded by telephone only does not cover the web.
    const phoneOnly = await createQuestionnaire(t.owner, tenant.id, id, {
      publish: true,
      definition: { ...household, modes: ['CATI'] },
    });
    s = await status(id);
    expect(stateOf(s)).toMatchObject({ settings: 'done', members: 'done', questionnaire: 'todo' });
    expect(missingOf(s, 'questionnaire')).toEqual(['modes']);
    const everyMode = await createQuestionnaire(t.owner, tenant.id, id, { publish: true });
    // An enabled open link makes the web step.
    await sql`INSERT INTO open_links (id, tenant_id, project_id, questionnaire_id, slug)
      VALUES (${randomUUID()}, ${tenant.id}, ${id}, ${phoneOnly}, ${'ol' + randomUUID().slice(0, 8)})`.execute(
      t.owner,
    );
    s = await status(id);
    expect(stateOf(s)).toMatchObject({ questionnaire: 'done', web: 'done', sample: 'todo' });

    // A survey that calls needs a sample: it is not skipped.
    const refused = await post(pm, `/projects/${id}/setup/sample/skip`);
    expect(refused.status).toBe(400);
    expect(refused.body.code).toBe('SETUP_STEP_INVALID');
    await newCase(t.owner, tenant.id, id, { questionnaireId: phoneOnly });
    s = await status(id);
    expect(stateOf(s)).toMatchObject({ sample: 'done', assignment: 'todo' });
    // The assignment may be skipped or confirmed, and either taken back.
    await post(pm, `/projects/${id}/setup/assignment/skip`).expect(200);
    // The assignment may also be confirmed; taking it back leaves it to do.
    expect(
      stateOf((await post(pm, `/projects/${id}/setup/assignment/confirm`)).body).assignment,
    ).toBe('done');
    expect(
      stateOf(
        (
          await pm.agent
            .delete(`/api/v1/projects/${id}/setup/assignment/confirm`)
            .set('x-csrf-token', pm.csrf)
            .expect(200)
        ).body,
      ).assignment,
    ).toBe('todo');
    await post(pm, `/projects/${id}/setup/assignment/skip`).expect(200);
    await post(pm, `/projects/${id}/setup/calling/confirm`).expect(200);
    s = (await post(pm, `/projects/${id}/setup/test/confirm`)).body as SetupStatus;
    expect(stateOf(s)).toMatchObject({ sample: 'done', assignment: 'skipped', test: 'done' });
    expect(s).toMatchObject({ ready: true, next: 'open' });
    // What does not stop the opening is still said: a case nobody holds (skipping the step does
    // not hand it out), and an outreach prepared but not sent.
    expect(s.pending).toEqual({ unassigned: 1, unsentWaves: 0 });
    await post(pm, `/projects/${id}/waves`, {
      name: 'Ola 1',
      questionnaireId: everyMode,
      reminderDays: [],
    }).expect(201);
    expect((await status(id)).pending).toEqual({ unassigned: 1, unsentWaves: 1 });
    // Cases handed out from a pool are not waiting for anyone.
    await patch(pm, `/projects/${id}`, { settings: { assignmentMode: 'pool' } }).expect(200);
    expect((await status(id)).pending).toEqual({ unassigned: 0, unsentWaves: 1 });
    const actions = await auditActions(t.owner, tenant.id);
    expect(actions).toEqual(
      expect.arrayContaining(['project.setup_skipped', 'project.setup_unconfirmed']),
    );
  });

  it('a web survey alone may go without a sample: skipped, and taken back', async () => {
    const id = await newProject(['CAWI']);
    let s = await status(id);
    expect(s.steps.find((x) => x.step === 'sample')).toMatchObject({
      state: 'todo',
      required: false,
      missing: ['cases'],
    });
    s = (await post(pm, `/projects/${id}/setup/sample/skip`).expect(200)).body as SetupStatus;
    expect(stateOf(s).sample).toBe('skipped');
    s = (
      await pm.agent
        .delete(`/api/v1/projects/${id}/setup/sample/skip`)
        .set('x-csrf-token', pm.csrf)
        .expect(200)
    ).body as SetupStatus;
    expect(stateOf(s).sample).toBe('todo');
    expect(await auditActions(t.owner, tenant.id)).toEqual(
      expect.arrayContaining(['project.setup_skipped', 'project.setup_unskipped']),
    );
  });

  it('confirms and skips only the steps that may be, for those who configure the project', async () => {
    const id = await newProject(['CATI']);
    for (const [step, kind] of [
      ['settings', 'confirm'],
      ['open', 'confirm'],
      ['calling', 'skip'],
      ['nonsense', 'confirm'],
      // Not a step of a telephone project.
      ['devices', 'confirm'],
    ]) {
      const res = await post(pm, `/projects/${id}/setup/${step}/${kind}`);
      expect(res.status, `${step} ${kind}`).toBe(400);
      expect(res.body.code).toBe('SETUP_STEP_INVALID');
    }
    const iv = await login(t, await interviewerIn(id), tenant.slug);
    expect((await get(iv, `/projects/${id}/setup`)).status).toBe(200);
    expect((await post(iv, `/projects/${id}/setup/calling/confirm`)).status).toBe(403);
  });

  it('opens a draft only when it is ready, unless forced (audited with what was missing)', async () => {
    const id = await newProject(['CATI']);
    const refused = await patch(pm, `/projects/${id}`, { status: 'active' });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({
      code: 'PROJECT_NOT_READY',
      missing: ['settings', 'members', 'questionnaire', 'sample', 'calling', 'assignment', 'test'],
    });
    expect((await get(pm, `/projects/${id}`)).body.status).toBe('draft');
    // Judged on the project as the change leaves it: the modes sent with it count.
    const withModes = await patch(pm, `/projects/${id}`, {
      status: 'active',
      modesEnabled: ['CATI', 'PAPI'],
    });
    expect(withModes.status).toBe(409);
    expect(withModes.body.missing).toContain('paper');
    expect((await get(pm, `/projects/${id}`)).body.modesEnabled).toEqual(['CATI']);
    const forced = await patch(pm, `/projects/${id}`, { status: 'active', force: true });
    expect(forced.status, JSON.stringify(forced.body)).toBe(200);
    expect(forced.body.status).toBe('active');
    const audit = await sql<{ details: string }>`SELECT details FROM audit_log
      WHERE tenant_id = ${tenant.id} AND action = 'project.opened_unready'
        AND target_id = ${id}`.execute(t.owner);
    expect(JSON.parse(audit.rows[0]!.details)).toEqual({
      missing: ['settings', 'members', 'questionnaire', 'sample', 'calling', 'assignment', 'test'],
    });
    // A draft is opened, not closed; an active project closes and reopens without asking again.
    const other = await newProject(['CATI']);
    const closing = await patch(pm, `/projects/${other}`, { status: 'closed' });
    expect(closing.status).toBe(409);
    expect(closing.body.code).toBe('PROJECT_NOT_OPEN');
    await patch(pm, `/projects/${id}`, { status: 'closed' }).expect(200);
    await patch(pm, `/projects/${id}`, { status: 'active' }).expect(200);
  });

  it('a draft does no fieldwork in any mode; preparing it still works', async () => {
    const id = await newProject(['CATI', 'CAPI', 'CAWI', 'PAPI']);
    await patch(pm, `/projects/${id}`, {
      settings: { contactBasis: { phone: 'consent', visit: 'consent' } },
    }).expect(200);
    const ivUser = await interviewerIn(id);
    const iv = await login(t, ivUser, tenant.slug);
    const q = await createQuestionnaire(t.owner, tenant.id, id, { publish: true });
    const c = await newCase(t.owner, tenant.id, id, { questionnaireId: q });
    const notOpen = (res: { status: number; body: { code?: string } }, what: string) => {
      expect(res.status, `${what}: ${JSON.stringify(res.body)}`).toBe(409);
      expect(res.body.code, what).toBe('PROJECT_NOT_OPEN');
    };

    // Preparing: the sample is handed out, a wave is made (not sent), the paper form printed.
    await post(pm, `/projects/${id}/cases/assign`, { caseIds: [c], userId: ivUser.id }).expect(200);
    const wave = await post(pm, `/projects/${id}/waves`, {
      name: 'Enlaces',
      questionnaireId: q,
      channel: 'links',
    });
    expect(wave.status, JSON.stringify(wave.body)).toBe(201);
    expect(
      (await get(pm, `/projects/${id}/papi/scan-forms.pdf?questionnaireId=${q}`)).status,
    ).not.toBe(409);

    // The field: calls, devices, paper entry, the web.
    notOpen(await post(iv, `/projects/${id}/cati/next`, {}), 'CATI next');
    notOpen(
      await post(iv, `/projects/${id}/capi/checkout`, { deviceId: 'dev-1', caseIds: [c] }),
      'CAPI checkout',
    );
    notOpen(
      await post(iv, `/projects/${id}/interviews`, {
        id: randomUUID(),
        caseId: c,
        mode: 'PAPI',
        deviceId: 'dev-1',
      }),
      'PAPI entry',
    );
    notOpen(await post(pm, `/projects/${id}/waves/${wave.body.id}/send`), 'wave send');
    const slug = 'ol' + randomUUID().slice(0, 8);
    await sql`INSERT INTO open_links (id, tenant_id, project_id, questionnaire_id, slug)
      VALUES (${randomUUID()}, ${tenant.id}, ${id}, ${q}, ${slug})`.execute(t.owner);
    notOpen(await request(t, 'post', `/api/v1/public/o/${slug}/start`), 'open link');
    const token = randomUUID().replace(/-/g, '');
    await sql`INSERT INTO invitations (id, tenant_id, project_id, questionnaire_id, token_hash, token_enc, language)
      VALUES (${randomUUID()}, ${tenant.id}, ${id}, ${q}, ${sha256Hex(token)}, 'x', 'es')`.execute(
      t.owner,
    );
    notOpen(
      await request(t, 'get', `/api/v1/public/s/${token}?device=${randomUUID()}`),
      'personal link',
    );

    // Opened (knowingly, with steps missing), the same work goes ahead.
    await patch(pm, `/projects/${id}`, { status: 'active', force: true }).expect(200);
    expect([200, 204]).toContain((await post(iv, `/projects/${id}/cati/next`, {})).status);
    expect(
      (await request(t, 'get', `/api/v1/public/s/${token}?device=${randomUUID()}`)).status,
    ).toBe(200);
  });

  it('the migration opens drafts that already work in the field, and only those', async () => {
    const make = async (code: string) => {
      const id = randomUUID();
      await sql`INSERT INTO projects (id, tenant_id, name, code) VALUES (${id}, ${tenant.id}, ${code}, ${unique(code)})`.execute(
        t.owner,
      );
      return id;
    };
    const iv = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
    const [interviewed, invited, linked, assigned, downloaded, synced, untouched, onlyCases] =
      await Promise.all(['IV', 'IN', 'OL', 'AS', 'DL', 'SY', 'NO', 'CS'].map(make));
    const q = await createQuestionnaire(t.owner, tenant.id, interviewed!, { publish: true });
    const version = await sql<{ id: string }>`
      SELECT id FROM questionnaire_versions WHERE questionnaire_id = ${q}`.execute(t.owner);
    await sql`INSERT INTO interviews (id, tenant_id, project_id, questionnaire_version_id, mode, language, device_id)
      VALUES (${randomUUID()}, ${tenant.id}, ${interviewed}, ${version.rows[0]!.id}, 'CAPI', 'es', 'd')`.execute(
      t.owner,
    );
    await sql`INSERT INTO invitations (id, tenant_id, project_id, questionnaire_id, token_hash, token_enc, language, status, sent_at)
      VALUES (${randomUUID()}, ${tenant.id}, ${invited}, ${q}, ${randomUUID()}, 'x', 'es', 'sent', SYSDATETIMEOFFSET())`.execute(
      t.owner,
    );
    await sql`INSERT INTO open_links (id, tenant_id, project_id, questionnaire_id, slug)
      VALUES (${randomUUID()}, ${tenant.id}, ${linked}, ${q}, ${'ol' + randomUUID().slice(0, 8)})`.execute(
      t.owner,
    );
    await newCase(t.owner, tenant.id, assigned!, { holder: iv.id });
    const dl = await newCase(t.owner, tenant.id, downloaded!);
    await sql`UPDATE cases SET checked_out_device = 'd', checked_out_by = ${iv.id},
      checked_out_at = SYSDATETIMEOFFSET() WHERE id = ${dl}`.execute(t.owner);
    await sql`INSERT INTO device_syncs (tenant_id, project_id, user_id, device_id)
      VALUES (${tenant.id}, ${synced}, ${iv.id}, 'd')`.execute(t.owner);
    // A sample alone is setting up, not fieldwork.
    await newCase(t.owner, tenant.id, onlyCases!);

    const file = fileURLToPath(
      new URL('../../mssql/0047_open_drafts_with_fieldwork.sql', import.meta.url),
    );
    // Run on this test's organisation only: other files share the database.
    const migration = readFileSync(file, 'utf8').replace(
      "WHERE p.status = N'draft'",
      `WHERE p.tenant_id = '${tenant.id}' AND p.status = N'draft'`,
    );
    expect(migration).toContain(tenant.id);
    await sql.raw(migration).execute(t.owner);
    const rows = await sql<{ id: string; status: string }>`
      SELECT id, status FROM projects WHERE tenant_id = ${tenant.id}`.execute(t.owner);
    const statusOf = (id: string) =>
      rows.rows.find((r) => r.id.toLowerCase() === id.toLowerCase())?.status;
    for (const p of [interviewed, invited, linked, assigned, downloaded, synced])
      expect(statusOf(p!)).toBe('active');
    expect(statusOf(untouched!)).toBe('draft');
    expect(statusOf(onlyCases!)).toBe('draft');
  });

  it('says when the members step is met by people of the whole organisation only', async () => {
    // An organisation of its own: its interviewer reaches every project of it.
    const org = await createTenant(t.owner);
    const manager = await login(
      t,
      await createUser(t.owner, org.id, [{ role: 'project_manager' }]),
      org.slug,
    );
    const created = await post(manager, '/projects', {
      name: 'Org-wide',
      code: unique('W'),
      modesEnabled: ['CATI'],
    });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const id = created.body.id as string;
    const membersOf = async () => {
      const res = await get(manager, `/projects/${id}/setup`);
      return (res.body as SetupStatus).steps.find((x) => x.step === 'members');
    };
    expect(await membersOf()).toMatchObject({ state: 'todo', missing: ['interviewer'] });
    await createUser(t.owner, org.id, [{ role: 'interviewer' }]);
    expect(await membersOf()).toMatchObject({ state: 'done', info: ['org_wide'] });
    // Someone given the role in the project itself: nothing to explain.
    await createUser(t.owner, org.id, [{ role: 'interviewer', projectId: id }]);
    const step = await membersOf();
    expect(step?.state).toBe('done');
    expect(step?.info).toBeUndefined();
  });
});

/** A request without a session (the respondent's side). */
async function request(t: MssqlTestApp, method: 'get' | 'post', path: string) {
  const { default: supertest } = await import('supertest');
  const agent = supertest(t.app.getHttpServer());
  return method === 'get' ? agent.get(path) : agent.post(path).send({});
}
