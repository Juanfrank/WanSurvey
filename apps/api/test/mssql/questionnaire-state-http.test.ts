import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetConfigCache } from '../../src/config.js';
import { createQuestionnaire, newCase as mkCase } from './fixtures.js';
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

/** Disabling a questionnaire stops new fills in every mode; completing it closes it for good. */
describe.skipIf(!configured)('SQL Server: questionnaire state', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  let project: string;
  let q1: string;
  let q2: string;
  let pm: Session;
  let interviewer: TestUser;
  let iv: Session;

  beforeAll(async () => {
    process.env.PUBLIC_SURVEY_URL = 'http://survey.test';
    resetConfigCache();
    t = await bootstrap();
    tenant = await createTenant(t.owner);
    project = await createProject(t.owner, tenant.id);
    q1 = await createQuestionnaire(t.owner, tenant.id, project, { publish: true });
    q2 = await createQuestionnaire(t.owner, tenant.id, project, { publish: true });
    pm = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'project_manager' }]),
      tenant.slug,
    );
    interviewer = await createUser(t.owner, tenant.id, [
      { role: 'interviewer', projectId: project },
    ]);
    iv = await login(t, interviewer, tenant.slug);
  });
  afterAll(async () => {
    delete process.env.PUBLIC_SURVEY_URL;
    resetConfigCache();
    await t?.close();
  });
  const rows = async (q: ReturnType<typeof sql>) =>
    ((await q.execute(t.owner)) as { rows: Record<string, unknown>[] }).rows;

  const base = () => `/api/v1/projects/${project}`;
  const post = (s: Session, path: string, body: object = {}) =>
    s.agent.post(path).set('x-csrf-token', s.csrf).send(body);
  const setState = (s: Session, qid: string, body: object) =>
    post(s, `${base()}/questionnaires/${qid}/state`, body);
  const newCase = (qid: string, status = 'assigned') =>
    mkCase(t.owner, tenant.id, project, {
      questionnaireId: qid,
      status,
      holder: status === 'fresh' ? null : interviewer.id,
    });
  const start = (caseId: string, qid: string, id = randomUUID()) =>
    post(iv, `${base()}/interviews`, {
      id,
      caseId,
      questionnaireId: qid,
      mode: 'CAPI',
      deviceId: 'dev-state-0001',
    });
  const http = () => request(t.app.getHttpServer());

  it('disabling stops new fills in every mode, keeps what was started, and can be undone', async () => {
    const started = await newCase(q1);
    const startedId = randomUUID();
    expect((await start(started, q1, startedId)).status).toBe(200);
    const link = await pm.agent
      .put(`${base()}/open-link`)
      .set('x-csrf-token', pm.csrf)
      .send({ active: true, questionnaireId: q1 });
    expect(link.status, JSON.stringify(link.body)).toBe(200);
    const slug = link.body.link.slug as string;

    // Only those who publish questionnaires change their state.
    expect((await setState(iv, q1, { state: 'disabled' })).status).toBe(403);
    const off = await setState(pm, q1, { state: 'disabled' });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body).toMatchObject({ state: 'disabled', successorId: null });

    const other = await newCase(q1);
    const refused = await start(other, q1);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe('QUESTIONNAIRE_DISABLED');
    // What was started goes on.
    expect((await start(started, q1, startedId)).status).toBe(200);
    const web = await http().post(`/api/v1/public/o/${slug}/start`);
    expect(web.status).toBe(410);
    expect(web.body.code).toBe('QUESTIONNAIRE_DISABLED');
    const list = await pm.agent.get(`${base()}/questionnaires`).expect(200);
    expect(list.body.find((q: { id: string }) => q.id === q1)).toMatchObject({
      state: 'disabled',
    });

    await setState(pm, q1, { state: 'active' }).expect(200);
    expect((await start(other, q1)).status).toBe(200);
    expect((await http().post(`/api/v1/public/o/${slug}/start`)).status).toBe(200);
  });

  it('completing closes the pending cases, and the web link goes on with the continuation', async () => {
    const pending = await newCase(q1, 'fresh');
    // A case that was called: it keeps what the calls learnt (AAPOR), not FIELDWORK_CLOSED.
    const called = await newCase(q1, 'assigned');
    await sql`UPDATE cases SET disposition = 'BUSY' WHERE id = ${called}`.execute(t.owner);
    await sql`INSERT INTO call_attempts (id, tenant_id, project_id, case_id, interviewer_id, started_at, ended_at, outcome, disposition)
      VALUES (${randomUUID()}, ${tenant.id}, ${project}, ${called}, ${interviewer.id},
              SYSDATETIMEOFFSET(), SYSDATETIMEOFFSET(), 'voicemail', 'ANSWERING_MACHINE')`.execute(
      t.owner,
    );
    // The continuation must be another active questionnaire of the project.
    expect((await setState(pm, q1, { state: 'completed', successorId: q1 })).body.code).toBe(
      'BAD_SUCCESSOR',
    );
    expect(
      (await setState(pm, q1, { state: 'completed', successorId: randomUUID() })).body.code,
    ).toBe('BAD_SUCCESSOR');

    const done = await setState(pm, q1, { state: 'completed', successorId: q2 });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
    expect(done.body).toMatchObject({ state: 'completed', successorId: q2 });
    expect(done.body.casesClosed).toBeGreaterThanOrEqual(1);
    const [c] = await rows(
      sql`SELECT status, disposition, closure FROM cases WHERE id = ${pending}`,
    );
    expect(c).toMatchObject({
      status: 'finalised',
      disposition: 'FIELDWORK_CLOSED',
      closure: 'fieldwork_closed',
    });
    const [k] = await rows(
      sql`SELECT status, disposition, closure FROM cases WHERE id = ${called}`,
    );
    expect(k).toMatchObject({
      status: 'finalised',
      disposition: 'ANSWERING_MACHINE',
      closure: 'fieldwork_closed',
    });
    // Interviews in progress were left alone.
    const inProgress = await rows(
      sql`SELECT COUNT(*) AS n FROM cases WHERE questionnaire_id = ${q1} AND status = 'in_progress'`,
    );
    expect(Number(inProgress[0]!.n)).toBeGreaterThan(0);

    // The project's open link now starts the continuation.
    const link = (await pm.agent.get(`${base()}/open-link`).expect(200)).body.link;
    const s = await http().post(`/api/v1/public/o/${link.slug}/start`).expect(200);
    const opened = await http().get(`/api/v1/public/s/${s.body.token}?device=anon-state-1`);
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const [inv] = await rows(
      sql`SELECT TOP 1 questionnaire_id FROM invitations WHERE project_id = ${project} ORDER BY queued_at DESC`,
    );
    expect((inv!.questionnaire_id as string).toLowerCase()).toBe(q2);

    // A completed questionnaire without continuation: closed for respondents.
    await setState(pm, q1, { state: 'completed' }).expect(200);
    const closed = await http().post(`/api/v1/public/o/${link.slug}/start`);
    expect(closed.status).toBe(410);
    expect(closed.body.code).toBe('QUESTIONNAIRE_COMPLETED');

    const audit = await rows(
      sql`SELECT action FROM audit_log WHERE target_id = ${q1} AND action LIKE 'questionnaire.%' ORDER BY at, id`,
    );
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        'questionnaire.disabled',
        'questionnaire.enabled',
        'questionnaire.completed',
      ]),
    );
  });

  it('says what closing closes, and reopening may give those cases back', async () => {
    const q3 = await createQuestionnaire(t.owner, tenant.id, project, { publish: true });
    const free = await newCase(q3, 'fresh');
    const held = await newCase(q3, 'assigned');
    const busy = await newCase(q3, 'assigned');
    expect((await start(busy, q3)).status).toBe(200);
    const closing = () => pm.agent.get(`${base()}/questionnaires/${q3}/closing`);
    expect((await iv.agent.get(`${base()}/questionnaires/${q3}/closing`)).status).toBe(403);
    expect((await closing().expect(200)).body).toEqual({
      closable: 2,
      keptOpen: 1,
      closedCases: 0,
    });
    const done = await setState(pm, q3, { state: 'completed' }).expect(200);
    expect(done.body.casesClosed).toBe(2);
    expect((await closing().expect(200)).body).toMatchObject({ closable: 0, closedCases: 2 });

    // Reopened without asking: the cases stay closed.
    await setState(pm, q3, { state: 'active' }).expect(200);
    expect((await closing().expect(200)).body.closedCases).toBe(2);
    // Closed and reopened again, asking for them: they go back to whoever held them.
    await setState(pm, q3, { state: 'completed' }).expect(200);
    const back = await setState(pm, q3, { state: 'active', reopenCases: true }).expect(200);
    expect(back.body.casesReopened).toBe(2);
    const after = await rows(
      sql`SELECT id, status, disposition, closure FROM cases WHERE id IN (${free}, ${held})`,
    );
    const by = (id: string) => after.find((r) => String(r.id).toLowerCase() === id);
    expect(by(free)).toMatchObject({ status: 'fresh', disposition: null, closure: null });
    expect(by(held)).toMatchObject({ status: 'assigned', disposition: null, closure: null });
    const [audit] = await rows(
      sql`SELECT TOP 1 details FROM audit_log WHERE target_id = ${q3}
          AND action = 'questionnaire.enabled' ORDER BY at DESC, id DESC`,
    );
    expect(JSON.parse(String(audit!.details))).toMatchObject({ casesReopened: 2 });
  });
});
