import { createCipheriv, randomBytes, randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SAMPLE_PII_CONTEXT } from '../../src/cases/pii.js';
import { CASES_REPO, type CasesRepo } from '../../src/cases/cases-repo.js';
import {
  decryptField,
  encryptField,
  FieldKeys,
  isCurrent,
  isSealed,
} from '../../src/common/crypto.js';
import { contactSeal, SEALED } from '../../src/common/keys.js';
import { Engine } from '../../src/db/engine.js';
import { FieldSealing } from '../../src/privacy/field-sealing.js';
import { PRIVACY_REPO, type PrivacyRepo } from '../../src/privacy/privacy-repo.js';
import { PrivacyService } from '../../src/privacy/privacy.service.js';
import { RegistryStore } from '../../src/registry/registry-store.mssql.js';
import { SAMPLE_REPO, type SampleRepo } from '../../src/sampling/sampling-repo.js';
import { createQuestionnaire, newCase, newContact } from './fixtures.js';
import {
  bootstrap,
  configured,
  createProject,
  createTenant,
  createUser,
  type MssqlTestApp,
} from './harness.js';
import { cawiTx } from './tx.js';

/** A value as the former format sealed it: "v1.<iv>.<tag>.<ciphertext>", no key id or context. */
function v1(plain: string, keyB64: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', Buffer.from(keyB64, 'base64'), iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return [
    'v1',
    iv.toString('base64url'),
    c.getAuthTag().toString('base64url'),
    ct.toString('base64url'),
  ].join('.');
}

/**
 * Direct contacts sealed at rest (security audit M11) and the rotation of the field encryption
 * key: rows written in plain text before 0041 are still read and found, the `pii.encrypt` job
 * seals them with their keyed hash, lookups go through the hash, erasure clears them, and the
 * `crypto.rekey` job moves every sealed value to the current key.
 */
