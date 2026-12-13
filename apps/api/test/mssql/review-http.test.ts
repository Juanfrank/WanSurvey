import {
  compile,
  createInterview,
  type CompiledQuestionnaire,
  type InterviewSession,
} from '@wansurvey/logic';
import { Questionnaire, RiskSettings } from '@wansurvey/schema';
import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ReviewRisk } from '../../src/review/review-risk.service.js';
import { REVIEW_REPO, type ReviewRepo } from '../../src/review/review-repo.js';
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

const es = (text: string) => ({ es: text });
const definition = {
  id: 'REVIEW',
  title: es('Revisión'),
  defaultLanguage: 'es',
  languages: ['es'],
  sections: [
    {
      id: 'S',
      title: es('S'),
      items: [
        { kind: 'question', id: 'AGE', name: 'AGE', type: 'numeric', text: es('¿Edad?') },
        {
          kind: 'question',
          id: 'WORK',
          name: 'WORK',
          type: 'single',
          text: es('¿Trabaja?'),
          options: [
            { code: 1, label: es('Sí') },
            { code: 2, label: es('No') },
          ],
          skips: [{ when: 'WORK == 2', to: 'END' }],
        },
        { kind: 'question', id: 'HOURS', name: 'HOURS', type: 'numeric', text: es('¿Horas?') },
        {
          kind: 'question',
          id: 'OCC',
          name: 'OCC',
          type: 'single',
          text: es('¿Ocupación?'),
          options: [
            { code: 1, label: es('Agricultura') },
            { code: 9, label: es('Otra'), otherSpecify: true },
          ],
        },
      ],
    },
  ],
};

interface Payload {
  interview: { id: string; startedAt: string };
  context: { case: Record<string, unknown> };
  compiled: CompiledQuestionnaire;
  lastSeq: number;
}

