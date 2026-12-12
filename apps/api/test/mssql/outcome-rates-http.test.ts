import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { get, newCase, setSettings } from './fixtures.js';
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

/**
 * AAPOR outcomes on SQL Server: interviewer rates that credit a case to whoever finalised it
 * (contact and cooperation per attempt), and the project's rates and disposition table.
 */
describe.skipIf(!configured)('SQL Server: AAPOR outcome rates', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  let project: string;
  let ana: TestUser;
  let ben: TestUser;
  let sup: Session;
  let anaS: Session;

  beforeAll(async () => {
    t = await bootstrap();
    tenant = await createTenant(t.owner);
    project = await createProject(t.owner, tenant.id);
    ana = await createUser(t.owner, tenant.id, [{ role: 'interviewer', projectId: project }]);
    ben = await createUser(t.owner, tenant.id, [{ role: 'interviewer', projectId: project }]);
    sup = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'supervisor', projectId: project }]),
      tenant.slug,
    );
    anaS = await login(t, ana, tenant.slug);

    let minute = 0;
    const call = async (caseId: string, who: TestUser, outcome: string, disposition: string) => {
      minute++;
      await sql`INSERT INTO call_attempts (id, tenant_id, project_id, case_id, interviewer_id,
                  started_at, ended_at, outcome, disposition)
        VALUES (${randomUUID()}, ${tenant.id}, ${project}, ${caseId}, ${who.id},
                DATEADD(minute, ${minute - 100}, SYSDATETIMEOFFSET()),
                DATEADD(minute, ${minute - 100}, SYSDATETIMEOFFSET()), ${outcome}, ${disposition})`.execute(
        t.owner,
      );
    };
    const mk = (externalId: string, status: string, disposition: string | null, closure?: string) =>
      newCase(t.owner, tenant.id, project, { holder: ana.id, externalId }).then(async (id) => {
        await sql`UPDATE cases SET status = ${status}, disposition = ${disposition},
                    closure = ${closure ?? null} WHERE id = ${id}`.execute(t.owner);
        return id;
      });
    // Ana's callback, then Ben completed it: Ben's complete.
    const c1 = await mk('C1', 'finalised', 'COMPLETE');
    await call(c1, ana, 'callback', 'CALLBACK');
    await call(c1, ben, 'answered', 'COMPLETE');
    // Ana: no answer, then a refusal.
    const c2 = await mk('C2', 'finalised', 'REFUSAL');
    await call(c2, ana, 'no_answer', 'NO_ANSWER');
    await call(c2, ana, 'refusal', 'REFUSAL');
    // Ben called once, then the deadline closed it: nobody's.
    const c3 = await mk('C3', 'finalised', 'NO_ANSWER', 'expired');
    await call(c3, ben, 'no_answer', 'NO_ANSWER');
    // Still open after Ana found it busy, and one never tried; and a withdrawn one (out).
    const c4 = await mk('C4', 'assigned', 'BUSY');
    await call(c4, ana, 'busy', 'BUSY');
    await mk('C5', 'assigned', null);
    await mk('C6', 'withdrawn', null);
    // A wrong number: not eligible.
    const c7 = await mk('C7', 'finalised', 'WRONG_NUMBER');
    await call(c7, ben, 'wrong_number', 'WRONG_NUMBER');
  });
  afterAll(async () => {
    await t?.close();
  });

  it('credits a case to whoever finalised it, and contact and cooperation to each attempt', async () => {
    const res = await get(sup, `/projects/${project}/metrics/interviewers`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const of = (u: TestUser) =>
      res.body.interviewers.find((r: { interviewerId: string }) => r.interviewerId === u.id).values;
    // Ana finalised the refusal only (the complete was Ben's): RR1 0, REF1 1. Of her four calls
    // (a callback, a no-answer, a refusal, a busy) one reached an eligible person, who refused.
    expect(of(ana)).toMatchObject({ rr1: 0, ref1: 1, con1: 0.25, coop1: 0 });
    // Ben finalised the complete and the wrong number (left out of every rate); the expired case
    // is nobody's. One of his two eligible calls reached someone, who cooperated.
    expect(of(ben)).toMatchObject({ rr1: 1, ref1: 0, con1: 0.5, coop1: 1 });
  });

  it('reports the project’s AAPOR rates with its e, and the final disposition of every case', async () => {
    const res = await get(sup, `/projects/${project}/metrics/outcomes`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    // C1 I, C2 R, C3 U, C4 U (busy, open), C5 U (not started, open), C7 NE; C6 withdrawn.
    expect(res.body).toMatchObject({
      cases: 6,
      open: 2,
      counts: { I: 1, P: 0, R: 1, NC: 0, O: 0, U: 3, NE: 1 },
      thresholds: { completeShare: 0.8, partialShare: 0.5 },
      eligibility: { method: 'resolved_proportion' },
    });
    // e: 2 eligible of 3 resolved.
    expect(res.body.eligibility.e).toBeCloseTo(2 / 3);
    expect(res.body.rates.rr1).toBeCloseTo(1 / 5);
    expect(res.body.rates.rr3).toBeCloseTo(1 / (2 + 3 * (2 / 3)));
    expect(res.body.rates.rr5).toBeCloseTo(1 / 2);
    expect(res.body.rates.coop1).toBeCloseTo(1 / 2);
    expect(res.body.rates.con3).toBe(1);
    expect(res.body.dispositions).toEqual(
      expect.arrayContaining([
        {
          disposition: 'BUSY',
          aapor: '3.12',
          group: 'unknown_eligibility',
          final: 0,
          provisional: 1,
        },
        {
          disposition: 'NOT_STARTED',
          aapor: '3.10',
          group: 'unknown_eligibility',
          final: 0,
          provisional: 1,
        },
        { disposition: 'COMPLETE', aapor: '1.1', group: 'interview', final: 1, provisional: 0 },
      ]),
    );

    // A declared e is used as it is.
    await setSettings(t.owner, project, { outcomes: { eligibilityRate: 0.5 } });
    const declared = await get(sup, `/projects/${project}/metrics/outcomes`);
    expect(declared.body.eligibility).toEqual({ e: 0.5, method: 'declared' });
    expect(declared.body.rates.rr3).toBeCloseTo(1 / (2 + 1.5));

    const csv = await get(sup, `/projects/${project}/metrics/dispositions.csv`);
    expect(csv.status).toBe(200);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    const lines = (csv.text as string).trim().split('\n');
    expect(lines[0]).toBe(
      'case_id,external_id,questionnaire_id,status,final,disposition,aapor,aapor_group,closure,attempts,wave,updated_at',
    );
    expect(lines).toHaveLength(7);
    const c3 = lines.find((l) => l.includes('"C3"'))!.split(',');
    expect(c3.slice(3, 9)).toEqual([
      '"finalised"',
      '1',
      '"NO_ANSWER"',
      '"3.13"',
      '"unknown_eligibility"',
      '"expired"',
    ]);

    // Interviewers do not see the project's rates.
    expect((await get(anaS, `/projects/${project}/metrics/outcomes`)).status).toBe(403);
  });
});
