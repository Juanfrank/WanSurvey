import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encryptField } from '../../src/common/crypto.js';
import { contactSeal, SEALED } from '../../src/common/keys.js';
import { createQuestionnaire, newCase, newContact } from './fixtures.js';
import {
  bootstrap,
  configured,
  createProject,
  createTenant,
  createUser,
  login,
  type MssqlTestApp,
  type Session,
} from './harness.js';

/**
 * A data subject's access request across the organisation (H3, report item 35): every case in
 * any project, the no-contact list, the person register and the e-mail suppressions for one phone
 * or e-mail, found by the keyed hashes (and the plain value of rows not sealed yet), audited, and
 * never with another organisation's rows.
 */
describe.skipIf(!configured)('SQL Server: organisation-wide access request', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  let otherTenant: { id: string; slug: string };
  let p1: string;
  let p2: string;
  let admin: Session;
  let scoped: Session;
  const PHONE = '+51987333444';
  const MAIL = 'ana.rojas@example.org';
  const cases: Record<string, string> = {};

  const rows = async (q: ReturnType<typeof sql>) =>
    ((await q.execute(t.owner)) as { rows: Record<string, unknown>[] }).rows;

  async function noContact(tenantId: string, kind: string, value: string, reason: string) {
    await sql`INSERT INTO no_contact (id, tenant_id, kind, value, value_hash, reason, source)
      VALUES (${randomUUID()}, ${tenantId}, ${kind}, ${contactSeal.seal('no_contact.value', tenantId, value)},
        ${contactSeal.hash(value)}, ${reason}, 'manual')`.execute(t.owner);
  }
  async function participation(tenantId: string, value: string, project: string) {
    await sql`INSERT INTO participations (id, tenant_id, kind, value, value_hash, channel, occurred_at, result, project_name, source)
      VALUES (${randomUUID()}, ${tenantId}, 'phone', ${contactSeal.seal('participations.value', tenantId, value)},
        ${contactSeal.hash(value)}, 'CATI', SYSDATETIMEOFFSET(), 'COMPLETE', ${project}, 'history')`.execute(
      t.owner,
    );
  }

  beforeAll(async () => {
    t = await bootstrap();
    tenant = await createTenant(t.owner);
    otherTenant = await createTenant(t.owner);
    p1 = await createProject(t.owner, tenant.id);
    p2 = await createProject(t.owner, tenant.id);
    const p3 = await createProject(t.owner, otherTenant.id);

    // The person's phone, sealed with its hash, in one project; written before sealing (plain,
    // no hash) in another; their e-mail only as an invitation in a third case.
    cases.sealed = await newCase(t.owner, tenant.id, p1, { externalId: 'A-1' });
    await newContact(t.owner, tenant.id, cases.sealed, { value: PHONE });
    cases.plain = await newCase(t.owner, tenant.id, p2, { externalId: 'B-1' });
    await newContact(t.owner, tenant.id, cases.plain, { value: PHONE, plain: true });
    cases.invited = await newCase(t.owner, tenant.id, p2, { externalId: 'B-2' });
    const qid = await createQuestionnaire(t.owner, tenant.id, p2, { publish: true });
    await sql`INSERT INTO invitations (id, tenant_id, project_id, questionnaire_id, case_id, email, email_hash, token_hash, token_enc, language)
      VALUES (${randomUUID()}, ${tenant.id}, ${p2}, ${qid}, ${cases.invited},
        ${contactSeal.seal('invitations.email', tenant.id, MAIL)}, ${contactSeal.hash(MAIL)},
        ${randomUUID()}, ${encryptField('tok', process.env.ENCRYPTION_KEY!, SEALED.invitationToken(tenant.id))}, 'es')`.execute(
      t.owner,
    );
    // Someone else, who must not appear.
    const stranger = await newCase(t.owner, tenant.id, p1, { externalId: 'A-2' });
    await newContact(t.owner, tenant.id, stranger, { value: '+51911000000' });

    await noContact(tenant.id, 'phone', PHONE, 'complaint');
    await noContact(tenant.id, 'phone', '+51911000000', 'other');
    await participation(tenant.id, PHONE, 'Encuesta 2025');
    await sql`INSERT INTO suppressions (id, tenant_id, email, email_hash, reason)
      VALUES (${randomUUID()}, ${tenant.id}, ${contactSeal.seal('suppressions.email', tenant.id, MAIL)},
        ${contactSeal.hash(MAIL)}, 'unsubscribed')`.execute(t.owner);

    // The same phone in another organisation: isolated by its policy.
    const foreign = await newCase(t.owner, otherTenant.id, p3, { externalId: 'X-1' });
    await newContact(t.owner, otherTenant.id, foreign, { value: PHONE });
    await noContact(otherTenant.id, 'phone', PHONE, 'deceased');
    await participation(otherTenant.id, PHONE, 'Ajena');

    admin = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'project_manager', projectId: null }]),
      tenant.slug,
    );
    scoped = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'project_manager', projectId: p1 }]),
      tenant.slug,
    );
  });
  afterAll(async () => {
    await t?.close();
  });

  const ask = (s: Session, body: Record<string, unknown>) =>
    s.agent.post('/api/v1/privacy/subject-request').set('x-csrf-token', s.csrf).send(body);

  it('finds every case, no-contact entry and participation of a phone, in this organisation only', async () => {
    // Typed as a person gives it: spaces, no country code.
    const res = await ask(admin, {
      value: '987 333 444',
      defaultCountryCode: '51',
      note: 'ARCO 2026-41',
    });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.request).toEqual({ kind: 'phone', value: PHONE });
    const found = (res.body.cases as { projectId: string; case: { externalId: string } }[]).map(
      (c) => [c.projectId, c.case.externalId],
    );
    expect(found.sort()).toEqual(
      [
        [p1, 'A-1'],
        [p2, 'B-1'],
      ].sort(),
    );
    // Each case as the one-case request gives it.
    const one = res.body.cases.find(
      (c: { case: { externalId: string } }) => c.case.externalId === 'A-1',
    );
    expect(Object.keys(one).sort()).toEqual(
      [
        'projectId',
        'projectName',
        'caseId',
        'case',
        'contacts',
        'interviews',
        'calls',
        'invitations',
        'history',
        'personalDataViews',
      ].sort(),
    );
    expect(one.caseId.toLowerCase()).toBe(cases.sealed!.toLowerCase());
    expect(one.contacts[0].value).toBe(PHONE);
    expect(res.body.noContact).toHaveLength(1);
    expect(res.body.noContact[0]).toMatchObject({ value: PHONE, reason: 'complaint' });
    expect(res.body.participations).toHaveLength(1);
    expect(res.body.participations[0]).toMatchObject({ projectName: 'Encuesta 2025' });
    expect(res.body.suppressions).toEqual([]);
    // Nothing of the other organisation's.
    expect(JSON.stringify(res.body)).not.toMatch(/X-1|deceased|Ajena/);

    // Audited: one entry for the request, with fingerprints and counts, one per case exported.
    const audit = await rows(
      sql`SELECT action, target_id, details FROM audit_log
          WHERE tenant_id = ${tenant.id} AND action IN ('privacy.subject_request', 'case.subject_exported')`,
    );
    const request = audit.find((a) => a.action === 'privacy.subject_request')!;
    expect(JSON.parse(request.details as string)).toEqual({
      kind: 'phone',
      cases: 2,
      noContact: 1,
      participations: 1,
      suppressions: 0,
      noteSha256: createHash('sha256').update('ARCO 2026-41').digest('hex'),
      noteLength: 12,
    });
    expect(request.details).not.toContain('987');
    expect(
      audit
        .filter((a) => a.action === 'case.subject_exported')
        .map((a) => (a.target_id as string).toLowerCase())
        .sort(),
    ).toEqual([cases.sealed, cases.plain].sort());
  });

  it('finds an e-mail through invitations and suppressions', async () => {
    const res = await ask(admin, { value: ' Ana.Rojas@Example.org ', note: 'ARCO 2026-42' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body.request).toEqual({ kind: 'email', value: MAIL });
    expect(res.body.cases.map((c: { case: { externalId: string } }) => c.case.externalId)).toEqual([
      'B-2',
    ]);
    expect(res.body.cases[0].invitations[0].email).toBe(MAIL);
    expect(res.body.suppressions).toEqual([
      expect.objectContaining({ email: MAIL, reason: 'unsubscribed' }),
    ]);
  });

  it('is only for someone who may see the whole organisation, and needs a reference', async () => {
    expect((await ask(scoped, { value: PHONE, note: 'ARCO 2026-43' })).status).toBe(403);
    expect((await ask(admin, { value: PHONE })).status).toBe(400);
    const bad = await ask(admin, { value: 'nobody', note: 'ARCO 2026-44' });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe('BAD_CONTACT');
  });
});