/** Answer review and coding over HTTP on SQL Server (test/review.test.ts). */
describe.skipIf(!configured)('SQL Server: answer review over HTTP', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  let project: string;
  let qid: string;
  let iUser: TestUser;
  let me: Session;
  let sup: Session;
  let reviewer: Session;

  beforeAll(async () => {
    t = await bootstrap();
    tenant = await createTenant(t.owner);
    project = await createProject(t.owner, tenant.id);
    qid = await createQuestionnaire(t.owner, tenant.id, project, { definition, publish: true });
    iUser = await createUser(t.owner, tenant.id, [{ role: 'interviewer', projectId: project }]);
    me = await login(t, iUser, tenant.slug);
    sup = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'supervisor', projectId: project }]),
      tenant.slug,
    );
    reviewer = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'reviewer', projectId: project }]),
      tenant.slug,
    );
  });
  afterAll(async () => {
    await t?.close();
  });
  const rows = async (q: ReturnType<typeof sql>) =>
    ((await q.execute(t.owner)) as { rows: Record<string, unknown>[] }).rows;
  const j = (v: unknown) => JSON.parse(v as string);
  const auditActionsOf = async (caseId: string) =>
    (await rows(sql`SELECT action FROM audit_log WHERE target_id = ${caseId}`)).map(
      (r) => r.action as string,
    );

  const post = (s: Session, path: string, body: object = {}) =>
    s.agent.post(`/api/v1${path}`).set('x-csrf-token', s.csrf).send(body);
  const newCase = () => mkCase(t.owner, tenant.id, project, { holder: iUser.id });
  const session = (p: Payload, state?: unknown): InterviewSession =>
    createInterview(p.compiled, {
      mode: 'CAPI',
      language: 'es',
      seed: p.interview.id,
      now: () => new Date(p.interview.startedAt),
      context: { case: p.context.case },
      ...(state ? { state: state as never } : {}),
    });
  function ops(s: InterviewSession, from: number) {
    return s.drainEvents().map((e, i) => ({
      seq: from + i + 1,
      kind: 'answer' as const,
      variable: e.key,
      oldValue: e.oldValue,
      newValue: e.newValue,
      at: new Date().toISOString(),
      source: e.source,
      reason: e.reason ?? null,
    }));
  }
  /** Interviews a case to the end and submits it. */
  async function interview(
    answers: [string, unknown][],
    device = 'device-review-01',
    questionnaireId = qid,
  ) {
    const caseId = await newCase();
    const p = (
      await post(me, `/projects/${project}/interviews`, {
        id: randomUUID(),
        caseId,
        questionnaireId,
        mode: 'CAPI',
        deviceId: device,
      })
    ).body as Payload;
    const s = session(p);
    for (const [k, v] of answers) {
      s.setAnswer(k, v as never);
      s.next();
    }
    const o = ops(s, 0);
    await post(me, '/interviews/sync', {
      deviceId: device,
      interviews: [{ id: p.interview.id, ops: o, state: s.state(), activeMs: 120_000 }],
    }).expect(200);
    const sub = await post(me, `/interviews/${p.interview.id}/submit`, {
      deviceId: device,
      seq: o.length,
      path: s.pathKeys(),
    });
    expect(sub.status, JSON.stringify(sub.body)).toBe(200);
    return { id: p.interview.id, caseId };
  }

  it('return → fix → resubmit → approve, with the history of both rounds', async () => {
    const { id, caseId } = await interview([
      ['AGE', 30],
      ['WORK', 1],
      ['HOURS', 40],
      ['OCC', 1],
    ]);
    const q = await reviewer.agent.get(`/api/v1/projects/${project}/review/queue`);
    expect(q.body.rows.map((r: { id: string }) => r.id)).toContain(id);
    const row = q.body.rows.find((r: { id: string }) => r.id === id);
    expect(row).toMatchObject({ status: 'submitted', mode: 'CAPI', submissions: 1 });

    // Interviewers cannot review; returning needs a comment.
    expect(
      (await post(me, `/review/interviews/${id}/transition`, { to: 'in_review' })).status,
    ).toBe(403);
    await post(reviewer, `/review/interviews/${id}/transition`, { to: 'in_review' }).expect(200);
    const noComment = await post(reviewer, `/review/interviews/${id}/transition`, {
      to: 'returned',
    });
    expect(noComment.body.code).toBe('COMMENT_REQUIRED');
    await post(reviewer, `/review/interviews/${id}/comments`, {
      variable: 'HOURS',
      body: 'Revise las horas: el formulario dice 45.',
    }).expect(201);
    await post(reviewer, `/review/interviews/${id}/transition`, {
      to: 'returned',
      comment: 'Corrija las horas, por favor.',
    }).expect(200);
    const [c1] = await rows(sql`SELECT status FROM cases WHERE id = ${caseId}`);
    expect(c1!.status).toBe('in_progress');

    // The interviewer sees it, takes it on another device, fixes HOURS and resubmits.
    const mine = await me.agent.get(`/api/v1/projects/${project}/review/returned`);
    expect(mine.body).toEqual([
      expect.objectContaining({
        id,
        comment: 'Corrija las horas, por favor.',
        // The questions with a comment still open, so the interviewer can go straight there.
        questions: [{ variable: 'HOURS', body: 'Revise las horas: el formulario dice 45.' }],
      }),
    ]);
    const d0 = await me.agent.get(`/api/v1/review/interviews/${id}`);
    expect(d0.body.comments.map((c: { variable: string | null }) => c.variable)).toEqual([
      'HOURS',
      null,
    ]);
    expect(d0.body.allowed).toEqual([]);
    const device2 = 'device-review-02';
    const taken = (await post(me, `/interviews/${id}/takeover`, { deviceId: device2 }))
      .body as Payload & {
      interview: { state: unknown };
    };
    const s = session(taken, taken.interview.state);
    s.jumpTo('HOURS');
    s.setAnswer('HOURS', 45);
    while (s.status().state === 'in_progress' && s.next().ok);
    const o = ops(s, taken.lastSeq);
    await post(me, '/interviews/sync', {
      deviceId: device2,
      interviews: [{ id, ops: o, state: s.state() }],
    }).expect(200);
    await post(me, `/review/interviews/${id}/comments`, {
      variable: 'HOURS',
      body: 'Corregido.',
    }).expect(201);
    await post(me, `/interviews/${id}/submit`, {
      deviceId: device2,
      seq: taken.lastSeq + o.length,
      path: s.pathKeys(),
    }).expect(200);
    const [iv] = await rows(
      sql`SELECT status, submissions, answers FROM interviews WHERE id = ${id}`,
    );
    expect(iv).toMatchObject({ status: 'submitted', submissions: 2 });
    expect(j(iv!.answers).HOURS).toBe(45);
    const [c2] = await rows(sql`SELECT status FROM cases WHERE id = ${caseId}`);
    expect(c2!.status).toBe('finalised');

    // History: the first answer (40) and the fix (45), and all comments.
    const d = await reviewer.agent.get(`/api/v1/review/interviews/${id}`);
    const hours = d.body.history.filter((h: { variable: string }) => h.variable === 'HOURS');
    expect(hours.map((h: { newValue: number }) => h.newValue)).toEqual([40, 45]);
    expect(d.body.comments).toHaveLength(3);
    expect(d.body.allowed).toEqual(['in_review', 'returned', 'approved', 'rejected']);
    await post(reviewer, `/review/interviews/${id}/transition`, { to: 'in_review' }).expect(200);
    // The reviewer role may also approve; here the supervisor does.
    await post(sup, `/review/interviews/${id}/transition`, { to: 'approved' }).expect(200);
    const audit = await rows(
      sql`SELECT action FROM audit_log WHERE target_id = ${id} ORDER BY at, id`,
    );
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining(['interview.returned', 'interview.approved']),
    );
    // Whoever approved it may take the approval back for a short while (a key pressed by
    // mistake): an undo, not a reopening, and only theirs.
    const justApproved = await sup.agent.get(`/api/v1/review/interviews/${id}`);
    expect(justApproved.body.allowed).toEqual([]);
    expect(Date.parse(justApproved.body.undoUntil)).toBeGreaterThan(Date.now());
    expect((await reviewer.agent.get(`/api/v1/review/interviews/${id}`)).body.undoUntil).toBeNull();
    expect(
      (await post(reviewer, `/review/interviews/${id}/transition`, { to: 'in_review' })).status,
    ).toBe(403);
    await post(sup, `/review/interviews/${id}/transition`, { to: 'in_review' }).expect(200);
    const [undone] = await rows(
      sql`SELECT details FROM audit_log WHERE target_id = ${id} AND action = 'interview.reviewed'
          ORDER BY at DESC, id DESC`,
    );
    expect(j(undone!.details)).toMatchObject({ from: 'approved', to: 'in_review', undo: true });
    await post(sup, `/review/interviews/${id}/transition`, { to: 'approved' }).expect(200);
    // After that, reopening an approved interview is for whoever runs the project: the
    // supervisor is not offered it nor allowed it; the project manager reads the interview
    // and reopens it.
    await sql`UPDATE interviews SET reviewed_at = DATEADD(minute, -3, reviewed_at)
              WHERE id = ${id}`.execute(t.owner);
    const later = await sup.agent.get(`/api/v1/review/interviews/${id}`);
    expect(later.body).toMatchObject({ allowed: [], undoUntil: null });
    const refused = await post(sup, `/review/interviews/${id}/transition`, { to: 'in_review' });
    expect(refused.status).toBe(403);
    const pm = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'project_manager', projectId: project }]),
      tenant.slug,
    );
    const seen = await pm.agent.get(`/api/v1/review/interviews/${id}`);
    expect(seen.status, JSON.stringify(seen.body)).toBe(200);
    expect(seen.body.allowed).toEqual(['in_review']);
    await post(pm, `/review/interviews/${id}/transition`, { to: 'in_review' }).expect(200);
    await post(sup, `/review/interviews/${id}/transition`, { to: 'approved' }).expect(200);
    // Not once the project is closed: reviewers could not reach it any more.
    const setStatus = (status: string) =>
      pm.agent
        .patch(`/api/v1/projects/${project}`)
        .set('x-csrf-token', pm.csrf)
        .send({ status })
        .expect(200);
    await setStatus('closed');
    try {
      expect((await pm.agent.get(`/api/v1/review/interviews/${id}`)).body.allowed).toEqual([]);
      const closed = await post(pm, `/review/interviews/${id}/transition`, { to: 'in_review' });
      expect(closed.status).toBe(409);
      expect(closed.body.code).toBe('PROJECT_CLOSED');
    } finally {
      await setStatus('active');
    }
    // The interviewer sees their own signals: approved, returned once.
    const own = await me.agent.get(`/api/v1/projects/${project}/review/mine`);
    expect(own.status).toBe(200);
    expect(own.body).toMatchObject({ approved: 1, returned: 1, rejected: 0 });
    expect(own.body.submitted).toBeGreaterThanOrEqual(1);
    // Only those who interview or key forms have signals of their own.
    expect((await reviewer.agent.get(`/api/v1/projects/${project}/review/mine`)).status).toBe(403);
  });

  it('corrections re-run the logic: path changes clear answers; opening new questions is refused', async () => {
    const { id } = await interview([
      ['AGE', 30],
      ['WORK', 1],
      ['HOURS', 40],
      ['OCC', 1],
    ]);
    expect(
      (
        await post(reviewer, `/review/interviews/${id}/correct`, {
          variable: 'AGE',
          value: 31,
          reason: 'Según el DNI',
        })
      ).status,
    ).toBe(403);
    const bad = await post(sup, `/review/interviews/${id}/correct`, {
      variable: 'AGE',
      value: 'treinta',
      reason: 'Prueba',
    });
    expect(bad.status).toBe(400);
    const r = await post(sup, `/review/interviews/${id}/correct`, {
      variable: 'WORK',
      value: 2,
      reason: 'El respondente no trabaja',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.cleared).toEqual(expect.arrayContaining(['HOURS', 'OCC']));
    const [iv] = await rows(sql`SELECT answers FROM interviews WHERE id = ${id}`);
    expect(j(iv!.answers)).toMatchObject({ WORK: 2 });
    expect(j(iv!.answers).HOURS).toBeUndefined();
    const ev = await rows(sql`SELECT variable, source, reason FROM interview_answer_events
      WHERE interview_id = ${id} AND device_id = 'review' ORDER BY seq`);
    expect(ev[0]).toMatchObject({ variable: 'WORK', source: 'reviewer', reason: 'correction' });
    expect(ev.some((e) => e.variable === 'HOURS' && e.reason === 'path_change')).toBe(true);
    // The audit keeps the value before and after, not only the question.
    const [audit] = await rows(sql`SELECT details FROM audit_log
      WHERE target_id = ${id} AND action = 'interview.corrected'`);
    expect(j(audit!.details)).toMatchObject({
      variable: 'WORK',
      before: 1,
      after: 2,
      reason: 'El respondente no trabaja',
    });
    // Back to "works": the answers that fell off come back.
    const back = await post(sup, `/review/interviews/${id}/correct`, {
      variable: 'WORK',
      value: 1,
      reason: 'Sí trabaja',
    });
    expect(back.body.restored).toEqual(expect.arrayContaining(['HOURS', 'OCC']));
    // The same correction again (a retried request): nothing changes, no second comment (I14).
    const count = async () =>
      (
        await rows(sql`SELECT
          (SELECT COUNT(*) FROM review_comments WHERE interview_id = ${id}) AS comments,
          (SELECT state_version FROM interviews WHERE id = ${id}) AS version`)
      )[0];
    const before = await count();
    const retried = await post(sup, `/review/interviews/${id}/correct`, {
      variable: 'WORK',
      value: 1,
      reason: 'Sí trabaja',
    });
    expect(retried.status, JSON.stringify(retried.body)).toBe(200);
    expect(retried.body).toMatchObject({ cleared: [], restored: [] });
    expect(await count()).toEqual(before);
    // A new reason for the same value is kept as a comment, still with no new version.
    await post(sup, `/review/interviews/${id}/correct`, {
      variable: 'WORK',
      value: 1,
      reason: 'Confirmado por teléfono',
    }).expect(200);
    expect(await count()).toEqual({ ...before, comments: Number(before!.comments) + 1 });
    // An interview that never had HOURS cannot be switched to "works" by a reviewer.
    const short = await interview([
      ['AGE', 50],
      ['WORK', 2],
    ]);
    const open = await post(sup, `/review/interviews/${short.id}/correct`, {
      variable: 'WORK',
      value: 1,
      reason: 'Prueba',
    });
    expect(open.body).toMatchObject({ code: 'PATH_INCOMPLETE', opened: 'HOURS' });
    await post(sup, `/review/interviews/${id}/transition`, { to: 'approved' }).expect(200);
    const late = await post(sup, `/review/interviews/${id}/correct`, {
      variable: 'AGE',
      value: 32,
      reason: 'Tarde',
    });
    expect(late.body.code).toBe('NOT_IN_REVIEW');
  });

  it('the audit of a correction to a personal question keeps no value', async () => {
    const personal = {
      ...definition,
      id: 'REVIEW_PERSONAL',
      sections: definition.sections.map((sec) => ({
        ...sec,
        items: sec.items.map((it) => (it.id === 'AGE' ? { ...it, personal: true } : it)),
      })),
    };
    const pq = await createQuestionnaire(t.owner, tenant.id, project, {
      definition: personal,
      publish: true,
    });
    const { id } = await interview(
      [
        ['AGE', 30],
        ['WORK', 2],
      ],
      'device-review-01',
      pq,
    );
    await post(sup, `/review/interviews/${id}/correct`, {
      variable: 'AGE',
      value: 31,
      reason: 'Según el documento',
    }).expect(200);
    const [audit] = await rows(sql`SELECT details FROM audit_log
      WHERE target_id = ${id} AND action = 'interview.corrected'`);
    const details = j(audit!.details);
    expect(details).toMatchObject({ variable: 'AGE', valuesWithheld: 'personal' });
    expect(details.before).toBeUndefined();
    expect(details.after).toBeUndefined();
  });

  it('rejecting sends the case back; flags and the queue filters work', async () => {
    const { id, caseId } = await interview([
      ['AGE', 30],
      ['WORK', 2],
    ]);
    await sql`UPDATE interviews SET flags = '{"speeding": 400}' WHERE id = ${id}`.execute(t.owner);
    const flagged = await sup.agent.get(`/api/v1/projects/${project}/review/queue?flag=speeding`);
    expect(flagged.body.rows.map((r: { id: string }) => r.id)).toEqual([id]);
    // The queue counts each interviewer's interviews and the flagged ones among them.
    expect(flagged.body.interviewers).toEqual([
      { id: iUser.id.toLowerCase(), name: expect.any(String), interviews: 1, flagged: 1 },
    ]);
    const all = await sup.agent.get(`/api/v1/projects/${project}/review/queue`);
    const byMe = all.body.interviewers.find((x: { id: string }) => x.id === iUser.id.toLowerCase());
    expect(byMe.flagged).toBeGreaterThanOrEqual(1);
    expect(byMe.interviews).toBe(all.body.total);
    // By result: this interview has none of the outcome asked for.
    const refusals = await sup.agent.get(
      `/api/v1/projects/${project}/review/queue?disposition=REFUSAL`,
    );
    expect(refusals.body.rows.map((r: { id: string }) => r.id)).not.toContain(id);
    expect(
      (await sup.agent.get(`/api/v1/projects/${project}/review/queue?disposition=NOPE`)).status,
    ).toBe(400);
    // By part of the case's id; LIKE wildcards in the text are taken literally.
    const [cs] = await rows(sql`SELECT external_id FROM cases WHERE id = ${caseId}`);
    const ext = cs!.external_id as string;
    const found = await sup.agent.get(
      `/api/v1/projects/${project}/review/queue?q=${encodeURIComponent(ext.slice(1))}`,
    );
    expect(found.body.rows.map((r: { id: string }) => r.id)).toContain(id);
    for (const r of found.body.rows as { externalId: string | null }[])
      expect(r.externalId).toContain(ext.slice(1));
    const none = await sup.agent.get(`/api/v1/projects/${project}/review/queue?q=%25`);
    expect(none.body.total).toBe(0);
    // Rejecting has no way back: it says why, and the screen knows whether the case returns.
    expect((await sup.agent.get(`/api/v1/review/interviews/${id}`)).body.rejectReopensCase).toBe(
      true,
    );
    for (const comment of [undefined, '   ']) {
      const bare = await post(sup, `/review/interviews/${id}/transition`, {
        to: 'rejected',
        ...(comment === undefined ? {} : { comment }),
      });
      expect(bare.status).toBe(400);
      expect(bare.body.code).toBe('COMMENT_REQUIRED');
    }
    await post(sup, `/review/interviews/${id}/transition`, {
      to: 'rejected',
      comment: 'Entrevista inventada',
    }).expect(200);
    const [c] = await rows(sql`SELECT status, disposition FROM cases WHERE id = ${caseId}`);
    expect(c).toMatchObject({ status: 'assigned', disposition: null });
    const bad = await post(sup, `/review/interviews/${id}/transition`, { to: 'approved' });
    expect(bad.body.code).toBe('BAD_TRANSITION');
    // Others' interviews are not visible to an interviewer.
    const other = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'interviewer', projectId: project }]),
      tenant.slug,
    );
    expect((await other.agent.get(`/api/v1/review/interviews/${id}`)).status).toBe(404);
  });

  it('a person who is not the one of the record: the case closes as ineligible and its interviews are rejected', async () => {
    const { id, caseId } = await interview([
      ['AGE', 41],
      ['WORK', 2],
    ]);
    // An interviewer may not do it (it needs case editing and the review permission).
    expect(
      (await post(me, `/projects/${project}/cases/${caseId}/misidentified`, { note: 'No era' }))
        .status,
    ).toBe(403);
    // A reason is needed.
    expect(
      (await post(sup, `/projects/${project}/cases/${caseId}/misidentified`, { note: ' ' })).status,
    ).toBe(400);

    const ok = await post(sup, `/projects/${project}/cases/${caseId}/misidentified`, {
      note: 'Contestó el hermano, no la persona del registro',
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body).toEqual({ disposition: 'MISIDENTIFIED', rejected: [id] });
    const [c] = await rows(
      sql`SELECT status, disposition, assigned_to FROM cases WHERE id = ${caseId}`,
    );
    expect(c).toMatchObject({ status: 'finalised', disposition: 'MISIDENTIFIED' });
    const [iv] = await rows(sql`SELECT status FROM interviews WHERE id = ${id}`);
    expect(iv).toMatchObject({ status: 'rejected' });
    // The history keeps what it was before, who and why; the reviewers see the note on the interview.
    const [ev] = await rows(
      sql`SELECT details FROM case_events WHERE case_id = ${caseId} AND type = 'misidentified'`,
    );
    expect(j(ev!.details)).toMatchObject({
      note: 'Contestó el hermano, no la persona del registro',
      from: { status: 'finalised', disposition: 'COMPLETE' },
      interviews: [{ id, status: 'submitted' }],
    });
    const notes = await rows(sql`SELECT body FROM review_comments WHERE interview_id = ${id}`);
    expect(notes.map((r) => r.body)).toContain('Contestó el hermano, no la persona del registro');
    // Doing it again changes nothing.
    const again = await post(sup, `/projects/${project}/cases/${caseId}/misidentified`, {
      note: 'otra vez',
    });
    expect(again.body).toEqual({ disposition: 'MISIDENTIFIED', rejected: [] });
    expect(await auditActionsOf(caseId)).toContain('case.misidentified');

    // Two at once (a double click): the case is locked, so one does it and the other finds it done.
    const second = await interview([
      ['AGE', 42],
      ['WORK', 2],
    ]);
    const both = await Promise.all(
      ['Era el vecino', 'Era la prima'].map((note) =>
        post(sup, `/projects/${project}/cases/${second.caseId}/misidentified`, { note }),
      ),
    );
    expect(both.map((r) => r.status)).toEqual([200, 200]);
    expect(both.map((r) => r.body.rejected.length).sort()).toEqual([0, 1]);
    const events = await rows(
      sql`SELECT id FROM case_events WHERE case_id = ${second.caseId} AND type = 'misidentified'`,
    );
    expect(events).toHaveLength(1);
    const comments = await rows(
      sql`SELECT body FROM review_comments WHERE interview_id = ${second.id}`,
    );
    expect(comments).toHaveLength(1);
  });

  it('codes "other" texts in bulk and writes the code to every interview', async () => {
    const a = await interview([
      ['AGE', 40],
      ['WORK', 1],
      ['HOURS', 10],
      ['OCC', 9],
      ['OCC_OTHER', 'Carpintero'],
    ]);
    await interview([
      ['AGE', 41],
      ['WORK', 1],
      ['HOURS', 12],
      ['OCC', 9],
      ['OCC_OTHER', ' carpintero '],
    ]);
    const [iv] = await rows(sql`SELECT flags FROM interviews WHERE id = ${a.id}`);
    expect(j(iv!.flags).otherText).toBe(1);
    const overview = await sup.agent.get(`/api/v1/projects/${project}/coding`);
    expect(overview.body).toEqual([{ variable: 'OCC_OTHER', total: 2, uncoded: 2 }]);
    await sup.agent
      .put(`/api/v1/projects/${project}/coding/OCC_OTHER/codes`)
      .set('x-csrf-token', sup.csrf)
      .send({ codes: [{ code: 71, label: 'Construcción' }] })
      .expect(200);
    const r = await post(sup, `/projects/${project}/coding/OCC_OTHER/assign`, {
      texts: ['Carpintero'],
      code: 71,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.changed).toBe(2);
    expect(r.body.texts).toEqual([expect.objectContaining({ count: 2, code: 71 })]);
    const [coded] = await rows(sql`SELECT answers FROM interviews WHERE id = ${a.id}`);
    expect(j(coded!.answers).OCC_CODE).toBe(71);
    // A code in use cannot be removed.
    const rm = await sup.agent
      .put(`/api/v1/projects/${project}/coding/OCC_OTHER/codes`)
      .set('x-csrf-token', sup.csrf)
      .send({ codes: [] });
    expect(rm.body.code).toBe('CODE_IN_USE');
  });
  it('codes of "other" texts outlive corrections and syncs, while their text stays', async () => {
    const { id } = await interview([
      ['AGE', 50],
      ['WORK', 1],
      ['HOURS', 20],
      ['OCC', 9],
      ['OCC_OTHER', 'Albañil'],
    ]);
    await sup.agent
      .put(`/api/v1/projects/${project}/coding/OCC_OTHER/codes`)
      .set('x-csrf-token', sup.csrf)
      .send({
        codes: [
          { code: 71, label: 'Construcción' },
          { code: 72, label: 'Obras' },
        ],
      })
      .expect(200);
    await post(sup, `/projects/${project}/coding/OCC_OTHER/assign`, {
      texts: ['Albañil'],
      code: 72,
    }).expect(200);
    const code = async () =>
      (
        j((await rows(sql`SELECT answers FROM interviews WHERE id = ${id}`))[0]!.answers) as {
          OCC_CODE?: number;
        }
      ).OCC_CODE;
    expect(await code()).toBe(72);
    // A reviewer's correction rebuilds the answers: the code stays.
    await post(sup, `/review/interviews/${id}/correct`, {
      variable: 'AGE',
      value: 51,
      reason: 'Según el documento',
    }).expect(200);
    expect(await code()).toBe(72);
    // Returned and fixed on a device: the code stays while the text does, then goes with it.
    await post(sup, `/review/interviews/${id}/transition`, {
      to: 'returned',
      comment: 'Revise las horas.',
    }).expect(200);
    const device2 = 'device-review-03';
    const taken = (await post(me, `/interviews/${id}/takeover`, { deviceId: device2 }))
      .body as Payload & { interview: { state: unknown } };
    const s = session(taken, taken.interview.state);
    s.jumpTo('HOURS');
    s.setAnswer('HOURS', 25);
    let seq = taken.lastSeq;
    const send = async () => {
      const o = ops(s, seq);
      seq += o.length;
      await post(me, '/interviews/sync', {
        deviceId: device2,
        interviews: [{ id, ops: o, state: s.state() }],
      }).expect(200);
    };
    await send();
    expect(await code()).toBe(72);
    s.jumpTo('OCC_OTHER');
    s.setAnswer('OCC_OTHER', 'Gasfitero');
    await send();
    expect(await code()).toBeUndefined();
  });

  it('nobody approves or corrects an interview they conducted, but whoever runs the project', async () => {
    const answers: [string, unknown][] = [
      ['AGE', 30],
      ['WORK', 1],
      ['HOURS', 40],
      ['OCC', 1],
    ];
    const supU = await createUser(t.owner, tenant.id, [{ role: 'supervisor', projectId: project }]);
    const s2 = await login(t, supU, tenant.slug);
    // The supervisor did this interview themselves (on a device of their own).
    const { id } = await interview(answers);
    await sql`UPDATE interviews SET interviewer_id = ${supU.id} WHERE id = ${id}`.execute(t.owner);
    const seen = await s2.agent.get(`/api/v1/review/interviews/${id}`);
    expect(seen.status).toBe(200);
    expect(seen.body.allowed).not.toContain('approved');
    expect(seen.body.allowed).not.toContain('rejected');
    expect(seen.body.canCorrect).toBe(false);
    for (const to of ['approved', 'rejected']) {
      const res = await post(s2, `/review/interviews/${id}/transition`, { to });
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('OWN_INTERVIEW');
    }
    const fix = await post(s2, `/review/interviews/${id}/correct`, {
      variable: 'AGE',
      value: 31,
      reason: 'Me equivoqué',
    });
    expect(fix.status).toBe(403);
    expect(fix.body.code).toBe('OWN_INTERVIEW');
    // Someone else decides.
    await post(sup, `/review/interviews/${id}/transition`, { to: 'approved' }).expect(200);

    // Whoever runs the project and approves (here an administrator) may: a small team is not
    // stuck. The log says it was their own.
    const pmU = await createUser(t.owner, tenant.id, [{ role: 'admin' }]);
    const pm = await login(t, pmU, tenant.slug);
    const other = await interview(answers);
    await sql`UPDATE interviews SET interviewer_id = ${pmU.id} WHERE id = ${other.id}`.execute(
      t.owner,
    );
    await post(pm, `/review/interviews/${other.id}/transition`, { to: 'approved' }).expect(200);
    const [logged] = await rows(
      sql`SELECT details FROM audit_log WHERE target_id = ${other.id} AND action = 'interview.approved'`,
    );
    expect(j(logged!.details)).toMatchObject({ ownInterview: true });
  });

  it('an interviewer taken off the project no longer reads or comments their interviews', async () => {
    const { id } = await interview([
      ['AGE', 30],
      ['WORK', 2],
    ]);
    await post(sup, `/review/interviews/${id}/transition`, {
      to: 'returned',
      comment: 'Revise la edad.',
    }).expect(200);
    expect((await me.agent.get(`/api/v1/review/interviews/${id}`)).status).toBe(200);
    // Still an interviewer elsewhere, so the guard lets the requests in.
    const elsewhere = await createProject(t.owner, tenant.id);
    await sql`UPDATE memberships SET project_id = ${elsewhere}
      WHERE user_id = ${iUser.id} AND project_id = ${project}`.execute(t.owner);
    try {
      expect((await me.agent.get(`/api/v1/review/interviews/${id}`)).status).toBe(404);
      const said = await post(me, `/review/interviews/${id}/comments`, { body: 'Ya está.' });
      expect(said.status).toBe(404);
    } finally {
      await sql`UPDATE memberships SET project_id = ${project}
        WHERE user_id = ${iUser.id} AND project_id = ${elsewhere}`.execute(t.owner);
    }
  });

  it("flags speeding against the median length of the version's completes in the same mode", async () => {
    const [v] = await rows(
      sql`SELECT id FROM questionnaire_versions WHERE questionnaire_id = ${qid}`,
    );
    const usual = async (n: number, mode: string) => {
      const ids: string[] = [];
      for (let k = 0; k < n; k++) {
        const id = randomUUID();
        ids.push(id);
        await sql`INSERT INTO interviews (id, tenant_id, project_id, questionnaire_version_id, mode,
            interviewer_id, status, disposition, language, answers, state, context, device_id,
            started_at, submitted_at, active_ms)
          VALUES (${id}, ${tenant.id}, ${project}, ${v!.id as string}, ${mode}, ${iUser.id}, 'approved',
            'COMPLETE', 'es', '{}', '{}', '{}', 'dev', DATEADD(day, -1, SYSDATETIMEOFFSET()),
            DATEADD(day, -1, SYSDATETIMEOFFSET()), ${600_000 + k})`.execute(t.owner);
      }
      return ids;
    };
    const answers: [string, unknown][] = [
      ['AGE', 30],
      ['WORK', 1],
      ['HOURS', 40],
      ['OCC', 1],
    ];
    const flags = async (id: string) =>
      j((await rows(sql`SELECT flags FROM interviews WHERE id = ${id}`))[0]!.flags);
    // The earlier tests' interviews leave the comparison while this one runs (untimed ones
    // are not compared): it counts only the completes made here.
    const earlier = await rows(
      sql`SELECT id, active_ms FROM interviews WHERE questionnaire_version_id = ${v!.id as string}`,
    );
    await sql`UPDATE interviews SET active_ms = 0
      WHERE questionnaire_version_id = ${v!.id as string}`.execute(t.owner);
    // 2 minutes against completes of 10: 30 s a question passes the fixed rule, and 19
    // face-to-face completes (with any number by telephone) are too few to compare with.
    const added = [...(await usual(19, 'CAPI')), ...(await usual(25, 'CATI'))];
    try {
      expect((await flags((await interview(answers)).id)).speeding).toBeUndefined();
      // The twentieth: under 40% of the median is speeding.
      added.push(...(await usual(1, 'CAPI')));
      expect((await flags((await interview(answers)).id)).speeding).toBe(30_000);
    } finally {
      await sql`DELETE FROM interviews WHERE id IN (${sql.join(added)})`.execute(t.owner);
      for (const e of earlier)
        await sql`UPDATE interviews SET active_ms = ${e.active_ms as number}
          WHERE id = ${e.id as string}`.execute(t.owner);
    }
  });

  it("puts each interviewer's first submissions in the review sample up to the minimum", async () => {
    // No random share: only the minimum (2 by default) picks interviews.
    await sql`UPDATE projects SET settings = JSON_MODIFY(settings, '$.review',
        JSON_QUERY(N'{"samplePercent":0}')) WHERE id = ${project}`.execute(t.owner);
    await sql`UPDATE interviews SET sampled = 0 WHERE interviewer_id = ${iUser.id}`.execute(
      t.owner,
    );
    try {
      const sampled = [];
      for (let k = 0; k < 3; k++) {
        const { id } = await interview([
          ['AGE', 30 + k],
          ['WORK', 2],
        ]);
        sampled.push(
          (await rows(sql`SELECT sampled FROM interviews WHERE id = ${id}`))[0]!.sampled,
        );
      }
      expect(sampled).toEqual([true, true, false]);
    } finally {
      await sql`UPDATE projects SET settings = JSON_MODIFY(settings, '$.review', NULL)
        WHERE id = ${project}`.execute(t.owner);
    }
  });
});

