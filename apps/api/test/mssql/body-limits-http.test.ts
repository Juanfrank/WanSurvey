import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import type { QuestionnaireInput } from '@wansurvey/schema';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { resetConfigCache } from '../../src/config.js';
import { loadSetup, type LoadUsers } from '../../src/db/load-setup.js';
import {
  ADMIN_URL,
  bootstrap,
  configured,
  createProject,
  createTenant,
  createUser,
  login,
  unique,
  type MssqlTestApp,
  type Session,
} from './harness.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Flows = Record<string, (...a: any[]) => any>;

/** `[[[[…]]]]`, `bytes` long: the cheapest body to send and the dearest to parse. */
const nested = (bytes: number) => '['.repeat(bytes / 2) + ']'.repeat(bytes / 2);
const MB = 1024 * 1024;

/** A questionnaire of `n` questions with long texts (about 1 kB each). */
function bigQuestionnaire(n: number): QuestionnaireInput {
  return {
    id: 'BIG',
    title: { en: 'Big' },
    defaultLanguage: 'en',
    languages: ['en'],
    sections: [
      {
        id: 'S1',
        title: { en: 'S1' },
        items: Array.from({ length: n }, (_, i) => ({
          kind: 'question' as const,
          id: `Q${i}`,
          name: `Q${i}`,
          type: 'text' as const,
          text: { en: `Question ${i}: ${'lorem ipsum '.repeat(80)}` },
        })),
      },
    ],
  };
}

describe.skipIf(!configured)('SQL Server: request bodies within their route’s limits (L1)', () => {
  let t: MssqlTestApp;
  let data: LoadUsers;
  let f: Flows;
  let pm: Session;
  let project: string;
  const password = 'load-password-123';
  const api = () => request(t.app.getHttpServer());

  beforeAll(async () => {
    t = await bootstrap();
    f = (await import(
      pathToFileURL(resolve(__dirname, '../../../../load/flows.js')).href
    )) as Flows;
    data = await loadSetup(ADMIN_URL!, {
      cati: 1,
      capi: 0,
      catiCases: 2,
      capiCases: 0,
      password,
      slug: unique('limits-open'),
    });
    const tenant = await createTenant(t.owner);
    project = await createProject(t.owner, tenant.id);
    pm = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'project_manager' }]),
      tenant.slug,
    );
  });
  afterAll(async () => {
    await t?.close();
  });

  it('refuses 5 MB of nesting to a route that does not exist, at once and unparsed', async () => {
    const body = nested(5 * MB);
    const began = performance.now();
    const res = await api()
      .post('/api/v1/no/such/route')
      .set('content-type', 'application/json')
      .send(body);
    const took = performance.now() - began;
    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    expect(took).toBeLessThan(100);
    // On a route that takes 5 MB, the depth is what refuses it, before JSON.parse.
    const began2 = performance.now();
    const deep = await api()
      .post('/api/v1/interviews/sync')
      .set('content-type', 'application/json')
      .send(nested(5 * MB - 2));
    expect(performance.now() - began2).toBeLessThan(100);
    expect(deep.status).toBe(400);
    expect(deep.body).toMatchObject({ code: 'JSON_TOO_DEEP' });
    // The process is still there.
    await api().get('/api/v1/auth/me').expect(401);
  });

  it('refuses 200 kB to an ordinary route with 413', async () => {
    const res = await api()
      .post('/api/v1/auth/login')
      .send({ email: 'a@example.org', password: 'x', pad: 'x'.repeat(200 * 1024) });
    expect(res.status).toBe(413);
    expect(res.body).toMatchObject({ statusCode: 413, code: 'PAYLOAD_TOO_LARGE' });
    // A public route other than the respondent's sync stops at 512 kB.
    const open = await api()
      .post(`/api/v1/public/o/${data.slug}/start`)
      .send({ pad: 'x'.repeat(600 * 1024) });
    expect(open.status).toBe(413);
  });

  it('saves a questionnaire draft of about 3 MB', async () => {
    const base = `/api/v1/projects/${project}/questionnaires`;
    const definition = bigQuestionnaire(2800);
    expect(JSON.stringify(definition).length).toBeGreaterThan(2.5 * MB);
    const created = await pm.agent
      .post(base)
      .set('x-csrf-token', pm.csrf)
      .send({ modes: ['CATI'], name: 'Big', source: { kind: 'json', definition } });
    expect(created.status, JSON.stringify(created.body).slice(0, 500)).toBe(201);
    const saved = await pm.agent
      .put(`${base}/${created.body.id}/draft`)
      .set('x-csrf-token', pm.csrf)
      .send({ definition, baseRevision: created.body.draftRevision });
    expect(saved.status, JSON.stringify(saved.body).slice(0, 500)).toBe(200);
    expect(saved.body.draftRevision).toBe(created.body.draftRevision + 1);
  });

  it('takes a device sync of about 2 MB and a respondent sync over 512 kB', async () => {
    // CATI: the call answered, then one sync with 1500 more edits of a long comment.
    const agent = request.agent(t.app.getHttpServer());
    const signIn = await agent
      .post('/api/v1/auth/login')
      .send({ email: data.cati[0]!.email, password });
    expect(signIn.status, JSON.stringify(signIn.body)).toBe(200);
    const post = (path: string, body: object = {}) =>
      agent.post(`/api/v1${path}`).set('x-csrf-token', signIn.body.csrfToken).send(body);
    const device = 'limits-phone-1';
    const next = await post(`/projects/${data.projectId}/cati/next`);
    expect(next.status, JSON.stringify(next.body)).toBe(200);
    const id = f.uuid!() as string;
    const answered = await post(
      `/cati/attempts/${next.body.attempt.id}/outcome`,
      f.catiAnswered!(id, device, data.questionnaireId),
    );
    expect(answered.status, JSON.stringify(answered.body)).toBe(200);
    const sync = f.deviceSync!(device, id, 1) as {
      interviews: { ops: Record<string, unknown>[] }[];
    };
    const ops = sync.interviews[0]!.ops;
    const at = new Date().toISOString();
    for (let i = 0; i < 1500; i++)
      ops.push({
        seq: ops.length + 1,
        kind: 'answer',
        variable: 'COMMENTS',
        oldValue: null,
        newValue: `${i} ${'comentario largo '.repeat(70)}`,
        at,
        source: 'interviewer',
      });
    expect(JSON.stringify(sync).length).toBeGreaterThan(1.5 * MB);
    const res = await post('/interviews/sync', sync);
    expect(res.status, JSON.stringify(res.body).slice(0, 500)).toBe(200);
    expect(res.body.acks[id]).toBe(ops.length);
    const submit = await post(`/interviews/${id}/submit`, f.deviceSubmit!(device));
    expect(submit.status, JSON.stringify(submit.body)).toBe(200);

    // CAWI: open link, a sync of 150 long answers (past the 512 kB of other public routes),
    // and the submission.
    const open = await api().post(`/api/v1/public/o/${data.slug}/start`).send({});
    expect(open.status, JSON.stringify(open.body)).toBe(200);
    const token = open.body.token as string;
    const browser = 'limits-browser-1';
    expect((await api().get(`/api/v1/public/s/${token}?device=${browser}`)).status).toBe(200);
    const cawi = f.cawiSync!(browser, 1) as { ops: Record<string, unknown>[] };
    for (let i = 0; i < 150; i++)
      cawi.ops.push({
        seq: cawi.ops.length + 1,
        kind: 'answer',
        variable: 'COMMENTS',
        oldValue: null,
        newValue: `${i} ${'respuesta abierta '.repeat(220)}`,
        at,
        source: 'respondent',
      });
    expect(JSON.stringify(cawi).length).toBeGreaterThan(512 * 1024);
    const synced = await api().post(`/api/v1/public/s/${token}/sync`).send(cawi);
    expect(synced.status, JSON.stringify(synced.body).slice(0, 500)).toBe(200);
    const done = await api()
      .post(`/api/v1/public/s/${token}/submit`)
      .send({ ...f.cawiSubmit!(browser), seq: cawi.ops.length });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
  });
});

