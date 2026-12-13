import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createQuestionnaire, get, newCase, ownerQuery, post, setSettings } from './fixtures.js';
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
  id: 'VISITS',
  title: { es: 'Visitas' },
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

interface VisitsReply {
  results: Record<string, { disposition: string | null; final: boolean }>;
  errors: Record<string, string>;
}

/**
 * Face-to-face visits without an interview (1.3): made on the device that holds the case, sent
 * when it syncs, recorded as attempts with the project's contact rules, in the case's history and
 * final disposition and in the outcome rates.
 */
describe.skipIf(!configured)('SQL Server: visits without an interview', () => {
  let t: MssqlTestApp;
  let q: ReturnType<typeof ownerQuery>;
  let tenant: { id: string; slug: string };
  let project: string;
  let meUser: TestUser;
  let me: Session;
  let sup: Session;
  const device = 'device-visits-0001';
  const other = 'device-visits-0002';

  beforeAll(async () => {
    t = await bootstrap();
    q = ownerQuery(t.owner);
    tenant = await createTenant(t.owner);
    project = await createProject(t.owner, tenant.id);
    await setSettings(t.owner, project, { capi: { maxVisits: 2 } });
    await createQuestionnaire(t.owner, tenant.id, project, { definition, publish: true });
    meUser = await createUser(t.owner, tenant.id, [{ role: 'interviewer', projectId: project }]);
    me = await login(t, meUser, tenant.slug);
    sup = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'supervisor', projectId: project }]),
      tenant.slug,
    );
  });
  afterAll(() => t.close());

  /** A case of mine, downloaded to `device`. */
  async function onDevice(externalId: string) {
    const id = await newCase(t.owner, tenant.id, project, { holder: meUser.id, externalId });
    const co = await post(me, `/projects/${project}/capi/checkout`, {
      deviceId: device,
      caseIds: [id],
    });
    expect(co.body.cases.map((c: { caseId: string }) => c.caseId)).toEqual([id]);
    return id;
  }
  const send = async (visits: object[], deviceId = device) => {
    const res = await post(me, `/projects/${project}/capi/visits`, { deviceId, visits });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as VisitsReply;
  };
  const visit = (caseId: string, outcome: string, minutesAgo: number, more: object = {}) => ({
    id: randomUUID(),
    caseId,
    outcome,
    at: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
    ...more,
  });
  const caseRow = async (id: string) =>
    (
      await q`SELECT status, disposition, closure, attempts, next_contact_at FROM cases WHERE id = ${id}`
    )[0]!;

  it('records a visit made offline once, keeps the case open and shows it to the device and the supervisor', async () => {
    const id = await onDevice('V1');
    const v = visit(id, 'nobody_home', 90, { note: 'Portón cerrado' });
    expect(await send([v])).toEqual({
      results: { [v.id]: { disposition: 'NOBODY_HOME', final: false } },
      errors: {},
    });
    // Sent again (the reply was lost): recorded once.
    expect((await send([v])).results[v.id]).toEqual({ disposition: 'NOBODY_HOME', final: false });
    const rows = await q`SELECT mode, outcome, disposition, note, started_at, ended_at
      FROM call_attempts WHERE case_id = ${id}`;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      mode: 'CAPI',
      outcome: 'nobody_home',
      disposition: 'NOBODY_HOME',
      note: 'Portón cerrado',
    });
    // When the visit was made, not when it reached the server.
    expect(new Date(rows[0]!.started_at as string).toISOString()).toBe(v.at);
    expect(await caseRow(id)).toMatchObject({
      status: 'assigned',
      disposition: 'NOBODY_HOME',
      attempts: 1,
      closure: null,
    });
    // The supervisor sees it in the case's details and history.
    const detail = await get(sup, `/projects/${project}/cases/${id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.maxVisits).toBe(2);
    expect(detail.body.visits).toMatchObject([
      { id: v.id, outcome: 'nobody_home', disposition: 'NOBODY_HOME', note: 'Portón cerrado' },
    ]);
    expect(detail.body.history[0]).toMatchObject({
      type: 'visit',
      details: { outcome: 'nobody_home', visitedAt: v.at },
    });
    // A device that downloads it again gets its visits with it.
    await post(me, `/projects/${project}/capi/checkin`, { deviceId: device, caseIds: [id] });
    const again = await post(me, `/projects/${project}/capi/checkout`, {
      deviceId: device,
      caseIds: [id],
    });
    expect(again.body.cases[0].visits).toEqual([
      {
        id: v.id,
        at: v.at,
        outcome: 'nobody_home',
        appointmentAt: null,
        note: 'Portón cerrado',
      },
    ]);
  });

  it('closes the case on the last visit allowed, with the final disposition of its history', async () => {
    const id = await onDevice('V2');
    const first = visit(id, 'respondent_away', 120);
    const second = visit(id, 'nobody_home', 30);
    // Sent together, in any order: the oldest counts first.
    const r = await send([second, first]);
    expect(r.results[first.id]).toEqual({ disposition: 'RESPONDENT_UNAVAILABLE', final: false });
    expect(r.results[second.id]).toEqual({ disposition: 'NON_CONTACT', final: true });
    expect(await caseRow(id)).toMatchObject({
      status: 'finalised',
      disposition: 'NON_CONTACT',
      closure: 'attempts_exhausted',
      attempts: 2,
    });
    // Whoever runs the project may give it a new round, as a case whose calls ran out; the
    // visits of the round before stay in its history and do not count in the new one.
    const pm = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'project_manager', projectId: project }]),
      tenant.slug,
    );
    const detail = await get(pm, `/projects/${project}/cases/${id}`);
    expect(detail.body).toMatchObject({ maxVisits: 2, canReopenAttempts: true });
    const re = await post(pm, `/projects/${project}/cases/${id}/reopen-attempts`);
    expect(re.status, JSON.stringify(re.body)).toBe(200);
    const third = visit(id, 'nobody_home', 1);
    expect((await send([third])).results[third.id]).toEqual({
      disposition: 'NOBODY_HOME',
      final: false,
    });
    expect(await caseRow(id)).toMatchObject({ status: 'assigned', attempts: 1 });
  });

  it('closes the case at once on a refusal; an appointment books the next visit', async () => {
    const refused = await onDevice('V3');
    const r = visit(refused, 'refusal', 10);
    expect((await send([r])).results[r.id]).toEqual({ disposition: 'REFUSAL', final: true });
    expect(await caseRow(refused)).toMatchObject({
      status: 'finalised',
      disposition: 'REFUSAL',
      closure: null,
    });

    const booked = await onDevice('V4');
    const when = new Date(Date.now() + 86_400_000).toISOString();
    const a = visit(booked, 'appointment', 5, { appointmentAt: when });
    expect((await send([a])).results[a.id]).toEqual({
      disposition: 'RESPONDENT_UNAVAILABLE',
      final: false,
    });
    const row = await caseRow(booked);
    expect(new Date(row.next_contact_at as string).toISOString()).toBe(when);
    // An appointment without its time is refused as a whole.
    const bad = await post(me, `/projects/${project}/capi/visits`, {
      deviceId: device,
      visits: [visit(booked, 'appointment', 1)],
    });
    expect(bad.status).toBe(400);
  });

  it('takes visits only from the device holding the case', async () => {
    const id = await onDevice('V5');
    const v = visit(id, 'nobody_home', 5);
    expect(await send([v], other)).toEqual({ results: {}, errors: { [v.id]: 'NOT_THIS_DEVICE' } });
    const stranger = visit(randomUUID(), 'nobody_home', 5);
    expect((await send([stranger])).errors[stranger.id]).toBe('NOT_FOUND');
    expect(await q`SELECT id FROM call_attempts WHERE case_id = ${id}`).toEqual([]);
  });

  it('counts the visits in the outcome rates and in the interviewer’s contact attempts', async () => {
    const outcomes = await get(sup, `/projects/${project}/metrics/outcomes`);
    expect(outcomes.status, JSON.stringify(outcomes.body)).toBe(200);
    // V3 refused; the others are still open.
    expect(outcomes.body.dispositions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ disposition: 'REFUSAL', final: 1 }),
        // V2 (reopened) and V1 found nobody at home, V4 has an appointment: open, they would
        // close as non-contacts now; V5 was never visited.
        expect.objectContaining({ disposition: 'NON_CONTACT', final: 0, provisional: 3 }),
        expect.objectContaining({ disposition: 'NOT_STARTED', provisional: 1 }),
      ]),
    );
    expect(outcomes.body.counts).toMatchObject({ I: 0, R: 1 });
    // Face to face: the refusal she closed (V2 was reopened), and of her six visits one reached
    // an eligible person, who refused (CON1 ⅙).
    const res = await get(sup, `/projects/${project}/metrics/interviewers?mode=CAPI`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const mine = res.body.interviewers.find(
      (r: { interviewerId: string }) => r.interviewerId === meUser.id,
    );
    expect(mine.values).toMatchObject({ rr1: 0, ref1: 1, coop1: 0 });
    expect(mine.values.con1).toBeCloseTo(1 / 6);
  });
});
