import { createInterview, type CompiledQuestionnaire } from '@wansurvey/logic';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encryptField } from '../../src/common/crypto.js';
import { SEALED } from '../../src/common/keys.js';
import { resetConfigCache } from '../../src/config.js';
import { JobsService } from '../../src/jobs/jobs.service.js';
import {
  createQuestionnaire,
  newCase,
  newContact,
  ownerQuery,
  patch,
  post,
  put,
  setSettings,
} from './fixtures.js';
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

const definition = {
  id: 'RACE',
  title: { es: 'Carrera' },
  defaultLanguage: 'es',
  languages: ['es'],
  sections: [
    {
      id: 'S',
      title: { es: 'S' },
      items: [
        { kind: 'question', id: 'AGE', name: 'AGE', type: 'numeric', text: { es: '¿Edad?' } },
      ],
    },
  ],
};

const ALL_DAY = { from: '00:00', to: '00:00' };
/** The daily starts of an open link in this suite (`OPEN_LINK_DAILY_STARTS`). */
const OPEN_LINK_STARTS = 5;

interface Checkout {
  versions: { id: string; compiled: CompiledQuestionnaire }[];
  cases: {
    caseId: string;
    context: { case: Record<string, unknown> };
    questionnaireVersionId: string;
  }[];
  refused: { caseId: string; code: string }[];
}

/**
 * Many people acting at the same moment in the field, over HTTP on SQL Server: callers asking
 * for their next case, an interview submitted twice, two devices downloading the same cases, an
 * open link at its daily limit, managers changing the same case or project, and one person
 * asking for many exports. Each burst is fired at once; the rule of the code must hold whatever
 * the order the database serves them in, and nothing answers 500.
 */