describe.skipIf(!configured)('SQL Server: the ceiling per address over all routes', () => {
  let t: MssqlTestApp;
  beforeAll(async () => {
    process.env.RATE_LIMIT_PER_IP_TOTAL = '20';
    resetConfigCache();
    t = await bootstrap();
  });
  afterAll(async () => {
    await t?.close();
    process.env.RATE_LIMIT_PER_IP_TOTAL = '0';
    resetConfigCache();
  });

  it('answers 429 past it, before reading the body, and leaves /health and others alone', async () => {
    const from = (ip: string) => ({ 'x-forwarded-for': ip });
    const api = () => request(t.app.getHttpServer());
    for (let i = 0; i < 20; i++)
      expect((await api().get('/api/v1/auth/me').set(from('198.51.100.7'))).status).toBe(401);
    const refused = await api()
      .post('/api/v1/interviews/sync')
      .set(from('198.51.100.7'))
      .set('content-type', 'application/json')
      .send(nested(4 * MB));
    expect(refused.status).toBe(429);
    expect(refused.body.code).toBe('TOO_MANY_REQUESTS');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    // Unknown routes count too.
    expect((await api().get('/api/v1/nothing').set(from('198.51.100.7'))).status).toBe(429);
    expect((await api().get('/health').set(from('198.51.100.7'))).status).toBe(200);
    expect((await api().get('/api/v1/auth/me').set(from('198.51.100.8'))).status).toBe(401);
    // IPv6: one /64 is one address.
    for (let i = 0; i < 20; i++)
      await api()
        .get('/api/v1/auth/me')
        .set(from(`2001:db8:1:2::${i + 1}`));
    expect((await api().get('/api/v1/auth/me').set(from('2001:db8:1:2:ffff::9'))).status).toBe(429);
    expect((await api().get('/api/v1/auth/me').set(from('2001:db8:1:3::1'))).status).toBe(401);
  });
});
