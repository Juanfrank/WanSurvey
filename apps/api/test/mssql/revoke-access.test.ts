import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { main, revokeAccess } from '../../src/auth/revoke-access.js';
import { MssqlDatabase } from '../../src/db/mssql/database.js';
import {
  APP_URL,
  bootstrap,
  configured,
  createTenant,
  createUser,
  login,
  type MssqlTestApp,
  type Session,
} from './harness.js';

/**
 * The incident command (`auth/revoke-access.ts`): every session and API key of one organisation
 * revoked at once and audited, the other organisations untouched, and a dry run that only counts.
 */
describe.skipIf(!configured)(
  'SQL Server: revoking every session and key of an organisation',
  () => {
    let t: MssqlTestApp;
    let db: MssqlDatabase;
    const http = () => request(t.app.getHttpServer());

    beforeAll(async () => {
      t = await bootstrap();
      db = new MssqlDatabase(APP_URL!, { max: 2 });
    });
    afterAll(async () => {
      await db?.destroy();
      await t?.close();
    });

    /** An organisation with an owner signed in, a field worker signed in and one API key. */
    async function org() {
      const tenant = await createTenant(t.owner);
      const owner = await login(t, await createUser(t.owner, tenant.id, [{ role: 'owner' }]));
      const field = await login(t, await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]));
      const made = await owner.agent
        .post('/api/v1/api-keys')
        .set('x-csrf-token', owner.csrf)
        .send({
          name: 'BI',
          scopes: ['projects:read'],
          expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      return { tenant, sessions: [owner, field], key: made.body.key as string };
    }
    const signedIn = async (s: Session) => (await s.agent.get('/api/v1/auth/me')).status === 200;
    const keyWorks = async (key: string) =>
      (await http().get('/api/v1/ext/v1/projects').set('Authorization', `Bearer ${key}`)).status ===
      200;

    it('a dry run counts and changes nothing; then everything of that organisation, and nothing else', async () => {
      const a = await org();
      const b = await org();

      const counted = await revokeAccess(db, {
        tenantIds: [a.tenant.id],
        reason: 'test',
        dryRun: true,
      });
      expect(counted).toEqual([{ tenantId: a.tenant.id, sessions: 2, apiKeys: 1 }]);
      for (const s of a.sessions) expect(await signedIn(s)).toBe(true);
      expect(await keyWorks(a.key)).toBe(true);

      const done = await revokeAccess(db, {
        tenantIds: [a.tenant.id],
        reason: 'Laptop of an administrator stolen',
        dryRun: false,
        operator: 'ops-ana',
      });
      expect(done).toEqual([{ tenantId: a.tenant.id, sessions: 2, apiKeys: 1 }]);
      for (const s of a.sessions) expect(await signedIn(s)).toBe(false);
      expect(await keyWorks(a.key)).toBe(false);
      // The other organisation goes on.
      for (const s of b.sessions) expect(await signedIn(s)).toBe(true);
      expect(await keyWorks(b.key)).toBe(true);

      const { rows } = await sql<{ details: string; actor_user_id: string | null }>`
      SELECT details, actor_user_id FROM audit_log
      WHERE tenant_id = ${a.tenant.id} AND action = 'auth.access_revoked'`.execute(t.owner);
      expect(rows).toHaveLength(1);
      expect(rows[0]!.actor_user_id).toBeNull();
      expect(JSON.parse(rows[0]!.details)).toEqual({
        reason: 'Laptop of an administrator stolen',
        sessions: 2,
        apiKeys: 1,
        by: 'operator',
        operator: 'ops-ana',
      });
      // Run again: nothing left to revoke.
      expect(
        await revokeAccess(db, { tenantIds: [a.tenant.id], reason: 'again', dryRun: false }),
      ).toEqual([{ tenantId: a.tenant.id, sessions: 0, apiKeys: 0 }]);
    });

    it('the command takes the organisation by slug, wants a reason, and dry-runs', async () => {
      const a = await org();
      const log = vi.spyOn(console, 'log').mockImplementation(() => {});
      const err = vi.spyOn(console, 'error').mockImplementation(() => {});
      const before = process.env.DATABASE_URL;
      process.env.DATABASE_URL = APP_URL;
      try {
        expect(await main(['--org', a.tenant.slug])).toBe(2); // no reason
        expect(await main(['--org', a.tenant.slug, '--all', '--reason', 'x'])).toBe(2);
        expect(await main(['--org', 'no-such-org', '--reason', 'x'])).toBe(1);
        expect(await main(['--org', a.tenant.slug, '--reason', 'drill', '--dry-run'])).toBe(0);
        expect(log.mock.calls.flat().join('\n')).toContain(
          `${a.tenant.id}: 2 session(s), 1 API key(s) would be revoked`,
        );
        for (const s of a.sessions) expect(await signedIn(s)).toBe(true);
      } finally {
        process.env.DATABASE_URL = before;
        log.mockRestore();
        err.mockRestore();
      }
    });
  },
);
