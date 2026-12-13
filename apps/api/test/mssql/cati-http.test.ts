import { randomUUID } from 'node:crypto';
import { callWindowOf, hoursOpenAt, localMinutes, type CallWindow } from '@wansurvey/schema';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createQuestionnaire,
  get,
  newCase,
  newContact,
  patch,
  post,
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
  id: 'PHONE',
  title: { es: 'Teléfono' },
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
  scripts: [
    {
      id: 'HELLO',
      anchor: { at: 'start' },
      modes: ['CATI'],
      body: { es: 'Buenos días, llamo a {{case.city}}.' },
    },
    {
      id: 'BUSY',
      anchor: { at: 'callOutcome', outcome: 'refusal' },
      modes: ['CATI'],
      body: { es: 'Gracias por su tiempo.' },
    },
  ],
};

const ALL_DAY = { from: '00:00', to: '00:00' };

/**
 * Telephone interviewing over HTTP on SQL Server: the call
 * queue and its locks, outcomes and retries, callbacks inside calling hours, and the last attempt.
 */
describe.skipIf(!configured)('SQL Server: telephone interviewing over HTTP', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };

  beforeAll(async () => {
    t = await bootstrap();
    tenant = await createTenant(t.owner);
  });
  afterAll(async () => {
    await t?.close();
  });

  const rows = async (q: ReturnType<typeof sql>) =>
    ((await q.execute(t.owner)) as { rows: Record<string, unknown>[] }).rows;

  /** A project of its own per test, with all-day calling hours unless given. */
  async function setup(cati: object = {}, def: object = definition) {
    const project = await createProject(t.owner, tenant.id);
    const qid = await createQuestionnaire(t.owner, tenant.id, project, {
      definition: def,
      publish: true,
    });
    const hours = (h: object) =>
      setSettings(t.owner, project, {
        assignmentMode: 'assigned',
        cati: { callingHours: h, maxAttempts: 3, ...cati },
      });
    await hours(ALL_DAY);
    await sql`UPDATE projects SET timezone = 'America/Lima' WHERE id = ${project}`.execute(t.owner);
    const users: TestUser[] = [];
    const sessions: Session[] = [];
    for (let i = 0; i < 2; i++) {
      const u = await createUser(t.owner, tenant.id, [{ role: 'interviewer', projectId: project }]);
      users.push(u);
      sessions.push(await login(t, u, tenant.slug));
    }
    async function mkCase(
      holder: string | null,
      x: { priority?: number; timezone?: string; phone?: boolean } = {},
    ) {
      const id = await newCase(t.owner, tenant.id, project, {
        holder,
        sample: { city: 'Lima', ...(x.timezone ? { timezone: x.timezone } : {}) },
      });
      if (x.priority)
        await sql`UPDATE cases SET priority = ${x.priority} WHERE id = ${id}`.execute(t.owner);
      if (x.phone !== false) await newContact(t.owner, tenant.id, id);
      return id;
    }
    return { project, qid, users, sessions, newCase: mkCase, hours };
  }

  it('serves cases best first, locks them, and says why when there is none', async () => {
    const { project, users, sessions, newCase: mk } = await setup();
    const [u] = users;
    const [me] = sessions;
    const low = await mk(u!.id);
    const high = await mk(u!.id, { priority: 5 });
    await mk(u!.id, { phone: false });
    await mk(u!.id, { timezone: 'Asia/Tokyo' }); // all day: still eligible

    // The preview says what comes next, and takes nothing: no lock, no call (19).
    const peek = await get(me!, `/projects/${project}/cati/peek`);
    expect(peek.status, JSON.stringify(peek.body)).toBe(200);
    expect(peek.body.next).toMatchObject({ kind: 'new', attempts: 0, at: null });
    const [free] = await rows(
      sql`SELECT call_lock_user_id, (SELECT COUNT(*) FROM call_attempts WHERE case_id = ${high}) AS calls
          FROM cases WHERE id = ${high}`,
    );
    expect(free).toMatchObject({ call_lock_user_id: null, calls: 0 });
    // Someone with no case of theirs is told why.
    const none = await get(sessions[1]!, `/projects/${project}/cati/peek`);
    expect(none.body).toMatchObject({ next: null, reason: 'empty' });

    const a = await post(me!, `/projects/${project}/cati/next`);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body.case.id).toBe(high);
    // With a call open, the preview names it: "Next case" serves it again.
    const openPeek = await get(me!, `/projects/${project}/cati/peek`);
    expect(openPeek.body.next).toMatchObject({ kind: 'open', externalId: a.body.case.externalId });
    // The number is read masked; the dial link hands the whole number to the phone.
    expect(a.body.phones).toEqual([
      expect.objectContaining({ masked: '••4321', dial: 'tel:+51987654321', label: 'Móvil' }),
    ]);
    expect(a.body.phones[0].value).toBeUndefined();
    expect(a.body.scripts.intro).toEqual([{ id: 'HELLO', text: 'Buenos días, llamo a Lima.' }]);
    expect(a.body.scripts.outcomes.refusal[0].text).toBe('Gracias por su tiempo.');
    // Showing the numbers is recorded once per case (K5).
    const [views] = await rows(
      sql`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'case.pii_viewed' AND target_id = ${high}`,
    );
    expect(Number(views!.n)).toBe(1);
    // Asking again returns the same open call.
    const again = await post(me!, `/projects/${project}/cati/next`);
    expect(again.body.attempt.id).toBe(a.body.attempt.id);
    const [locked] = await rows(sql`SELECT call_lock_user_id FROM cases WHERE id = ${high}`);
    expect((locked!.call_lock_user_id as string).toLowerCase()).toBe(u!.id);

    expect((await post(me!, `/cati/attempts/${a.body.attempt.id}/release`)).status).toBe(200);
    const b = await post(me!, `/projects/${project}/cati/next`);
    expect(b.body.case.id).toBe(high); // a release is not an attempt
    expect(
      (await post(me!, `/cati/attempts/${b.body.attempt.id}/outcome`, { outcome: 'wrong_number' }))
        .status,
    ).toBe(200);
    const c = await post(me!, `/projects/${project}/cati/next`);
    expect(c.body.case.id).toBe(low);
    // The shift so far: one recorded call (the release and the open call do not count).
    const since = new Date(Date.now() - 3_600_000).toISOString();
    const shift = await get(
      me!,
      `/projects/${project}/cati/shift?since=${encodeURIComponent(since)}`,
    );
    expect(shift.status, JSON.stringify(shift.body)).toBe(200);
    expect(shift.body).toMatchObject({ calls: 1, contacts: 0, completes: 0 });
    expect(shift.body.talkMs).toBeGreaterThanOrEqual(0);
    const other = await get(
      sessions[1]!,
      `/projects/${project}/cati/shift?since=${encodeURIComponent(since)}`,
    );
    expect(other.body.calls).toBe(0);
    expect((await get(me!, `/projects/${project}/cati/shift?since=yesterday`)).status).toBe(400);
  });

  it('schedules retries, finalises after the last attempt, and books callbacks in hours', async () => {
    const { project, users, sessions, newCase: mk, hours } = await setup();
    const [u] = users;
    const [me] = sessions;
    const caseId = await mk(u!.id);
    const a = await post(me!, `/projects/${project}/cati/next`);
    const phone = a.body.phones[0].id;
    const busy = await post(me!, `/cati/attempts/${a.body.attempt.id}/outcome`, {
      outcome: 'busy',
      contactId: phone,
      note: 'Ocupado',
    });
    expect(busy.body).toMatchObject({ disposition: 'BUSY', final: false });
    const [row] = await rows(
      sql`SELECT attempts, disposition, next_contact_at, call_lock_user_id FROM cases WHERE id = ${caseId}`,
    );
    expect(row).toMatchObject({ attempts: 1, disposition: 'BUSY', call_lock_user_id: null });
    expect(new Date(row!.next_contact_at as Date).getTime()).toBeGreaterThan(
      Date.now() + 14 * 60_000,
    );
    const [att] = await rows(
      sql`SELECT number_masked, outcome FROM call_attempts WHERE id = ${a.body.attempt.id}`,
    );
    expect(att).toMatchObject({ number_masked: '••4321', outcome: 'busy' });
    // Not due yet.
    const none = await post(me!, `/projects/${project}/cati/next`);
    expect(none.status).toBe(204);
    expect(none.headers['x-queue-reason']).toBe('empty');
    expect(none.headers['x-next-callback']).toBeDefined();
    // A recorded call cannot change.
    expect(
      (await post(me!, `/cati/attempts/${a.body.attempt.id}/outcome`, { outcome: 'refusal' }))
        .status,
    ).toBe(409);
    await expect(
      sql`UPDATE call_attempts SET note = 'x' WHERE id = ${a.body.attempt.id}`.execute(t.owner),
    ).rejects.toThrow(/cannot change/);

    // Callbacks: outside the respondent's hours is refused, inside is booked.
    await sql`UPDATE cases SET next_contact_at = NULL WHERE id = ${caseId}`.execute(t.owner);
    await sql`UPDATE cases SET sample = ${JSON.stringify({ city: 'Lima', timezone: 'UTC' })} WHERE id = ${caseId}`.execute(
      t.owner,
    );
    const b = await post(me!, `/projects/${project}/cati/next`);
    await hours({ from: '09:00', to: '21:00' });
    const tomorrow = new Date(Date.now() + 86_400_000);
    const at = (h: number) =>
      new Date(
        Date.UTC(tomorrow.getUTCFullYear(), tomorrow.getUTCMonth(), tomorrow.getUTCDate(), h),
      ).toISOString();
    const late = await post(me!, `/cati/attempts/${b.body.attempt.id}/outcome`, {
      outcome: 'callback',
      callbackAt: at(23),
    });
    expect(late.status).toBe(400);
    expect(late.body.code).toBe('OUTSIDE_CALLING_HOURS');
    const ok = await post(me!, `/cati/attempts/${b.body.attempt.id}/outcome`, {
      outcome: 'appointment',
      callbackAt: at(10),
      callbackFor: 'me',
    });
    expect(ok.body).toMatchObject({ disposition: 'CALLBACK', final: false });
    const cbs = await get(me!, `/projects/${project}/cati/callbacks`);
    expect(cbs.body).toEqual([
      expect.objectContaining({ caseId, mine: true, timezone: 'UTC', at: at(10) }),
    ]);

    // The last allowed attempt without contact ends the case.
    await sql`UPDATE cases SET next_contact_at = NULL, disposition = NULL, attempts = 2 WHERE id = ${caseId}`.execute(
      t.owner,
    );
    await hours(ALL_DAY);
    const c = await post(me!, `/projects/${project}/cati/next`);
    const last = await post(me!, `/cati/attempts/${c.body.attempt.id}/outcome`, {
      outcome: 'no_answer',
    });
    expect(last.body).toMatchObject({ disposition: 'NON_CONTACT', final: true });
    const [fin] = await rows(sql`SELECT status, disposition FROM cases WHERE id = ${caseId}`);
    expect(fin).toMatchObject({ status: 'finalised', disposition: 'NON_CONTACT' });
    const calls = await get(me!, `/projects/${project}/cases/${caseId}/calls`);
    expect(calls.body.map((x: { outcome: string }) => x.outcome)).toEqual([
      'no_answer',
      'appointment',
      'busy',
    ]);
  });

  it('keeps a case past its attempts until they cover the call windows asked for', async () => {
    const callWindows: CallWindow[] = [
      { id: 'wk', days: 'weekdays', from: '00:00', to: '00:00' },
      { id: 'we', days: 'weekend', from: '00:00', to: '00:00' },
    ];
    const {
      project,
      users,
      sessions,
      newCase: mk,
    } = await setup({
      maxAttempts: 1,
      minCallWindows: 2,
      callWindows,
    });
    const [me] = sessions;
    const caseId = await mk(users[0]!.id);
    const a = await post(me!, `/projects/${project}/cati/next`);
    expect(a.body.case.id).toBe(caseId);
    const first = await post(me!, `/cati/attempts/${a.body.attempt.id}/outcome`, {
      outcome: 'no_answer',
    });
    // Its one attempt is made, in one window of the two.
    expect(first.body).toMatchObject({ final: false });
    await sql`UPDATE cases SET next_contact_at = NULL WHERE id = ${caseId}`.execute(t.owner);
    const again = await post(me!, `/projects/${project}/cati/next`);
    expect(again.status).toBe(204);
    expect(again.headers['x-queue-reason']).toBe('window_tried');
    // Another case, past its attempt with a call on the other kind of day: now is a window
    // it has not tried, so it is called once more, and that call closes it.
    const weekday = callWindowOf(new Date(), 'America/Lima', callWindows) === 'wk';
    const other = weekday ? '2026-10-17T16:00:00Z' : '2026-10-14T16:00:00Z';
    const second = await mk(users[0]!.id);
    await sql`INSERT INTO call_attempts (id, tenant_id, project_id, case_id, interviewer_id,
        started_at, ended_at, outcome, disposition)
      VALUES (${randomUUID()}, ${tenant.id}, ${project}, ${second}, ${users[0]!.id},
        CAST(${other} AS datetimeoffset(3)), CAST(${other} AS datetimeoffset(3)), 'no_answer', 'NO_ANSWER')`.execute(
      t.owner,
    );
    await sql`UPDATE cases SET attempts = 1, disposition = 'NO_ANSWER' WHERE id = ${second}`.execute(
      t.owner,
    );
    const b = await post(me!, `/projects/${project}/cati/next`);
    expect(b.body.case?.id, JSON.stringify(b.body)).toBe(second);
    const last = await post(me!, `/cati/attempts/${b.body.attempt.id}/outcome`, {
      outcome: 'no_answer',
    });
    expect(last.body).toMatchObject({ final: true });
    const [fin] = await rows(sql`SELECT status, attempts FROM cases WHERE id = ${second}`);
    expect(fin).toMatchObject({ status: 'finalised', attempts: 2 });
  });

  it('lists callbacks with who booked them, and calls one now within the queue rules', async () => {
    const { project, users, sessions, newCase: mk } = await setup();
    const [u] = users;
    const [me, other] = sessions;
    const first = await mk(u!.id, { priority: 5, timezone: 'UTC' });
    await mk(u!.id);
    const a = await post(me!, `/projects/${project}/cati/next`);
    expect(a.body.case.id).toBe(first);
    const inAnHour = new Date(Date.now() + 3_600_000).toISOString();
    expect(
      (
        await post(me!, `/cati/attempts/${a.body.attempt.id}/outcome`, {
          outcome: 'callback',
          callbackAt: inAnHour,
          callbackFor: 'me',
          note: 'Llamar después del almuerzo',
        })
      ).status,
    ).toBe(200);

    const list = await get(me!, `/projects/${project}/cati/callbacks`);
    expect(list.status).toBe(200);
    expect(list.body).toEqual([
      expect.objectContaining({
        caseId: first,
        mine: true,
        forUserName: u!.email,
        kind: 'callback',
        bookedBy: u!.email,
        note: 'Llamar después del almuerzo',
        due: false,
        attempts: 1,
        callableNow: true,
        reason: null,
      }),
    ]);
    expect(list.body[0]).not.toHaveProperty('phones');

    // Someone else cannot call a case that is not theirs.
    const theirs = await post(other!, `/projects/${project}/cati/next`, { caseId: first });
    expect(theirs.status).toBe(409);
    expect(theirs.body).toMatchObject({ code: 'CANNOT_CALL', reason: 'not_yours' });

    // Call now: that case is served, ahead of the queue, and locked to the caller.
    const now = await post(me!, `/projects/${project}/cati/next`, { caseId: first });
    expect(now.status, JSON.stringify(now.body)).toBe(200);
    expect(now.body.case.id).toBe(first);
    void randomUUID;
  });

  it('makes a callback the next case to call, and takes it off again', async () => {
    const { project, users, sessions, newCase: mk } = await setup();
    const [u] = users;
    const [me, other] = sessions;
    const first = await mk(u!.id, { priority: 5 });
    const second = await mk(u!.id, { priority: 1 });
    const a = await post(me!, `/projects/${project}/cati/next`);
    expect(a.body.case.id).toBe(first);
    const tomorrow = new Date(Date.now() + 24 * 3_600_000).toISOString();
    await post(me!, `/cati/attempts/${a.body.attempt.id}/outcome`, {
      outcome: 'callback',
      callbackAt: tomorrow,
      callbackFor: 'me',
    }).expect(200);

    // Not due: the queue serves the other case. Pinned: the callback comes first.
    expect((await get(me!, `/projects/${project}/cati/callbacks`)).body[0].pinned).toBe(false);
    const pin = await post(me!, `/projects/${project}/cati/callbacks/${first}/pin`);
    expect(pin.status, JSON.stringify(pin.body)).toBe(200);
    expect(pin.body).toEqual({ pinned: true });
    expect((await get(me!, `/projects/${project}/cati/callbacks`)).body[0].pinned).toBe(true);
    const peek = await get(me!, `/projects/${project}/cati/peek`);
    expect(peek.body.next).toMatchObject({ kind: 'pinned', attempts: 1 });
    expect(Date.parse(peek.body.next.at)).toBe(Date.parse(tomorrow));
    // Another caller cannot pin a case that is not theirs.
    const theirs = await post(other!, `/projects/${project}/cati/callbacks/${first}/pin`);
    expect(theirs.status).toBe(409);

    const b = await post(me!, `/projects/${project}/cati/next`);
    expect(b.body.case.id).toBe(first);
    // Calling it clears the pin.
    await post(me!, `/cati/attempts/${b.body.attempt.id}/release`).expect(200);
    expect((await get(me!, `/projects/${project}/cati/callbacks`)).body[0].pinned).toBe(false);

    await post(me!, `/projects/${project}/cati/callbacks/${first}/pin`).expect(200);
    const off = await me!.agent
      .delete(`/api/v1/projects/${project}/cati/callbacks/${first}/pin`)
      .set('x-csrf-token', me!.csrf);
    expect(off.status).toBe(200);
    const c = await post(me!, `/projects/${project}/cati/next`);
    expect(c.body.case.id).toBe(second);
  });

  it('asks for the reason an interview stopped early, from the project’s list', async () => {
    const { project, qid, users, sessions, newCase: mk } = await setup();
    const [u] = users;
    const [me] = sessions;
    await mk(u!.id);
    const answered = async () => {
      const a = await post(me!, `/projects/${project}/cati/next`);
      const att = a.body.attempt.id as string;
      if (a.body.attempt.outcome !== 'answered') {
        const body = {
          outcome: 'answered',
          interview: { id: randomUUID(), deviceId: 'device-phone-0001', questionnaireId: qid },
        };
        const first = await post(me!, `/cati/attempts/${att}/outcome`, body).expect(200);
        // Sent again (the first answer lost): the same interview, not CALL_ANSWERED.
        const retry = await post(me!, `/cati/attempts/${att}/outcome`, body);
        expect(retry.status, JSON.stringify(retry.body)).toBe(200);
        expect(retry.body.interview.interview.id).toBe(first.body.interview.interview.id);
      }
      return att;
    };
    const att = await answered();
    const again = await post(me!, `/projects/${project}/cati/next`);
    // The served payload carries the project's list (the generic one by default).
    expect(again.body.earlyExit.reasons.map((r: { code: string }) => r.code)).toContain('no_time');
    expect(again.body.earlyExit.required).toBe(false);

    // Optional by default; unknown codes are refused.
    const bad = await post(me!, `/cati/attempts/${att}/outcome`, {
      outcome: 'refusal',
      exitReason: 'made_up',
    });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('EXIT_REASON_UNKNOWN');

    // Made required, it is asked for.
    await sql`UPDATE projects SET settings = JSON_MODIFY(settings, '$.earlyExit', JSON_QUERY(${JSON.stringify({ required: true })})) WHERE id = ${project}`.execute(
      t.owner,
    );
    const missing = await post(me!, `/cati/attempts/${att}/outcome`, { outcome: 'refusal' });
    expect(missing.status).toBe(400);
    expect(missing.body.code).toBe('EXIT_REASON_REQUIRED');

    const ok = await post(me!, `/cati/attempts/${att}/outcome`, {
      outcome: 'refusal',
      exitReason: 'no_time',
      note: 'Dijo que tenía que salir',
    });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.disposition).toBe('BREAK_OFF');
    const [iv] = await rows(
      sql`SELECT status, exit_reason, exit_note FROM interviews WHERE id = (SELECT interview_id FROM call_attempts WHERE id = ${att})`,
    );
    expect(iv).toMatchObject({
      status: 'broken_off',
      exit_reason: 'no_time',
      exit_note: 'Dijo que tenía que salir',
    });
  });

  it('closes cases with the AAPOR final disposition: interrupted interviews classified, attempts run out', async () => {
    // Four questions: three answered is 75 %, partial (an interview that stopped is never
    // complete); one is 25 %, a break-off.
    const num = (id: string) => ({
      kind: 'question',
      id,
      name: id,
      type: 'numeric',
      text: { es: id },
    });
    const four = {
      ...definition,
      id: 'FOUR',
      sections: [{ id: 'S', title: { es: 'S' }, items: ['Q1', 'Q2', 'Q3', 'Q4'].map(num) }],
    };
    const { project, qid, users, sessions, newCase: mk } = await setup({}, four);
    const [u] = users;
    const [me] = sessions;
    const answer = async (answers: Record<string, number>) => {
      const a = await post(me!, `/projects/${project}/cati/next`);
      const att = a.body.attempt.id as string;
      await post(me!, `/cati/attempts/${att}/outcome`, {
        outcome: 'answered',
        interview: { id: randomUUID(), deviceId: 'device-phone-0001', questionnaireId: qid },
      }).expect(200);
      await sql`UPDATE interviews SET state = ${JSON.stringify({ answers })}
        WHERE id = (SELECT interview_id FROM call_attempts WHERE id = ${att})`.execute(t.owner);
      return { att, caseId: a.body.case.id as string };
    };
    // A call now, whatever retry the last one booked.
    const call = async (outcome: string) => {
      await sql`UPDATE cases SET next_contact_at = NULL WHERE project_id = ${project}`.execute(
        t.owner,
      );
      const a = await post(me!, `/projects/${project}/cati/next`);
      expect(a.body.attempt, JSON.stringify(a.body)).toBeDefined();
      return post(me!, `/cati/attempts/${a.body.attempt.id}/outcome`, { outcome });
    };
    const state = async (caseId: string) => {
      const [c] = await rows(
        sql`SELECT c.status, c.disposition, c.closure,
              (SELECT TOP 1 CONCAT(i.status, '/', i.disposition) FROM interviews i WHERE i.case_id = c.id) AS interview
            FROM cases c WHERE c.id = ${caseId}`,
      );
      return c;
    };

    // Hung up three questions in, refusing: a partial interview, for the call and the case.
    await mk(u!.id);
    const partial = await answer({ Q1: 1, Q2: 2, Q3: 3 });
    const refused = await post(me!, `/cati/attempts/${partial.att}/outcome`, {
      outcome: 'refusal',
    });
    expect(refused.body).toMatchObject({ disposition: 'PARTIAL', final: true });
    expect(await state(partial.caseId)).toMatchObject({
      status: 'finalised',
      disposition: 'PARTIAL',
      closure: null,
      interview: 'broken_off/PARTIAL',
    });
    const [call1] = await rows(
      sql`SELECT disposition FROM call_attempts WHERE id = ${partial.att}`,
    );
    expect(call1!.disposition).toBe('PARTIAL');

    // One question in, asked to call back, then nobody answers until the attempts run out: the
    // interview left open is a break-off, and it beats the no-answers.
    await mk(u!.id);
    const brief = await answer({ Q1: 1 });
    await post(me!, `/cati/attempts/${brief.att}/outcome`, {
      outcome: 'callback',
      callbackAt: new Date(Date.now() + 60_000).toISOString(),
    }).expect(200);
    expect((await call('no_answer')).body).toMatchObject({ final: false });
    const last = await call('busy');
    expect(last.body).toMatchObject({ disposition: 'BREAK_OFF', final: true });
    expect(await state(brief.caseId)).toMatchObject({
      status: 'finalised',
      disposition: 'BREAK_OFF',
      closure: 'attempts_exhausted',
      interview: 'broken_off/BREAK_OFF',
    });

    // Nobody ever answers: unknown eligibility (3.13), not an eligible non-contact (2.20).
    const silent = await mk(u!.id);
    for (const o of ['no_answer', 'busy'])
      expect((await call(o)).body).toMatchObject({ final: false });
    expect((await call('no_answer')).body).toMatchObject({ disposition: 'NO_ANSWER', final: true });
    expect(await state(silent)).toMatchObject({
      status: 'finalised',
      disposition: 'NO_ANSWER',
      closure: 'attempts_exhausted',
    });
  });

  it('records no outcome for someone taken off the project, but lets them give the case back', async () => {
    const { project, users, sessions, newCase: mk } = await setup();
    const [u] = users;
    const [me] = sessions;
    const id = await mk(u!.id);
    const a = await post(me!, `/projects/${project}/cati/next`);
    expect(a.body.case.id).toBe(id);
    // Still an interviewer elsewhere (so the guard lets the request in), not in this project.
    const elsewhere = await createProject(t.owner, tenant.id);
    await sql`UPDATE memberships SET project_id = ${elsewhere}
      WHERE user_id = ${u!.id} AND project_id = ${project}`.execute(t.owner);
    const out = await post(me!, `/cati/attempts/${a.body.attempt.id}/outcome`, {
      outcome: 'no_answer',
    });
    expect(out.status).toBe(404);
    const [call] = await rows(
      sql`SELECT outcome FROM call_attempts WHERE id = ${a.body.attempt.id}`,
    );
    expect(call!.outcome).toBeNull();
    // Giving it back is still possible, so the case is not left locked to them.
    expect((await post(me!, `/cati/attempts/${a.body.attempt.id}/release`)).status).toBe(200);
    const [free] = await rows(sql`SELECT call_lock_user_id FROM cases WHERE id = ${id}`);
    expect(free!.call_lock_user_id).toBeNull();
  });
  it('out of calling hours, says when calling can start (respondent time)', async () => {
    const { project, users, sessions, newCase: mk, hours } = await setup();
    const [u] = users;
    const [me] = sessions;
    await mk(u!.id);
    // A one-hour window two hours from now in Lima: closed now.
    const h = Math.floor(localMinutes(new Date(), 'America/Lima') / 60);
    const pad = (n: number) => `${String(n % 24).padStart(2, '0')}:00`;
    const window = { from: pad(h + 2), to: pad(h + 3) };
    await hours(window);
    const expected = hoursOpenAt(new Date(), 'America/Lima', window).getTime();
    const none = await post(me!, `/projects/${project}/cati/next`);
    expect(none.status).toBe(204);
    expect(none.headers['x-queue-reason']).toBe('outside_hours');
    expect(none.headers['x-calling-hours']).toBe(`${window.from}-${window.to}`);
    expect(Date.parse(none.headers['x-calling-opens'] as string)).toBe(expected);
    const peek = await get(me!, `/projects/${project}/cati/peek`);
    expect(peek.body).toMatchObject({ next: null, reason: 'outside_hours', hours: window });
    expect(Date.parse(peek.body.opensAt)).toBe(expected);
  });

  it('lets a supervisor move a callback and give it to someone else, and says it on the case', async () => {
    const { project, users, sessions, newCase: mk } = await setup();
    const [u, v] = users;
    const [me, other] = sessions;
    const sup = await createUser(t.owner, tenant.id, [{ role: 'supervisor', projectId: project }]);
    const boss = await login(t, sup, tenant.slug);
    const id = await mk(u!.id, { timezone: 'UTC' });
    const plain = await mk(u!.id);
    const a = await post(me!, `/projects/${project}/cati/next`);
    expect(a.body.case.id).toBe(id);
    const tomorrow = new Date(Date.now() + 86_400_000);
    await post(me!, `/cati/attempts/${a.body.attempt.id}/outcome`, {
      outcome: 'appointment',
      callbackAt: tomorrow.toISOString(),
      callbackFor: 'me',
    }).expect(200);

    // The list and the case say when and for whom.
    const list = await get(boss, `/projects/${project}/cases`);
    const row = list.body.rows.find((r: { id: string }) => r.id === id);
    expect(row).toMatchObject({
      callbackUserId: u!.id,
      callbackName: u!.email,
      attempts: 1,
      timezone: 'UTC',
    });
    expect(Date.parse(row.nextContactAt)).toBe(Date.parse(tomorrow.toISOString()));
    const before = await get(boss, `/projects/${project}/cases/${id}`);
    expect(before.body).toMatchObject({
      callbackName: u!.email,
      timezone: 'UTC',
      canMoveCallback: true,
      disposition: 'CALLBACK',
    });

    // Interviewers cannot move it; a time past or outside hours is refused.
    expect(
      (await patch(me!, `/projects/${project}/cati/callbacks/${id}`, { userId: null })).status,
    ).toBe(403);
    const past = await patch(boss, `/projects/${project}/cati/callbacks/${id}`, {
      at: new Date(Date.now() - 3_600_000).toISOString(),
    });
    expect(past.body.code).toBe('CALLBACK_PAST');
    const none = await patch(boss, `/projects/${project}/cati/callbacks/${plain}`, {
      userId: null,
    });
    expect(none.status).toBe(409);
    expect(none.body.code).toBe('NO_CALLBACK');

    // Moved to the day after, and to the other interviewer: the case goes to them with it.
    const later = new Date(Date.now() + 2 * 86_400_000).toISOString();
    const moved = await patch(boss, `/projects/${project}/cati/callbacks/${id}`, {
      at: later,
      userId: v!.id,
    });
    expect(moved.status, JSON.stringify(moved.body)).toBe(200);
    expect(moved.body).toMatchObject({ userId: v!.id, assignedTo: v!.id });
    expect(Date.parse(moved.body.at)).toBe(Date.parse(later));
    const cbs = await get(other!, `/projects/${project}/cati/callbacks`);
    expect(cbs.body).toEqual([expect.objectContaining({ caseId: id, mine: true })]);
    expect((await get(me!, `/projects/${project}/cati/callbacks`)).body).toEqual([]);
    const after = await get(boss, `/projects/${project}/cases/${id}`);
    expect(after.body.history.map((e: { type: string }) => e.type)).toContain('callback_moved');
    // Not giving it to someone outside the project.
    const elsewhere = await createProject(t.owner, tenant.id);
    const stranger = await createUser(t.owner, tenant.id, [
      { role: 'interviewer', projectId: elsewhere },
    ]);
    const bad = await patch(boss, `/projects/${project}/cati/callbacks/${id}`, {
      userId: stranger.id,
    });
    expect(bad.status).toBe(400);
  });
});