/** Fraud-risk score (ADR 0001): the nightly recompute and the queue ordered by risk. */
describe.skipIf(!configured)('SQL Server: fraud-risk score', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  let project: string;
  let version: string;
  let iUser: TestUser;
  let reviewer: Session;

  const exec = (q: ReturnType<typeof sql>) => q.execute(t.owner);
  const rows = async (q: ReturnType<typeof sql>) =>
    ((await q.execute(t.owner)) as { rows: Record<string, unknown>[] }).rows;

  beforeAll(async () => {
    t = await bootstrap();
    tenant = await createTenant(t.owner);
    project = await createProject(t.owner, tenant.id);
    const qid = await createQuestionnaire(t.owner, tenant.id, project, {
      definition,
      publish: true,
    });
    version = (
      (await rows(sql`SELECT id FROM questionnaire_versions WHERE questionnaire_id = ${qid}`))[0]!
        .id as string
    ).toLowerCase();
    iUser = await createUser(t.owner, tenant.id, [{ role: 'interviewer', projectId: project }]);
    reviewer = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'reviewer', projectId: project }]),
      tenant.slug,
    );
  });
  afterAll(async () => {
    await t?.close();
  });

  async function submitted(
    at: { lat: number; lng: number; accuracy?: number } | null,
    minutesAgo = 5,
  ) {
    const id = randomUUID();
    await exec(sql`INSERT INTO interviews (id, tenant_id, project_id, questionnaire_version_id, mode,
        interviewer_id, status, language, answers, state, context, device_id, started_at, submitted_at)
      VALUES (${id}, ${tenant.id}, ${project}, ${version}, 'CAPI', ${iUser.id}, 'submitted', 'es',
        '{}', '{}', '{}', 'dev', DATEADD(minute, ${-minutesAgo}, SYSDATETIMEOFFSET()),
        DATEADD(minute, ${-minutesAgo}, SYSDATETIMEOFFSET()))`);
    if (at)
      await exec(sql`INSERT INTO interview_paradata (id, tenant_id, interview_id, device_id, seq, type, at, payload)
        VALUES (${randomUUID()}, ${tenant.id}, ${id}, 'dev', 1, 'gps', SYSDATETIMEOFFSET(),
          ${JSON.stringify({ when: 'start', ...at })})`);
    return id;
  }
  const flagsOf = async (id: string) =>
    JSON.parse(
      (await rows(sql`SELECT flags FROM interviews WHERE id = ${id}`))[0]!.flags as string,
    );

  it('flags interviews of one interviewer started in the same place, and orders the queue by risk', async () => {
    const spot = { lat: -12.0464, lng: -77.0428 };
    const clustered = [] as string[];
    for (let i = 0; i < 4; i++)
      clustered.push(await submitted({ lat: spot.lat + i * 0.00005, lng: spot.lng }, 10 - i));
    const alone = await submitted({ lat: -13.5, lng: -71.97 }, 1);

    const n = await t.app.get(ReviewRisk).riskAll();
    // Every organisation in the shared database is recomputed, not only this one.
    expect(n).toBeGreaterThanOrEqual(4);
    for (const id of clustered) {
      const f = await flagsOf(id);
      expect(f.positionCluster).toEqual({ interviews: 4, metres: 50 });
      expect(f.risk).toBe(35);
    }
    expect((await flagsOf(alone)).risk).toBeUndefined();
    // A second pass changes nothing.
    expect(await t.app.get(ReviewRisk).riskAll()).toBe(0);

    const byRisk = await reviewer.agent
      .get(`/api/v1/projects/${project}/review/queue`)
      .query({ sort: 'risk' });
    expect(byRisk.status, JSON.stringify(byRisk.body)).toBe(200);
    expect(
      byRisk.body.rows.slice(0, 4).every((r: { flags: { risk?: number } }) => r.flags.risk === 35),
    ).toBe(true);
    expect(byRisk.body.rows.at(-1).id).toBe(alone);
    const filtered = await reviewer.agent
      .get(`/api/v1/projects/${project}/review/queue`)
      .query({ flag: 'positionCluster' });
    expect(filtered.body.total).toBe(4);
  });

  it("flags an interview started far from its case's geocoded address, when the project asks", async () => {
    await exec(sql`UPDATE projects SET settings = JSON_MODIFY(settings, '$.review',
        JSON_QUERY(N'{"risk":{"farFromAddressMetres":1000}}')) WHERE id = ${project}`);
    const caseId = await mkCase(t.owner, tenant.id, project);
    // A first contact with no position is skipped; the geocoded one is the address.
    await exec(sql`INSERT INTO contacts (id, tenant_id, case_id, type, value)
      VALUES (${randomUUID()}, ${tenant.id}, ${caseId}, 'phone', '+51987650002')`);
    await exec(sql`INSERT INTO contacts (id, tenant_id, case_id, type, value, lat, lng)
      VALUES (${randomUUID()}, ${tenant.id}, ${caseId}, 'address', 'Av. Lima 100', -12.0464, -77.0428)`);
    // Another interview of the version with time on a question: the sample the dwell times of
    // the next one are compared with (it has none of its own, so no short pages).
    const timed = await submitted(null, 2);
    await exec(sql`INSERT INTO interview_paradata (id, tenant_id, interview_id, device_id, seq, type, at, payload)
      VALUES (${randomUUID()}, ${tenant.id}, ${timed}, 'dev', 1, 'leave_question', SYSDATETIMEOFFSET(),
        ${JSON.stringify({ key: 'AGE', ms: 4000 })})`);
    const far = await submitted({ lat: -12.1, lng: -77.0428 }, 1);
    await exec(sql`UPDATE interviews SET case_id = ${caseId} WHERE id = ${far}`);

    await t.app.get(ReviewRisk).riskAll();
    const f = await flagsOf(far);
    // About 5.9 km south of the address.
    expect(f.farFromAddress.metres).toBeGreaterThan(5000);
    expect(f.farFromAddress.metres).toBeLessThan(7000);
    expect(f.risk).toBe(30);
  });

  it("compares a submission's answers with the same interviewer's latest interviews", async () => {
    const answersOf = (changes: Record<string, unknown>) => ({
      ...Object.fromEntries(Array.from({ length: 20 }, (_, k) => [`Q${k + 1}`, (k % 3) + 1])),
      ...changes,
    });
    const items = Array.from({ length: 20 }, (_, k) => ({
      kind: 'question',
      id: `Q${k + 1}`,
      name: `Q${k + 1}`,
      type: 'single',
      text: { es: '?' },
      options: [1, 2, 3].map((code) => ({ code, label: { es: String(code) } })),
    }));
    const compiled = compile(
      Questionnaire.parse({
        id: 'DUP',
        title: { es: 'Dup' },
        defaultLanguage: 'es',
        languages: ['es'],
        sections: [{ id: 'S', title: { es: 'S' }, items }],
      }),
    );
    const copy = await submitted(null, 3);
    const other = await submitted(null, 2);
    await exec(
      sql`UPDATE interviews SET answers = ${JSON.stringify(answersOf({ Q1: 3 }))} WHERE id = ${copy}`,
    );
    // Another interviewer's identical interview is not compared.
    await exec(sql`UPDATE interviews SET answers = ${JSON.stringify(answersOf({}))},
        interviewer_id = ${(await createUser(t.owner, tenant.id, [{ role: 'interviewer', projectId: project }])).id}
      WHERE id = ${other}`);
    const risk = RiskSettings.parse({});
    const found = await t.app
      .get<ReviewRepo>(REVIEW_REPO)
      .inTenant(tenant.id, (tx) =>
        t.app
          .get(ReviewRisk)
          .nearDuplicateOf(
            tx,
            { id: randomUUID(), interviewerId: iUser.id, versionId: version },
            compiled,
            answersOf({}),
            risk,
          ),
      );
    expect(found).toEqual({ percent: 95, of: 20, interview: copy });
  });

  it('leaves imprecise fixes out, and flags an interview that ended far from where it started', async () => {
    // Four starts in one place, but each reported to within 800 m only: no cluster.
    const spot = { lat: -16.4, lng: -71.5 };
    const vague = [] as string[];
    for (let i = 0; i < 4; i++)
      vague.push(await submitted({ ...spot, lat: spot.lat + i * 0.00005, accuracy: 800 }, 4 - i));
    // Started precisely, ended 2 km away (also precise): moved.
    const moved = await submitted({ lat: -8.11, lng: -79.03, accuracy: 12 }, 1);
    const end = async (id: string, at: { lat: number; lng: number; accuracy: number }) =>
      exec(sql`INSERT INTO interview_paradata (id, tenant_id, interview_id, device_id, seq, type, at, payload)
        VALUES (${randomUUID()}, ${tenant.id}, ${id}, 'dev', 2, 'gps', SYSDATETIMEOFFSET(),
          ${JSON.stringify({ when: 'end', ...at })})`);
    await end(moved, { lat: -8.11 + 2000 / 111_195, lng: -79.03, accuracy: 15 });
    // The same distance with an end fix of 3 km accuracy says nothing.
    const unsure = await submitted({ lat: -6.77, lng: -79.84, accuracy: 12 }, 1);
    await end(unsure, { lat: -6.77 + 2000 / 111_195, lng: -79.84, accuracy: 3000 });

    await t.app.get(ReviewRisk).riskAll();
    for (const id of vague) expect((await flagsOf(id)).positionCluster).toBeUndefined();
    const f = await flagsOf(moved);
    // 2,000 m less the two accuracies.
    expect(f.positionMoved.metres).toBeGreaterThan(1960);
    expect(f.positionMoved.metres).toBeLessThan(1980);
    expect(f.risk).toBe(20);
    expect((await flagsOf(unsure)).positionMoved).toBeUndefined();
  });
});
