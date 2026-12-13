import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

/** The people of one project: administrators and the project's manager give roles in it. */
describe.skipIf(!configured)('SQL Server: project people', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  let a: string;
  let b: string;
  let admin: Session;
  let adminUser: TestUser;
  let manager: Session;
  let managerUser: TestUser;
  let interviewer: Session;
  let ana: TestUser;
  let boss: TestUser;

  beforeAll(async () => {
    t = await bootstrap();
    tenant = await createTenant(t.owner);
    a = await createProject(t.owner, tenant.id);
    b = await createProject(t.owner, tenant.id);
    adminUser = await createUser(t.owner, tenant.id, [{ role: 'admin' }]);
    admin = await login(t, adminUser, tenant.slug);
    managerUser = await createUser(t.owner, tenant.id, [{ role: 'project_manager', projectId: a }]);
    manager = await login(t, managerUser, tenant.slug);
    interviewer = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'interviewer', projectId: a }]),
      tenant.slug,
    );
    ana = await createUser(t.owner, tenant.id, [{ role: 'client_viewer' }]);
    boss = await createUser(t.owner, tenant.id, [{ role: 'project_manager' }]);
  });
  afterAll(async () => {
    await t?.close();
  });
  const rows = async (q: ReturnType<typeof sql>) =>
    ((await q.execute(t.owner)) as { rows: Record<string, unknown>[] }).rows;

  const put = (s: Session, project: string, userId: string, role: string | null, reason?: string) =>
    s.agent
      .put(`/api/v1/projects/${project}/people/${userId}`)
      .set('x-csrf-token', s.csrf)
      .send({ role, ...(reason ? { reason } : {}) });

  it('an administrator gives a role in one project; organisation roles stay', async () => {
    // Ana is of the client organisation: a role that opens interviews needs a reason.
    const bare = await put(admin, a, ana.id, 'reviewer');
    expect(bare.status, JSON.stringify(bare.body)).toBe(400);
    expect(bare.body.code).toBe('REASON_REQUIRED');
    const res = await put(admin, a, ana.id, 'reviewer', 'Audits the fieldwork for the client');
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const view = await admin.agent.get(`/api/v1/projects/${a}/people`).expect(200);
    expect(view.body.canManage).toBe(true);
    expect(view.body.sensitive.reviewer).toEqual(['interviews.read_all', 'audio.listen']);
    expect(view.body.sensitive.client_viewer).toEqual([]);
    const cand = (id: string) =>
      view.body.candidates.find((c: { id: string; external: boolean }) => c.id === id);
    expect(cand(ana.id).external).toBe(true);
    expect(cand(boss.id).external).toBe(false);
    expect(view.body.members.find((m: { userId: string }) => m.userId === ana.id)).toMatchObject({
      role: 'reviewer',
      orgRole: 'client_viewer',
    });
    const audit = await rows(
      sql`SELECT details FROM audit_log WHERE action = 'user.role_changed' AND target_id = ${ana.id} ORDER BY at, id`,
    );
    expect(JSON.parse(audit.at(-1)!.details as string)).toMatchObject({
      projectId: a,
      after: 'reviewer',
      external: true,
      opens: ['interviews.read_all', 'audio.listen'],
      reason: 'Audits the fieldwork for the client',
    });
  });

  it("the project's manager gives roles from supervisor down, only in their project", async () => {
    const view = await manager.agent.get(`/api/v1/projects/${a}/people`).expect(200);
    expect(view.body.grantable).toEqual(['supervisor', 'reviewer', 'interviewer', 'client_viewer']);
    expect((await put(manager, a, ana.id, 'interviewer', 'Pilot interviews')).status).toBe(200);
    expect((await put(manager, a, ana.id, 'project_manager')).status).toBe(403);
    // Not in another project, not on someone above supervisor, not on themselves.
    expect((await put(manager, b, ana.id, 'interviewer', 'Pilot')).status).toBe(403);
    expect((await put(manager, a, boss.id, 'interviewer')).status).toBe(403);
    expect((await put(manager, a, managerUser.id, 'supervisor')).status).toBe(403);
    // Removing touches only this project's roles.
    await put(admin, b, ana.id, 'interviewer', 'Pilot interviews').expect(200);
    expect((await put(manager, a, ana.id, null)).status).toBe(200);
    const left = await rows(
      sql`SELECT role, project_id FROM memberships WHERE user_id = ${ana.id} ORDER BY role`,
    );
    expect(
      left.map((g) => [g.role, g.project_id ? (g.project_id as string).toLowerCase() : null]),
    ).toEqual([
      ['client_viewer', null],
      ['interviewer', b],
    ]);
  });

  it('who cannot invite is told which administrators can', async () => {
    const asManager = await manager.agent.get(`/api/v1/projects/${a}/people`).expect(200);
    const emails = asManager.body.inviters.map((p: { email: string }) => p.email);
    // The administrator, not the organisation's project manager nor the client viewer.
    expect(emails).toContain(adminUser.email);
    expect(emails).not.toContain(boss.email);
    expect(emails).not.toContain(ana.email);
    expect(Object.keys(asManager.body.inviters[0]).sort()).toEqual(['email', 'name']);
    // Who can invite needs no one.
    const asAdmin = await admin.agent.get(`/api/v1/projects/${a}/people`).expect(200);
    expect(asAdmin.body.inviters).toEqual([]);
  });

  it('others neither see nor change the people of a project', async () => {
    await interviewer.agent.get(`/api/v1/projects/${a}/people`).expect(403);
    expect((await put(interviewer, a, ana.id, 'interviewer')).status).toBe(403);
  });
  it('the users page asks the same reason, with the same entry in the log', async () => {
    const eva = await createUser(t.owner, tenant.id, [{ role: 'client_viewer' }]);
    const roles = (memberships: unknown[], reason?: string) =>
      admin.agent
        .put(`/api/v1/users/${eva.id}/memberships`)
        .set('x-csrf-token', admin.csrf)
        .send({ memberships, ...(reason ? { reason } : {}) });
    const client = { role: 'client_viewer', projectId: null };
    const reviewer = { role: 'reviewer', projectId: a };
    const bare = await roles([client, reviewer]);
    expect(bare.status, JSON.stringify(bare.body)).toBe(400);
    expect(bare.body.code).toBe('REASON_REQUIRED');
    // Dropping the client role in the same change does not skip the question.
    expect((await roles([reviewer])).body.code).toBe('REASON_REQUIRED');
    // A role that opens nothing needs none.
    expect((await roles([client, { role: 'client_viewer', projectId: a }])).status).toBe(200);
    expect((await roles([client, reviewer], 'Audits the fieldwork')).status).toBe(200);
    const audit = await rows(
      sql`SELECT details FROM audit_log WHERE action = 'user.role_changed' AND target_id = ${eva.id} ORDER BY at, id`,
    );
    expect(JSON.parse(audit.at(-1)!.details as string)).toMatchObject({
      external: true,
      opens: ['interviews.read_all', 'audio.listen'],
      reason: 'Audits the fieldwork',
    });
    // A role already held asks nothing again.
    expect((await roles([client, reviewer])).status).toBe(200);
    // Inviting someone of the client organisation with such a role, too.
    const invite = (reason?: string) =>
      admin.agent
        .post('/api/v1/users/invite')
        .set('x-csrf-token', admin.csrf)
        .send({
          email: `client-${Date.now()}@example.org`,
          name: 'Client',
          memberships: [client, reviewer],
          ...(reason ? { reason } : {}),
        });
    expect((await invite()).body.code).toBe('REASON_REQUIRED');
    expect((await invite('Audits the fieldwork')).status).toBe(201);
  });

  it('a manager cannot hand out a role the organisation widened beyond what they hold', async () => {
    const roles = (overrides: object) =>
      admin.agent.put('/api/v1/tenant/roles').set('x-csrf-token', admin.csrf).send({ overrides });
    const view = await admin.agent.get('/api/v1/tenant/roles').expect(200);
    const supervisor = view.body.roles.find((r: { role: string }) => r.role === 'supervisor');
    // Owner-only powers are never given to a role, not even by an administrator.
    for (const reserved of ['apikeys.manage', 'audit.export'])
      expect((await roles({ supervisor: [...supervisor.permissions, reserved] })).status).toBe(400);
    // The supervisor role now manages users, which the project's manager may not do.
    await roles({ supervisor: [...supervisor.permissions, 'users.manage'] }).expect(200);
    const target = await createUser(t.owner, tenant.id, [{ role: 'interviewer' }]);
    try {
      const refused = await put(manager, a, target.id, 'supervisor');
      expect(refused.status, JSON.stringify(refused.body)).toBe(403);
      expect(refused.body.code).toBe('CANNOT_GRANT_ROLE');
      // The administrator holds it, so may.
      expect((await put(admin, a, target.id, 'supervisor')).status).toBe(200);
    } finally {
      await roles({}).expect(200);
    }
  });
});
