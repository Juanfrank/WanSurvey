import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { IdempotencyStore, requestFingerprint } from '../../src/common/idempotency.js';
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

const DAY = 86_400_000;
/** One expiry for the whole file, so the same request reads the same each time. */
const EXPIRES = new Date(Date.now() + 30 * DAY).toISOString();

/** `Idempotency-Key` on creation requests (audit I9). */
describe.skipIf(!configured)('SQL Server: Idempotency-Key on creation requests', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  let owner: Session;
  let ownerId: string;
  let other: Session;

  beforeAll(async () => {
    t = await bootstrap();
    tenant = await createTenant(t.owner);
    const u = await createUser(t.owner, tenant.id, [{ role: 'owner' }]);
    ownerId = u.id;
    owner = await login(t, u, tenant.slug);
    other = await login(t, await createUser(t.owner, tenant.id, [{ role: 'owner' }]), tenant.slug);
  });
  afterAll(async () => {
    await t?.close();
  });

  const post = (s: Session, path: string, body: object, key?: string) => {
    const r = s.agent.post(path).set('x-csrf-token', s.csrf);
    return (key ? r.set('Idempotency-Key', key) : r).send(body);
  };
  const keyBody = (name = 'Power BI') => ({
    name,
    scopes: ['projects:read'],
    expiresAt: EXPIRES,
  });
  const count = async (query: ReturnType<typeof sql>) =>
    Number(((await query.execute(t.owner)) as { rows: { n: number }[] }).rows[0]!.n);

  it('makes sample cases once, however often the same request is sent with its key', async () => {
    const project = await createProject(t.owner, tenant.id);
    const b = `/api/v1/projects/${project}`;
    await owner.agent
      .put(`${b}/sampling`)
      .set('x-csrf-token', owner.csrf)
      .send({
        source: { kind: 'field', frameAvailable: false },
        design: { family: 'special', method: 'timelocation' },
      })
      .expect(200);
    const key = randomUUID();
    const body = { count: 5, prefix: 'MALL' };
    const first = await post(owner, `${b}/sampling/field-cases`, body, key);
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.headers['idempotent-replayed']).toBeUndefined();
    const again = await post(owner, `${b}/sampling/field-cases`, body, key);
    expect(again.status).toBe(200);
    expect(again.body).toEqual(first.body);
    expect(again.headers['idempotent-replayed']).toBe('true');
    const cases = () => count(sql`SELECT COUNT(*) AS n FROM cases WHERE project_id = ${project}`);
    expect(await cases()).toBe(5);

    // The same key with another request: refused, nothing made.
    const changed = await post(
      owner,
      `${b}/sampling/field-cases`,
      { count: 7, prefix: 'MALL' },
      key,
    );
    expect(changed.status).toBe(422);
    expect(changed.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await cases()).toBe(5);

    // Without a key, every request runs (as before).
    await post(owner, `${b}/sampling/field-cases`, body).expect(200);
    expect(await cases()).toBe(10);
  });

  it('replays a new API key (its secret too) instead of making a second one', async () => {
    const key = randomUUID();
    const first = await post(owner, '/api/v1/api-keys', keyBody('Replayed'), key);
    expect(first.status, JSON.stringify(first.body)).toBe(201);
    const again = await post(owner, '/api/v1/api-keys', keyBody('Replayed'), key);
    expect(again.status).toBe(201);
    expect(again.body.key).toBe(first.body.key);
    expect(
      await count(
        sql`SELECT COUNT(*) AS n FROM api_keys WHERE tenant_id = ${tenant.id} AND name = 'Replayed'`,
      ),
    ).toBe(1);
    // The answer is kept sealed, never in plain text.
    const kept = await sql<{ response: string }>`
      SELECT response FROM idempotency_keys WHERE idempotency_key = ${key}`.execute(t.owner);
    expect(kept.rows[0]!.response).not.toContain(first.body.key);

    // Keys belong to the person: another one with the same key makes their own.
    const theirs = await post(other, '/api/v1/api-keys', keyBody('Replayed'), key);
    expect(theirs.status).toBe(201);
    expect(theirs.body.key).not.toBe(first.body.key);
  });

  it('answers 409 while the first request with the key is still running', async () => {
    const key = randomUUID();
    const body = keyBody('In flight');
    await sql`INSERT INTO idempotency_keys (tenant_id, user_id, idempotency_key, fingerprint, expires_at)
      VALUES (${tenant.id}, ${ownerId}, ${key}, ${requestFingerprint('POST', '/api/v1/api-keys', body)},
        DATEADD(hour, 1, SYSDATETIMEOFFSET()))`.execute(t.owner);
    const res = await post(owner, '/api/v1/api-keys', body, key);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('IDEMPOTENCY_KEY_IN_FLIGHT');
    expect(res.headers['retry-after']).toBe('1');
    expect(
      await count(
        sql`SELECT COUNT(*) AS n FROM api_keys WHERE tenant_id = ${tenant.id} AND name = 'In flight'`,
      ),
    ).toBe(0);
  });

  it('frees the key of a request that failed, and refuses a malformed key', async () => {
    const key = randomUUID();
    const bad = await post(owner, '/api/v1/api-keys', { name: '' }, key);
    expect(bad.status).toBe(400);
    const good = await post(owner, '/api/v1/api-keys', keyBody('After a failure'), key);
    expect(good.status, JSON.stringify(good.body)).toBe(201);

    const malformed = await post(owner, '/api/v1/api-keys', keyBody('Bad key'), 'a b');
    expect(malformed.status).toBe(400);
    expect(malformed.body.code).toBe('IDEMPOTENCY_KEY_INVALID');
  });

  it('forgets keys after a day (the hourly sweep)', async () => {
    const key = randomUUID();
    await post(owner, '/api/v1/api-keys', keyBody('Swept'), key).expect(201);
    await sql`UPDATE idempotency_keys SET expires_at = DATEADD(minute, -1, SYSDATETIMEOFFSET())
      WHERE idempotency_key = ${key}`.execute(t.owner);
    // Past its day, the key is free even before the sweep.
    const reused = await post(owner, '/api/v1/api-keys', keyBody('Swept again'), key);
    expect(reused.status).toBe(201);
    await sql`UPDATE idempotency_keys SET expires_at = DATEADD(minute, -1, SYSDATETIMEOFFSET())
      WHERE idempotency_key = ${key}`.execute(t.owner);
    expect(await t.app.get(IdempotencyStore).sweep()).toBeGreaterThanOrEqual(1);
    expect(
      await count(sql`SELECT COUNT(*) AS n FROM idempotency_keys WHERE idempotency_key = ${key}`),
    ).toBe(0);
  });
});