describe.skipIf(!configured)('SQL Server: races in the field over HTTP', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  let q: ReturnType<typeof ownerQuery>;

  beforeAll(async () => {
    process.env.OPEN_LINK_DAILY_STARTS = String(OPEN_LINK_STARTS);
    resetConfigCache();
    t = await bootstrap();
    q = ownerQuery(t.owner);
    tenant = await createTenant(t.owner);
  });
  afterAll(async () => {
    delete process.env.OPEN_LINK_DAILY_STARTS;
    resetConfigCache();
    await t?.close();
  });

  const api = () => request(t.app.getHttpServer());
  const statuses = (rs: { status: number }[]) => rs.map((r) => r.status).sort();
  const noServerErrors = (rs: { status: number; body: unknown }[]) => {
    for (const r of rs) expect(r.status, JSON.stringify(r.body)).toBeLessThan(500);
  };
  const count = async (query: ReturnType<typeof sql>) =>
    Number(((await query.execute(t.owner)) as { rows: { n: number }[] }).rows[0]!.n);

  /** A project with a published questionnaire and people signed in with `role` on it. */
  async function project(
    roles: { role: 'interviewer' | 'supervisor' | 'project_manager'; n: number }[],
    settings: object = {},
  ) {
    const id = await createProject(t.owner, tenant.id);
    const qid = await createQuestionnaire(t.owner, tenant.id, id, { definition, publish: true });
    await setSettings(t.owner, id, settings);
    const people: Record<string, { user: TestUser; session: Session }[]> = {};
    for (const { role, n } of roles) {
      people[role] = [];
      for (let i = 0; i < n; i++) {
        const user = await createUser(t.owner, tenant.id, [{ role, projectId: id }]);
        people[role].push({ user, session: await login(t, user, tenant.slug) });
      }
    }
    return { id, qid, people };
  }

  // ─── 1. Telephone: the next case ─────────────────────────────────────────────────────────

  const catiSettings = {
    assignmentMode: 'pool',
    cati: { callingHours: ALL_DAY, maxAttempts: 3 },
  };
  async function callable(projectId: string, n: number) {
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      const id = await newCase(t.owner, tenant.id, projectId, { sample: { city: 'Lima' } });
      await newContact(t.owner, tenant.id, id);
      ids.push(id);
    }
    return ids;
  }
  const openCalls = (projectId: string) =>
    q`SELECT a.id, a.case_id, a.interviewer_id, c.status, c.call_lock_user_id
      FROM call_attempts a JOIN cases c ON c.id = a.case_id
      WHERE a.project_id = ${projectId} AND a.ended_at IS NULL`;

  it('never hands one case to two callers, nor two calls to one caller in two tabs', async () => {
    const p = await project([{ role: 'interviewer', n: 15 }], catiSettings);
    const callers = p.people.interviewer!;
    const cases = await callable(p.id, 10);
    // Fifteen callers, each from two tabs, for ten cases: thirty requests at once.
    const asks = callers.flatMap((c) => [c, c]);
    const res = await Promise.all(asks.map((c) => post(c.session, `/projects/${p.id}/cati/next`)));
    noServerErrors(res);
    expect(new Set(res.map((r) => r.status))).toEqual(new Set([200, 204]));
    // Both tabs of a caller get the same call (or both nothing).
    const byCaller = new Map<string, Set<string>>();
    res.forEach((r, i) => {
      const id = asks[i]!.user.id;
      const seen = byCaller.get(id) ?? new Set<string>();
      seen.add(r.status === 200 ? (r.body.attempt.id as string) : 'none');
      byCaller.set(id, seen);
    });
    for (const seen of byCaller.values()) expect(seen.size).toBe(1);
    // Every case is called once, by one caller holding its lock.
    const open = await openCalls(p.id);
    expect(open).toHaveLength(cases.length);
    expect(new Set(open.map((o) => o.case_id))).toEqual(new Set(cases));
    expect(new Set(open.map((o) => o.interviewer_id)).size).toBe(cases.length);
    for (const o of open) expect(o.call_lock_user_id).toBe(o.interviewer_id);
    const served = res.filter((r) => r.status === 200).map((r) => r.body.case.id as string);
    expect(new Set(served)).toEqual(new Set(cases));
    // The callers left without a case are told why.
    for (const r of res.filter((x) => x.status === 204))
      expect(r.headers['x-queue-reason']).toBeTruthy();
  });

  it('opens no call on a case withdrawn while the queue serves it', async () => {
    const p = await project(
      [
        { role: 'interviewer', n: 10 },
        { role: 'project_manager', n: 1 },
      ],
      catiSettings,
    );
    const callers = p.people.interviewer!;
    const pm = p.people.project_manager![0]!.session;
    for (let round = 0; round < 6; round++) {
      const cases = await callable(p.id, 10);
      const [withdrawn, ...asked] = await Promise.all([
        post(pm, `/projects/${p.id}/cases/withdraw`, { caseIds: cases, reason: 'Fuera de marco' }),
        ...callers.map((c) => post(c.session, `/projects/${p.id}/cati/next`)),
      ]);
      noServerErrors([withdrawn!, ...asked]);
      expect(withdrawn!.status, JSON.stringify(withdrawn!.body)).toBe(200);
      // Each case is either withdrawn or on a call, never both: a call opened on a withdrawn
      // case would ring someone the project has taken out of the sample.
      const open = await openCalls(p.id);
      expect(open.filter((o) => o.status === 'withdrawn')).toEqual([]);
      const rows = await q`SELECT id, status FROM cases WHERE id IN (${sql.join(cases)})`;
      const called = new Set(open.map((o) => o.case_id as string));
      for (const r of rows) expect(r.status === 'withdrawn').toBe(!called.has(r.id as string));
      expect(withdrawn!.body.withdrawn).toBe(cases.length - called.size);
      // Every call is released before the next round.
      for (const o of open) {
        const caller = callers.find((c) => c.user.id === o.interviewer_id)!;
        await post(caller.session, `/cati/attempts/${o.id}/release`).expect(200);
      }
      expect(asked.filter((r) => r.status === 200)).toHaveLength(open.length);
    }
  });

  // ─── 2. The same interview submitted many times at once ───────────────────────────────────

  /** An enabled webhook for interview submissions (nothing listens: only the outbox is read). */
  async function webhook(by: string) {
    const id = randomUUID();
    await sql`INSERT INTO webhook_endpoints (id, tenant_id, url, events, secret_enc, created_by)
              VALUES (${id}, ${tenant.id}, 'http://127.0.0.1:9/hook', '["interview.submitted"]',
                ${encryptField('whsec-race', process.env.ENCRYPTION_KEY!, SEALED.webhookSecret(tenant.id))},
                ${by})`.execute(t.owner);
    return id;
  }
  const answerOps = (s: ReturnType<typeof createInterview>, at: string) =>
    s.drainEvents().map((e, i) => ({
      seq: i + 1,
      kind: 'answer' as const,
      variable: e.key,
      oldValue: e.oldValue,
      newValue: e.newValue,
      at,
      source: e.source,
      reason: e.reason ?? null,
    }));
  /** What one submission leaves behind, counted once whatever the number of requests. */
  async function submittedOnce(interviewId: string, endpointId: string) {
    const [iv] = await q`SELECT status FROM interviews WHERE id = ${interviewId}`;
    expect(iv).toMatchObject({ status: 'submitted' });
    expect(
      await count(
        sql`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'interview.submitted' AND target_id = ${interviewId}`,
      ),
    ).toBe(1);
    expect(
      await count(
        sql`SELECT COUNT(*) AS n FROM webhook_deliveries WHERE endpoint_id = ${endpointId}
            AND event = 'interview.submitted' AND payload LIKE ${`%${interviewId}%`}`,
      ),
    ).toBe(1);
  }

  it('takes a device’s interview submitted twenty times at once exactly once (409 SUBMITTED)', async () => {
    const p = await project([{ role: 'interviewer', n: 1 }]);
    const me = p.people.interviewer![0]!;
    const endpoint = await webhook(me.user.id);
    const caseId = await newCase(t.owner, tenant.id, p.id, { holder: me.user.id });
    const device = 'device-race-0001';
    const co = (
      await post(me.session, `/projects/${p.id}/capi/checkout`, {
        deviceId: device,
        caseIds: [caseId],
      })
    ).body as Checkout;
    const c = co.cases[0]!;
    const v = co.versions.find((x) => x.id === c.questionnaireVersionId)!;
    const id = randomUUID();
    const startedAt = new Date(Date.now() - 600_000).toISOString();
    const s = createInterview(v.compiled, {
      mode: 'CAPI',
      language: 'es',
      seed: id,
      now: () => new Date(startedAt),
      context: { case: c.context.case },
    });
    s.setAnswer('AGE', 44);
    s.next();
    const ops = answerOps(s, startedAt);
    const synced = await post(me.session, '/interviews/sync', {
      deviceId: device,
      interviews: [
        {
          id,
          start: {
            caseId,
            questionnaireVersionId: c.questionnaireVersionId,
            mode: 'CAPI',
            language: 'es',
            startedAt,
          },
          ops,
          state: s.state(),
        },
      ],
    });
    expect(synced.body.errors).toEqual({});
    // A flaky connection: the device sends its submission twenty times at once.
    const res = await Promise.all(
      Array.from({ length: 20 }, () =>
        post(me.session, `/interviews/${id}/submit`, {
          deviceId: device,
          seq: ops.length,
          path: s.pathKeys(),
        }),
      ),
    );
    noServerErrors(res);
    expect(statuses(res)).toEqual([200, ...Array<number>(19).fill(409)]);
    for (const r of res.filter((x) => x.status === 409)) expect(r.body.code).toBe('SUBMITTED');
    await submittedOnce(id, endpoint);
    const [cs] = await q`SELECT status, disposition FROM cases WHERE id = ${caseId}`;
    expect(cs).toMatchObject({ status: 'finalised', disposition: 'COMPLETE' });
    expect(
      await count(
        sql`SELECT COUNT(*) AS n FROM case_events WHERE case_id = ${caseId} AND type = 'interview_submitted'`,
      ),
    ).toBe(1);
  });

  it('takes a respondent’s web survey submitted twenty times at once exactly once', async () => {
    const p = await project([{ role: 'project_manager', n: 1 }]);
    const pm = p.people.project_manager![0]!;
    const hook = await webhook(pm.user.id);
    const link = await put(pm.session, `/projects/${p.id}/open-link`, {
      active: true,
      questionnaireId: p.qid,
    });
    expect(link.status, JSON.stringify(link.body)).toBe(200);
    const start = await api().post(`/api/v1/public/o/${link.body.link.slug}/start`);
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const token = start.body.token as string;
    const device = 'browser-race-1';
    const opened = await api().get(`/api/v1/public/s/${token}?device=${device}`);
    expect(opened.status, JSON.stringify(opened.body)).toBe(200);
    const b = opened.body as {
      interview: { id: string; startedAt: string };
      compiled: CompiledQuestionnaire;
      context: { case: Record<string, unknown> };
    };
    const s = createInterview(b.compiled, {
      mode: 'CAWI',
      language: 'es',
      seed: b.interview.id,
      now: () => new Date(b.interview.startedAt),
      context: { case: b.context.case },
    });
    s.setAnswer('AGE', 33, 'respondent');
    s.next();
    const ops = answerOps(s, new Date().toISOString());
    const synced = await api()
      .post(`/api/v1/public/s/${token}/sync`)
      .send({ deviceId: device, ops, state: s.state() });
    expect(synced.status, JSON.stringify(synced.body)).toBe(200);
    // The respondent taps "Send" again and again on a slow connection.
    const res = await Promise.all(
      Array.from({ length: 20 }, () =>
        api()
          .post(`/api/v1/public/s/${token}/submit`)
          .set('x-forwarded-for', '203.0.113.7')
          .set('user-agent', 'RaceBrowser/1.0')
          .send({ deviceId: device, seq: ops.length, path: s.pathKeys() }),
      ),
    );
    noServerErrors(res);
    expect(statuses(res)).toEqual([200, ...Array<number>(19).fill(409)]);
    for (const r of res.filter((x) => x.status === 409)) expect(r.body.code).toBe('SUBMITTED');
    // Submitted once; the link counts one completed answer.
    const [iv] = await q`SELECT status FROM interviews WHERE id = ${b.interview.id}`;
    expect(iv).toMatchObject({ status: 'submitted' });
    const invs =
      await q`SELECT status, completed_at FROM invitations WHERE interview_id = ${b.interview.id}`;
    expect(invs).toEqual([expect.objectContaining({ status: 'completed' })]);
    expect(invs[0]!.completed_at).toBeTruthy();
    // One entry in the activity log, by the respondent (no person), and one webhook delivery.
    await submittedOnce(b.interview.id, hook);
    const [entry] = await q`SELECT actor_user_id, ip, user_agent, details FROM audit_log
              WHERE action = 'interview.submitted' AND target_id = ${b.interview.id}`;
    expect(entry).toMatchObject({
      actor_user_id: null,
      ip: '203.0.113.7',
      user_agent: 'RaceBrowser/1.0',
    });
    expect(entry!.details).toMatchObject({
      by: 'respondent',
      disposition: 'COMPLETE',
    });
  });

  it('takes the web surveys of many respondents submitted at the same moment, with no deadlock', async () => {
    // Each submit marks its invitation completed. Read by a scan, those updates took update locks
    // on each other's invitations and deadlocked (1205) when respondents submitted together.
    const respondents: {
      token: string;
      device: string;
      id: string;
      ops: unknown[];
      path: string[];
    }[] = [];
    for (let k = 0; k < 4; k++) {
      const p = await project([{ role: 'project_manager', n: 1 }]);
      const pm = p.people.project_manager![0]!;
      const link = await put(pm.session, `/projects/${p.id}/open-link`, {
        active: true,
        questionnaireId: p.qid,
      });
      expect(link.status, JSON.stringify(link.body)).toBe(200);
      for (let r = 0; r < OPEN_LINK_STARTS; r++) {
        // Each respondent from their own address: the per-address start limit is not the subject.
        const start = await api()
          .post(`/api/v1/public/o/${link.body.link.slug}/start`)
          .set('x-forwarded-for', `198.51.100.${10 + k * OPEN_LINK_STARTS + r}`);
        expect(start.status, JSON.stringify(start.body)).toBe(200);
        const token = start.body.token as string;
        const device = `browser-many-${k}-${r}`;
        const opened = await api().get(`/api/v1/public/s/${token}?device=${device}`);
        expect(opened.status, JSON.stringify(opened.body)).toBe(200);
        const b = opened.body as {
          interview: { id: string; startedAt: string };
          compiled: CompiledQuestionnaire;
          context: { case: Record<string, unknown> };
        };
        const s = createInterview(b.compiled, {
          mode: 'CAWI',
          language: 'es',
          seed: b.interview.id,
          now: () => new Date(b.interview.startedAt),
          context: { case: b.context.case },
        });
        s.setAnswer('AGE', 20 + r, 'respondent');
        s.next();
        const ops = answerOps(s, new Date().toISOString());
        const synced = await api()
          .post(`/api/v1/public/s/${token}/sync`)
          .send({ deviceId: device, ops, state: s.state() });
        expect(synced.status, JSON.stringify(synced.body)).toBe(200);
        respondents.push({ token, device, id: b.interview.id, ops, path: s.pathKeys() });
      }
    }
    for (let round = 0; round < 3; round++) {
      // Three rounds: the first submits all; the later ones repeat them (409), still at once.
      const res = await Promise.all(
        respondents.map((r) =>
          api()
            .post(`/api/v1/public/s/${r.token}/submit`)
            .send({ deviceId: r.device, seq: r.ops.length, path: r.path }),
        ),
      );
      noServerErrors(res);
      expect(new Set(statuses(res))).toEqual(new Set([round ? 409 : 200]));
    }
    for (const r of respondents) {
      const invs = await q`SELECT status FROM invitations WHERE interview_id = ${r.id}`;
      expect(invs).toEqual([expect.objectContaining({ status: 'completed' })]);
    }
  });

  // ─── 3. Two devices downloading the same cases ───────────────────────────────────────────

  it('puts each case on one device when two devices download the same cases at once', async () => {
    const p = await project([{ role: 'interviewer', n: 1 }]);
    const me = p.people.interviewer![0]!;
    const cases: string[] = [];
    for (let i = 0; i < 10; i++)
      cases.push(await newCase(t.owner, tenant.id, p.id, { holder: me.user.id }));
    // The same person's two tablets, each asking five times for all ten cases.
    const devices = ['device-race-a001', 'device-race-b001'];
    const asks = Array.from({ length: 10 }, (_, i) => devices[i % 2]!);
    const res = await Promise.all(
      asks.map((deviceId) =>
        post(me.session, `/projects/${p.id}/capi/checkout`, { deviceId, caseIds: cases }),
      ),
    );
    noServerErrors(res);
    for (const r of res) expect(r.status, JSON.stringify(r.body)).toBe(200);
    const rows = await q`SELECT id, checked_out_device FROM cases WHERE id IN (${sql.join(cases)})`;
    for (const r of rows) expect(devices).toContain(r.checked_out_device);
    const holder = new Map(rows.map((r) => [r.id as string, r.checked_out_device as string]));
    // Each answer hands a case only to the device holding it, and refuses it to the other.
    res.forEach((r, i) => {
      const body = r.body as Checkout;
      for (const c of body.cases) expect(holder.get(c.caseId)).toBe(asks[i]);
      for (const x of body.refused) {
        expect(x.code).toBe('CHECKED_OUT_ELSEWHERE');
        expect(holder.get(x.caseId)).not.toBe(asks[i]);
      }
      expect(body.cases.length + body.refused.length).toBe(cases.length);
    });
    // Downloaded once each.
    expect(
      await count(
        sql`SELECT COUNT(*) AS n FROM case_events WHERE case_id IN (${sql.join(cases)}) AND type = 'checked_out'`,
      ),
    ).toBe(cases.length);
  });

  it('gives each free case to one interviewer when two download the pool at once', async () => {
    const p = await project([{ role: 'interviewer', n: 2 }], { assignmentMode: 'pool' });
    const [a, b] = p.people.interviewer! as [
      { user: TestUser; session: Session },
      { user: TestUser; session: Session },
    ];
    const cases: string[] = [];
    for (let i = 0; i < 10; i++) cases.push(await newCase(t.owner, tenant.id, p.id));
    const asks = Array.from({ length: 10 }, (_, i) => (i % 2 ? b : a));
    const res = await Promise.all(
      asks.map((x) =>
        post(x.session, `/projects/${p.id}/capi/checkout`, {
          deviceId: `device-${x.user.id.slice(0, 8)}`,
          caseIds: cases,
        }),
      ),
    );
    noServerErrors(res);
    for (const r of res) expect(r.status, JSON.stringify(r.body)).toBe(200);
    const rows =
      await q`SELECT id, assigned_to, checked_out_device FROM cases WHERE id IN (${sql.join(cases)})`;
    for (const r of rows) {
      const owner = [a, b].find((x) => x.user.id === r.assigned_to);
      expect(owner).toBeDefined();
      expect(r.checked_out_device).toBe(`device-${owner!.user.id.slice(0, 8)}`);
    }
    res.forEach((r, i) => {
      const body = r.body as Checkout;
      for (const c of body.cases)
        expect(rows.find((x) => x.id === c.caseId)!.assigned_to).toBe(asks[i]!.user.id);
      for (const x of body.refused)
        expect(['NOT_FOUND', 'CHECKED_OUT_ELSEWHERE']).toContain(x.code);
    });
  });

  // ─── 4. An open link at its daily limit ──────────────────────────────────────────────────

  it(`starts at most OPEN_LINK_DAILY_STARTS (${OPEN_LINK_STARTS}) interviews a day from an open link, however many arrive at once`, async () => {
    const p = await project([{ role: 'project_manager', n: 1 }]);
    const pm = p.people.project_manager![0]!.session;
    const link = await put(pm, `/projects/${p.id}/open-link`, {
      active: true,
      questionnaireId: p.qid,
    });
    const res = await Promise.all(
      Array.from({ length: 15 }, () => api().post(`/api/v1/public/o/${link.body.link.slug}/start`)),
    );
    noServerErrors(res);
    expect(statuses(res)).toEqual([
      ...Array<number>(OPEN_LINK_STARTS).fill(200),
      ...Array<number>(15 - OPEN_LINK_STARTS).fill(429),
    ]);
    for (const r of res.filter((x) => x.status === 429))
      expect(r.body.code).toBe('OPEN_LINK_LIMIT');
    // Only the starts let in keep an invitation.
    expect(await count(sql`SELECT COUNT(*) AS n FROM invitations WHERE project_id = ${p.id}`)).toBe(
      OPEN_LINK_STARTS,
    );
  });

  // ─── 5. Managers changing the same case, people editing the same project ─────────────

  it('serialises status changes of one case: the history follows the final status', async () => {
    const p = await project([{ role: 'project_manager', n: 3 }]);
    const sups = p.people.project_manager!;
    const caseId = await newCase(t.owner, tenant.id, p.id);
    const wanted = Array.from({ length: 12 }, (_, i) => (i % 2 ? 'fresh' : 'withdrawn'));
    const res = await Promise.all(
      wanted.map((status, i) =>
        patch(sups[i % sups.length]!.session, `/projects/${p.id}/cases/${caseId}`, {
          status,
          priority: i,
        }),
      ),
    );
    noServerErrors(res);
    for (const r of res) expect(r.status, JSON.stringify(r.body)).toBe(200);
    // Each change saw the one before it: the history is one unbroken chain to the final status.
    const events =
      await q`SELECT type, details FROM case_events WHERE case_id = ${caseId} ORDER BY at, id`;
    expect(events).toHaveLength(wanted.length);
    let status = 'fresh';
    for (const e of events) {
      const d = e.details as { from?: string; to?: string };
      if (e.type === 'status_changed') {
        expect(d.from).toBe(status);
        status = d.to!;
      } else expect(e.type).toBe('edited');
    }
    const [row] = await q`SELECT status, priority FROM cases WHERE id = ${caseId}`;
    expect(row!.status).toBe(status);
    // Status and priority come from the same request (the last one applied), never a mix.
    const last = res.find((r) => r.body.priority === row!.priority);
    expect(last?.body.status).toBe(row!.status);
  });

  it('withdraws each case once when managers withdraw the same cases at once', async () => {
    const p = await project([{ role: 'project_manager', n: 3 }]);
    const cases: string[] = [];
    for (let i = 0; i < 30; i++) cases.push(await newCase(t.owner, tenant.id, p.id));
    const res = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        post(p.people.project_manager![i % 3]!.session, `/projects/${p.id}/cases/withdraw`, {
          caseIds: i % 2 ? [...cases].reverse() : cases,
          reason: 'Fuera de marco',
        }),
      ),
    );
    noServerErrors(res);
    for (const r of res) expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(res.reduce((n, r) => n + (r.body.withdrawn as number), 0)).toBe(cases.length);
    expect(
      await count(
        sql`SELECT COUNT(*) AS n FROM case_events WHERE case_id IN (${sql.join(cases)}) AND type = 'withdrawn'`,
      ),
    ).toBe(cases.length);
  });

  it('reopens an expired case once when two managers reopen it at once', async () => {
    const p = await project([{ role: 'project_manager', n: 2 }]);
    const caseId = await newCase(t.owner, tenant.id, p.id, { status: 'finalised' });
    await sql`UPDATE cases SET disposition = 'EXPIRED', closure = 'expired' WHERE id = ${caseId}`.execute(
      t.owner,
    );
    const res = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        patch(p.people.project_manager![i % 2]!.session, `/projects/${p.id}/cases/${caseId}`, {
          status: 'fresh',
        }),
      ),
    );
    noServerErrors(res);
    for (const r of res) expect(r.status, JSON.stringify(r.body)).toBe(200);
    const events =
      await q`SELECT type, details FROM case_events WHERE case_id = ${caseId} AND type = 'status_changed'`;
    expect(events.map((e) => e.details)).toEqual([
      expect.objectContaining({ from: 'finalised', to: 'fresh' }),
    ]);
    const [row] = await q`SELECT status, disposition FROM cases WHERE id = ${caseId}`;
    expect(row).toMatchObject({ status: 'fresh', disposition: null });
  });

  it('keeps every fieldwork field when several people set different ones at once', async () => {
    const p = await project([{ role: 'project_manager', n: 4 }]);
    const pms = p.people.project_manager!;
    const settingsOf = async () => {
      const [row] = await q`SELECT settings FROM projects WHERE id = ${p.id}`;
      return row!.settings as {
        fieldwork?: Record<string, unknown>;
        cati?: { maxAttempts?: number };
      };
    };
    for (let round = 0; round < 5; round++) {
      const target = 100 + round;
      const startsOn = `2027-01-0${round + 1}`;
      const endsOn = `2027-12-2${round}`;
      const res = await Promise.all([
        patch(pms[0]!.session, `/projects/${p.id}`, {
          settings: { fieldwork: { targetCompletes: target } },
        }),
        patch(pms[1]!.session, `/projects/${p.id}`, { settings: { fieldwork: { startsOn } } }),
        patch(pms[2]!.session, `/projects/${p.id}`, { settings: { fieldwork: { endsOn } } }),
        // Another part of the settings, at the same time.
        patch(pms[3]!.session, `/projects/${p.id}`, {
          settings: { cati: { callingHours: ALL_DAY, maxAttempts: 4 + round } },
        }),
      ]);
      noServerErrors(res);
      for (const r of res) expect(r.status, JSON.stringify(r.body)).toBe(200);
      const s = await settingsOf();
      expect(s.fieldwork).toMatchObject({ targetCompletes: target, startsOn, endsOn });
      expect(s.cati?.maxAttempts).toBe(4 + round);
    }
    // The same field from everyone at once: one of the values, whole, and every change audited.
    const res = await Promise.all(
      Array.from({ length: 12 }, (_, i) =>
        patch(pms[i % pms.length]!.session, `/projects/${p.id}`, {
          settings: { fieldwork: { targetCompletes: 1000 + i } },
        }),
      ),
    );
    noServerErrors(res);
    for (const r of res) expect(r.status, JSON.stringify(r.body)).toBe(200);
    const s = await settingsOf();
    expect(Array.from({ length: 12 }, (_, i) => 1000 + i)).toContain(s.fieldwork?.targetCompletes);
    expect(s.fieldwork).toMatchObject({ startsOn: '2027-01-05', endsOn: '2027-12-24' });
  });

  // ─── 6. Exports asked for many times at once ─────────────────────────────────────────────

  describe('exports', () => {
    let restore: (() => void) | null = null;
    beforeAll(() => {
      // Exports stay waiting: built at once, the room they took would come back mid-burst.
      const jobs = t.app.get(JobsService);
      const handlers = (jobs as unknown as { handlers: Map<string, unknown> }).handlers;
      const build = handlers.get('exports.build');
      jobs.register('exports.build', async () => {});
      restore = () => handlers.set('exports.build', build);
    });
    afterAll(() => restore?.());

    it('keeps two exports waiting per person and project, however many are asked at once', async () => {
      const p = await project([{ role: 'project_manager', n: 1 }]);
      const pm = p.people.project_manager![0]!;
      const res = await Promise.all(
        Array.from({ length: 20 }, () =>
          post(pm.session, `/projects/${p.id}/exports`, { format: 'csv' }),
        ),
      );
      noServerErrors(res);
      expect(statuses(res)).toEqual([201, 201, ...Array<number>(18).fill(429)]);
      for (const r of res.filter((x) => x.status === 429))
        expect(r.body.code).toBe('TOO_MANY_EXPORTS');
      expect(await count(sql`SELECT COUNT(*) AS n FROM exports WHERE project_id = ${p.id}`)).toBe(
        2,
      );
      await sql`UPDATE exports SET status = 'done' WHERE project_id = ${p.id}`.execute(t.owner);
    });

    it('takes EXPORT_RATE_LIMIT requests a minute per session, however many arrive at once', async () => {
      // Ten projects of one manager, one request each: only the session's allowance limits them.
      const user = await createUser(t.owner, tenant.id, []);
      const projects: string[] = [];
      for (let i = 0; i < 10; i++) {
        const id = await createProject(t.owner, tenant.id);
        await createQuestionnaire(t.owner, tenant.id, id, { definition, publish: true });
        await sql`INSERT INTO memberships (id, tenant_id, user_id, role, project_id)
                  VALUES (${randomUUID()}, ${tenant.id}, ${user.id}, 'project_manager', ${id})`.execute(
          t.owner,
        );
        projects.push(id);
      }
      const before = process.env.EXPORT_RATE_LIMIT;
      process.env.EXPORT_RATE_LIMIT = '3';
      resetConfigCache();
      try {
        const s = await login(t, user, tenant.slug);
        const res = await Promise.all(
          projects.map((id) => post(s, `/projects/${id}/exports`, { format: 'csv' })),
        );
        noServerErrors(res);
        expect(statuses(res)).toEqual([201, 201, 201, ...Array<number>(7).fill(429)]);
        expect(
          await count(
            sql`SELECT COUNT(*) AS n FROM exports WHERE project_id IN (${sql.join(projects)})`,
          ),
        ).toBe(3);
      } finally {
        process.env.EXPORT_RATE_LIMIT = before;
        resetConfigCache();
      }
    });
  });
});
