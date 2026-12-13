import { randomUUID } from 'node:crypto';
import { compile } from '@wansurvey/logic';
import { Questionnaire } from '@wansurvey/schema';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createQuestionnaire, get, newCase, ownerQuery, post } from './fixtures.js';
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

const definition = (title: string) => ({
  id: 'VERS',
  title: { es: title },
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
});

interface Refreshed {
  versions: { id: string; version: number }[];
  cases: { caseId: string; questionnaireVersionId: string }[];
}

/**
 * Versions on devices: a case downloaded with one version moves, while not started, to the
 * version in use when the device syncs; an interview the device started on a version retired
 * since is still taken while the case has that version there; the versions list counts the cases
 * waiting on devices with each version.
 */
describe.skipIf(!configured)('SQL Server: questionnaire versions on devices', () => {
  let t: MssqlTestApp;
  let q: ReturnType<typeof ownerQuery>;
  let tenant: { id: string; slug: string };
  let project: string;
  let qid: string;
  let meUser: TestUser;
  let me: Session;
  let pm: Session;
  const device = 'device-versions-0001';

  beforeAll(async () => {
    t = await bootstrap();
    q = ownerQuery(t.owner);
    tenant = await createTenant(t.owner);
    project = await createProject(t.owner, tenant.id);
    qid = await createQuestionnaire(t.owner, tenant.id, project, {
      definition: definition('Uno'),
      publish: true,
    });
    meUser = await createUser(t.owner, tenant.id, [{ role: 'interviewer', projectId: project }]);
    me = await login(t, meUser, tenant.slug);
    pm = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'project_manager', projectId: project }]),
      tenant.slug,
    );
  });
  afterAll(() => t.close());

  const versionId = async (n: number) =>
    String(
      (
        await q`SELECT id FROM questionnaire_versions WHERE questionnaire_id = ${qid} AND version = ${n}`
      )[0]!.id,
    ).toLowerCase();
  async function publish(n: number) {
    const def = definition(`Versión ${n}`);
    const compiled = compile(def as never);
    await sql`INSERT INTO questionnaire_versions (id, tenant_id, questionnaire_id, version, definition, compiled, hash)
              VALUES (${randomUUID()}, ${tenant.id}, ${qid}, ${n},
                ${JSON.stringify(Questionnaire.parse(def))}, ${JSON.stringify(compiled)}, ${compiled.hash})`.execute(
      t.owner,
    );
    return versionId(n);
  }
  const retire = (n: number) =>
    sql`UPDATE questionnaire_versions SET status = 'retired', retired_at = SYSDATETIMEOFFSET()
        WHERE questionnaire_id = ${qid} AND version = ${n}`.execute(t.owner);
  async function onDevice(externalId: string) {
    const id = await newCase(t.owner, tenant.id, project, { holder: meUser.id, externalId });
    const co = await post(me, `/projects/${project}/capi/checkout`, {
      deviceId: device,
      caseIds: [id],
    });
    expect(co.status, JSON.stringify(co.body)).toBe(200);
    return { id, versionId: co.body.cases[0].questionnaireVersionId as string };
  }
  const refresh = async (cases: { caseId: string; versionId: string }[]) => {
    const res = await post(me, `/projects/${project}/capi/refresh`, { deviceId: device, cases });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body as Refreshed;
  };
  const startOffline = async (caseId: string, versionId: string) => {
    const id = randomUUID();
    const res = await post(me, '/interviews/sync', {
      deviceId: device,
      interviews: [
        {
          id,
          start: {
            caseId,
            questionnaireVersionId: versionId,
            mode: 'CAPI',
            language: 'es',
            startedAt: new Date(Date.now() - 60_000).toISOString(),
          },
          ops: [],
        },
      ],
    });
    expect(res.status).toBe(200);
    return res.body.errors[id] ?? 'taken';
  };
  const onDevices = async () =>
    Object.fromEntries(
      (
        (await get(pm, `/projects/${project}/questionnaires/${qid}/versions`)).body as {
          version: number;
          onDevices: number;
        }[]
      ).map((v) => [v.version, v.onDevices]),
    );

  it('moves cases not started to the version in use, and counts them on devices', async () => {
    const v1 = await versionId(1);
    const a = await onDevice('VA');
    const b = await onDevice('VB');
    expect([a.versionId, b.versionId]).toEqual([v1, v1]);
    // Nothing published since: nothing moves.
    expect(await refresh([a, b].map((c) => ({ caseId: c.id, versionId: c.versionId })))).toEqual({
      versions: [],
      cases: [],
    });
    const v2 = await publish(2);
    expect(await onDevices()).toEqual({ 2: 0, 1: 2 });
    // A started on the device (offline) before it synced: it stays on version 1.
    expect(await startOffline(a.id, v1)).toBe('taken');
    const r = await refresh([a, b].map((c) => ({ caseId: c.id, versionId: c.versionId })));
    expect(r.versions.map((v) => v.version)).toEqual([2]);
    expect(r.cases).toEqual([
      { caseId: b.id, questionnaireVersionId: v2, context: expect.any(Object) },
    ]);
    expect(await onDevices()).toEqual({ 2: 1, 1: 0 });
  });

  it('takes an interview started on a retired version while the case has it on the device', async () => {
    const v2 = await versionId(2);
    const c = await onDevice('VC');
    const d = await onDevice('VD');
    expect(c.versionId).toBe(v2);
    const v3 = await publish(3);
    await retire(2);
    // The device has not synced since: its starts on version 2 are taken.
    expect(await startOffline(c.id, v2)).toBe('taken');
    // Once the case moved to version 3, version 2 no longer starts it.
    const r = await refresh([{ caseId: d.id, versionId: d.versionId }]);
    expect(r.cases.map((x) => x.questionnaireVersionId)).toEqual([v3]);
    expect(await startOffline(d.id, v2)).toBe('NO_PUBLISHED_VERSION');
    expect(await startOffline(d.id, v3)).toBe('taken');
  });

  it('leaves cases of other devices and other people as they are', async () => {
    const e = await onDevice('VE');
    await publish(4);
    const res = await post(me, `/projects/${project}/capi/refresh`, {
      deviceId: 'device-versions-0002',
      cases: [{ caseId: e.id, versionId: e.versionId }],
    });
    expect(res.status).toBe(200);
    expect(res.body.cases).toEqual([]);
  });
});