describe.skipIf(!configured)('SQL Server: contacts sealed at rest', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  let project: string;
  let other: string;
  let qid: string;
  let engine: Engine;
  const registry = new RegistryStore();

  const rows = async (q: ReturnType<typeof sql>) =>
    ((await q.execute(t.owner)) as { rows: Record<string, unknown>[] }).rows;
  const inTenant = <T>(
    fn: (tx: Parameters<Parameters<Engine['sql']['withTenant']>[1]>[0]) => Promise<T>,
  ) => engine.sql.withTenant(tenant.id, fn);

  const PHONE = '+51987111222';
  const MAIL = 'Rosa.Quispe@Example.org';
  let caseId: string;
  let importId: string;
  let unitId: string;
  let invitationId: string;

  beforeAll(async () => {
    t = await bootstrap();
    engine = t.app.get(Engine);
    tenant = await createTenant(t.owner);
    project = await createProject(t.owner, tenant.id);
    other = await createProject(t.owner, tenant.id);
    qid = await createQuestionnaire(t.owner, tenant.id, project, { publish: true });

    // Rows as written before 0041: plain text, no hash.
    caseId = await newCase(t.owner, tenant.id, project);
    await newContact(t.owner, tenant.id, caseId, { value: PHONE, plain: true });
    await newContact(t.owner, tenant.id, caseId, { type: 'email', value: MAIL, plain: true });
    await sql`INSERT INTO no_contact (id, tenant_id, kind, value, reason, source)
              VALUES (${randomUUID()}, ${tenant.id}, 'phone', ${PHONE}, 'do_not_contact', 'manual')`.execute(
      t.owner,
    );
    await sql`INSERT INTO participations (id, tenant_id, kind, value, channel, occurred_at, source, case_id)
              VALUES (${randomUUID()}, ${tenant.id}, 'phone', ${PHONE}, 'CATI', SYSDATETIMEOFFSET(), 'system', ${caseId})`.execute(
      t.owner,
    );
    await sql`INSERT INTO suppressions (id, tenant_id, email, reason)
              VALUES (${randomUUID()}, ${tenant.id}, ${MAIL}, 'unsubscribe')`.execute(t.owner);
    invitationId = randomUUID();
    await sql`INSERT INTO invitations (id, tenant_id, project_id, questionnaire_id, case_id, email, token_hash, token_enc, language)
              VALUES (${invitationId}, ${tenant.id}, ${project}, ${qid}, ${caseId}, ${MAIL.toLowerCase()},
                ${randomUUID()}, ${encryptField('tok', process.env.ENCRYPTION_KEY!, SEALED.invitationToken(tenant.id))}, 'es')`.execute(
      t.owner,
    );
    importId = randomUUID();
    await sql`INSERT INTO sample_imports (id, tenant_id, project_id, file_name, size, sha256)
              VALUES (${importId}, ${tenant.id}, ${project}, 'muestra.csv', 10, 'x')`.execute(
      t.owner,
    );
    await sql`INSERT INTO sample_import_rows (tenant_id, import_id, row_no, data)
              VALUES (${tenant.id}, ${importId}, 1, ${JSON.stringify(['C1', PHONE])})`.execute(
      t.owner,
    );
    unitId = randomUUID();
    await sql`INSERT INTO frame_units (id, tenant_id, project_id, external_id, contacts)
              VALUES (${unitId}, ${tenant.id}, ${project}, 'U1',
                ${JSON.stringify([{ type: 'phone', value: PHONE, label: null }])})`.execute(
      t.owner,
    );
  });
  afterAll(async () => {
    await t?.close();
  });

  it('reads and finds contacts still in plain text', async () => {
    const contacts = await t.app
      .get<CasesRepo>(CASES_REPO)
      .inTenant(tenant.id, (x) => x.contacts(caseId));
    expect(contacts.map((c) => c.value).sort()).toEqual([PHONE, MAIL].sort());
    await inTenant(async (tx) => {
      const blocked = await registry.blocked(tx, tenant.id, [{ kind: 'phone', value: PHONE }]);
      expect([...blocked.values()].map((b) => b.value)).toEqual([PHONE]);
      expect((await cawiTx(tx, tenant.id).suppressedHashes()).has(contactSeal.hash(MAIL))).toBe(
        true,
      );
    });
    expect(await engine.tenantsInvitedAt(MAIL.toLowerCase())).toContain(tenant.id);
  });

  it('seals the old rows in the background, with their keyed hash, once', async () => {
    const privacy = t.app.get(PrivacyService);
    expect(await privacy.sealAll()).toBeGreaterThanOrEqual(7);
    const all = await rows(sql`
      SELECT 'contacts' AS t, value AS v, value_hash AS h FROM contacts WHERE case_id = ${caseId}
      UNION ALL SELECT 'no_contact', value, value_hash FROM no_contact WHERE tenant_id = ${tenant.id}
      UNION ALL SELECT 'participations', value, value_hash FROM participations WHERE tenant_id = ${tenant.id}
      UNION ALL SELECT 'suppressions', email COLLATE DATABASE_DEFAULT, email_hash FROM suppressions WHERE tenant_id = ${tenant.id}
      UNION ALL SELECT 'invitations', email, email_hash FROM invitations WHERE id = ${invitationId}
      UNION ALL SELECT 'frame_units', contacts, NULL FROM frame_units WHERE id = ${unitId}
      UNION ALL SELECT 'sample_import_rows', data, NULL FROM sample_import_rows WHERE import_id = ${importId}`);
    expect(all).toHaveLength(8);
    for (const r of all) {
      expect(isSealed(r.v as string), `${r.t as string}: ${r.v as string}`).toBe(true);
      expect(r.v as string).not.toContain('987111222');
    }
    const hashes = all.filter((r) => r.h).map((r) => r.h);
    expect(hashes).toHaveLength(6);
    for (const h of hashes) expect([contactSeal.hash(PHONE), contactSeal.hash(MAIL)]).toContain(h);
    // Nothing left: a second run seals nothing.
    expect(await privacy.sealAll()).toBe(0);
  });

  it('reads sealed contacts and finds them by their keyed hash', async () => {
    const contacts = await t.app
      .get<CasesRepo>(CASES_REPO)
      .inTenant(tenant.id, (x) => x.contacts(caseId));
    expect(contacts.map((c) => c.value).sort()).toEqual([PHONE, MAIL].sort());
    await inTenant(async (tx) => {
      const blocked = await registry.blocked(tx, tenant.id, [{ kind: 'phone', value: PHONE }]);
      expect([...blocked.keys()]).toEqual([`phone\u0000${PHONE}`]);
      expect((await registry.entriesOf(tx, tenant.id, PHONE))[0]!.value).toBe(PHONE);
      expect((await registry.participationsOf(tx, tenant.id, PHONE))[0]!.value).toBe(PHONE);
      const recent = await registry.recent(
        tx,
        tenant.id,
        [{ kind: 'phone', value: PHONE }],
        new Date(Date.now() - 86_400_000),
        ['CATI'],
      );
      expect(recent).toEqual(new Set([`phone\u0000${PHONE}`]));
      // Part of a number still finds it in the list (opened and searched in the application).
      const list = await registry.list(tx, tenant.id, {
        q: '111222',
        status: 'active',
        limit: 10,
        offset: 0,
      });
      expect(list.rows.map((r) => r.value)).toEqual([PHONE]);
      // Addresses ignore case, as they did in the database.
      const suppressed = await cawiTx(tx, tenant.id).suppressedHashes();
      expect(suppressed.has(contactSeal.hash(MAIL))).toBe(true);
      expect(suppressed.has(contactSeal.hash('x@example.org'))).toBe(false);
      // A new entry for the same value takes the place of the sealed one (no duplicate).
      const r = await registry.upsert(tx, tenant.id, null, [
        { kind: 'phone', value: PHONE, channels: ['CATI'], reason: 'complaint', source: 'manual' },
      ]);
      expect(r).toEqual({ added: 0, updated: 1 });
    });
    expect(await engine.tenantsInvitedAt(MAIL.toLowerCase())).toContain(tenant.id);
    // The frame unit and the staged rows of the import open in the application.
    await t.app.get<SampleRepo>(SAMPLE_REPO).inTenant(tenant.id, async (x) => {
      expect((await x.unit(unitId))!.contacts).toEqual([
        { type: 'phone', value: PHONE, label: null },
      ]);
      expect(await x.stagedRows(importId)).toEqual([['C1', PHONE]]);
    });
    // A case of another project with the same number is found (duplicates across projects).
    const dup = await newCase(t.owner, tenant.id, other);
    await newContact(t.owner, tenant.id, dup, { value: PHONE });
    const matches = await t.app
      .get<CasesRepo>(CASES_REPO)
      .inTenant(tenant.id, (x) => x.contactMatches(project, [['phone', PHONE]]));
    expect(matches.map((m) => [m.caseId, m.value])).toEqual([[dup.toLowerCase(), PHONE]]);
  });

  it('keeps sealed values from being moved to another column or organisation', async () => {
    const [c] = await rows(
      sql`SELECT value FROM contacts WHERE case_id = ${caseId} AND type = 'phone'`,
    );
    const sealed = c!.value as string;
    expect(() => contactSeal.open('no_contact.value', tenant.id, sealed)).toThrow();
    expect(() => contactSeal.open('contacts.value', randomUUID(), sealed)).toThrow();
  });

  it('erases the contacts of a case, their participations and the address of its invitations', async () => {
    // A participation written after the job, sealed, and one still plain (not sealed yet).
    await inTenant((tx) =>
      registry.addParticipations(tx, tenant.id, [
        { kind: 'email', value: MAIL, channel: 'CAWI', occurredAt: new Date(), source: 'system' },
      ]),
    );
    await sql`INSERT INTO participations (id, tenant_id, kind, value, channel, occurred_at, source)
              VALUES (${randomUUID()}, ${tenant.id}, 'phone', ${PHONE}, 'CAPI', SYSDATETIMEOFFSET(), 'history')`.execute(
      t.owner,
    );
    await t.app.get<PrivacyRepo>(PRIVACY_REPO).inTenant(tenant.id, async (x) => {
      expect(await x.deleteContacts(caseId)).toBe(2);
      await x.scrubInvitations(caseId);
    });
    expect(await rows(sql`SELECT id FROM participations WHERE tenant_id = ${tenant.id}`)).toEqual(
      [],
    );
    const [inv] = await rows(
      sql`SELECT email, email_hash FROM invitations WHERE id = ${invitationId}`,
    );
    expect(inv).toEqual({ email: null, email_hash: null });
    // The no-contact list stays: an erased person is still not contacted (ADR 0002).
    expect(await rows(sql`SELECT id FROM no_contact WHERE tenant_id = ${tenant.id}`)).toHaveLength(
      1,
    );
  });

  it('moves every sealed value to the current key, and leaves the lookups as they were', async () => {
    const OLD = process.env.ENCRYPTION_KEY!;
    const NEW = randomBytes(32).toString('base64');
    // The rotation as an operator does it: new key, the former one as previous and as index root.
    const keys = new FieldKeys(NEW, [OLD], OLD);
    const piiCase = await newCase(t.owner, tenant.id, project);
    await sql`UPDATE cases SET sample_pii = ${encryptField(JSON.stringify({ first_name: 'Rosa' }), OLD, SAMPLE_PII_CONTEXT)}
              WHERE id = ${piiCase}`.execute(t.owner);
    const hook = randomUUID();
    const admin = await createUser(t.owner, tenant.id, [{ role: 'admin' }]);
    // The previous secret in the former format (v1: no key id, no context).
    await sql`INSERT INTO webhook_endpoints (id, tenant_id, url, events, secret_enc, previous_secret_enc, created_by)
              VALUES (${hook}, ${tenant.id}, 'https://example.org/h', '[]',
                ${encryptField('whsec', OLD, SEALED.webhookSecret(tenant.id))}, ${v1('whsec-old', OLD)},
                ${admin.id})`.execute(t.owner);
    const phone = await newCase(t.owner, tenant.id, project);
    await newContact(t.owner, tenant.id, phone, { value: '+51900000001' });
    const hashBefore = (
      await rows(sql`SELECT value_hash FROM contacts WHERE case_id = ${phone}`)
    )[0]!.value_hash;

    const report = await new FieldSealing(engine.sql, keys).rekey(tenant.id);
    expect(report.failed).toBe(0);
    expect(report.done).toBeGreaterThanOrEqual(5);
    const sealed = await rows(sql`
      SELECT value AS v FROM contacts WHERE tenant_id = ${tenant.id}
      UNION ALL SELECT value FROM no_contact WHERE tenant_id = ${tenant.id}
      UNION ALL SELECT email COLLATE DATABASE_DEFAULT FROM suppressions WHERE tenant_id = ${tenant.id}
      UNION ALL SELECT contacts FROM frame_units WHERE id = ${unitId}
      UNION ALL SELECT data FROM sample_import_rows WHERE import_id = ${importId}
      UNION ALL SELECT token_enc FROM invitations WHERE tenant_id = ${tenant.id}
      UNION ALL SELECT sample_pii FROM cases WHERE id = ${piiCase}
      UNION ALL SELECT secret_enc FROM webhook_endpoints WHERE id = ${hook}
      UNION ALL SELECT previous_secret_enc FROM webhook_endpoints WHERE id = ${hook}
      UNION ALL SELECT totp_secret_enc FROM users WHERE id = ${admin.id}`);
    for (const r of sealed) expect(isCurrent(r.v as string, keys), r.v as string).toBe(true);
    // Opened with the new key alone (the previous one can go), in their contexts.
    const only = new FieldKeys(NEW, [], OLD);
    const [p] = await rows(sql`SELECT value FROM contacts WHERE case_id = ${phone}`);
    expect(contactSeal.open('contacts.value', tenant.id, p!.value as string, only)).toBe(
      '+51900000001',
    );
    const [pii] = await rows(sql`SELECT sample_pii FROM cases WHERE id = ${piiCase}`);
    expect(JSON.parse(decryptField(pii!.sample_pii as string, only, SAMPLE_PII_CONTEXT))).toEqual({
      first_name: 'Rosa',
    });
    const [wh] = await rows(sql`SELECT secret_enc FROM webhook_endpoints WHERE id = ${hook}`);
    expect(decryptField(wh!.secret_enc as string, only, SEALED.webhookSecret(tenant.id))).toBe(
      'whsec',
    );
    const [prev] = await rows(
      sql`SELECT previous_secret_enc FROM webhook_endpoints WHERE id = ${hook}`,
    );
    expect(
      decryptField(prev!.previous_secret_enc as string, only, SEALED.webhookSecret(tenant.id)),
    ).toBe('whsec-old');
    // The second factor of a member of the organisation, written as that person.
    const [u] = await rows(sql`SELECT totp_secret_enc FROM users WHERE id = ${admin.id}`);
    expect(decryptField(u!.totp_secret_enc as string, only, SEALED.totp(admin.id))).toBe(
      admin.totpSecret,
    );
    // The keyed hashes did not change: the index root stayed.
    const [after] = await rows(sql`SELECT value_hash FROM contacts WHERE case_id = ${phone}`);
    expect(after!.value_hash).toBe(hashBefore);
    // Nothing left to move.
    expect(await new FieldSealing(engine.sql, keys).rekey(tenant.id)).toEqual({
      done: 0,
      failed: 0,
    });
  });
});
