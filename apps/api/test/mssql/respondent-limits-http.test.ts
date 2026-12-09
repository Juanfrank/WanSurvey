import { createInterview, type CompiledQuestionnaire } from '@wansurvey/logic';
import { MAX_TEXT_ANSWER } from '@wansurvey/schema';
import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RESPONDENT_MAX_STORED } from '../../src/cawi/cawi-respondents.service.js';
import { resetConfigCache } from '../../src/config.js';
import {
  RESPONDENT_MAX_OPS,
  RESPONDENT_MAX_PAYLOAD_BYTES,
  RESPONDENT_MAX_STATE_BYTES,
} from '../../src/interviews/schemas.js';
import { createQuestionnaire, put } from './fixtures.js';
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

const definition = {
  id: 'LIM',
  title: { es: 'Límites' },
  defaultLanguage: 'es',
  languages: ['es'],
  sections: [
    {
      id: 'S',
      title: { es: 'S' },
      items: [
        { kind: 'question', id: 'AGE', name: 'AGE', type: 'numeric', text: { es: '¿Edad?' } },
        { kind: 'question', id: 'NOTE', name: 'NOTE', type: 'text', text: { es: '¿Algo más?' } },
      ],
    },
  ],
};
const DAILY = 3;
const at = () => new Date().toISOString();

/**
 * What an anonymous respondent can make the server keep (L3), over HTTP on SQL Server: bounded
 * syncs, a quota per interview, and a daily allowance of starts per open link; a normal
 * respondent still starts, saves and sends.
 */
describe.skipIf(!configured)('SQL Server: limits of the respondent routes', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  const projects: string[] = [];
  const questionnaires: string[] = [];
  const slugs: string[] = [];
  let pm: Session;

  beforeAll(async () => {
    process.env.OPEN_LINK_DAILY_STARTS = String(DAILY);
    process.env.PUBLIC_URL = 'http://survey.test';
    resetConfigCache();
    t = await bootstrap();
    tenant = await createTenant(t.owner);
    for (let i = 0; i < 3; i++) {
      const p = await createProject(t.owner, tenant.id);
      projects.push(p);
      questionnaires.push(
        await createQuestionnaire(t.owner, tenant.id, p, { definition, publish: true }),
      );
    }
    pm = await login(
      t,
      await createUser(
        t.owner,
        tenant.id,
        projects.map((projectId) => ({ role: 'project_manager', projectId })),
      ),
      tenant.slug,
    );
    for (let i = 0; i < 3; i++) {
      const link = await put(pm, `/projects/${projects[i]}/open-link`, {
        active: true,
        questionnaireId: questionnaires[i],
      });
      expect(link.status, JSON.stringify(link.body)).toBe(200);
      slugs.push(link.body.link.slug as string);
    }
  });
  afterAll(async () => {
    delete process.env.OPEN_LINK_DAILY_STARTS;
    delete process.env.PUBLIC_URL;
    resetConfigCache();
    await t?.close();
  });

  const api = () => request(t.app.getHttpServer());
  const slugOf = (i: number) => slugs[i]!;

  /** Starts an anonymous interview on project `i`'s open link and opens it on `device`. */
  async function open(i: number, device: string) {
    const start = await api().post(`/api/v1/public/o/${slugOf(i)}/start`);
    expect(start.status, JSON.stringify(start.body)).toBe(200);
    const token = start.body.token as string;
    const got = await api().get(`/api/v1/public/s/${token}?device=${device}`);
    expect(got.status, JSON.stringify(got.body)).toBe(200);
    return {
      token,
      id: got.body.interview.id as string,
      compiled: got.body.compiled as CompiledQuestionnaire,
      startedAt: got.body.interview.startedAt as string,
    };
  }
  const answer = (seq: number, variable: string, newValue: unknown) => ({
    seq,
    kind: 'answer' as const,
    variable,
    oldValue: null,
    newValue,
    at: at(),
    source: 'respondent' as const,
  });

  it('a respondent starts, saves and sends as before', async () => {
    const o = await open(0, 'limits-browser-1');
    const s = createInterview(o.compiled, {
      mode: 'CAWI',
      language: 'es',
      seed: o.id,
      now: () => new Date(o.startedAt),
      context: { case: {} },
    });
    s.setAnswer('AGE', 33, 'respondent');
    s.next();
    s.setAnswer('NOTE', 'x'.repeat(MAX_TEXT_ANSWER), 'respondent');
    s.next();
    const ops = s.drainEvents().map((e, i) => ({
      ...answer(i + 1, e.key, e.newValue),
      oldValue: e.oldValue,
      source: e.source,
    }));
    const paradata = [
      {
        seq: ops.length + 1,
        kind: 'paradata',
        type: 'enter_question',
        at: at(),
        payload: { key: 'AGE' },
      },
    ];
    const synced = await api()
      .post(`/api/v1/public/s/${o.token}/sync`)
      .send({ deviceId: 'limits-browser-1', ops: [...ops, ...paradata], state: s.state() });
    expect(synced.status, JSON.stringify(synced.body)).toBe(200);
    expect(synced.body.acks).toEqual({ [o.id]: ops.length + 1 });
    const done = await api()
      .post(`/api/v1/public/s/${o.token}/submit`)
      .send({ deviceId: 'limits-browser-1', seq: ops.length + 1, path: s.pathKeys() });
    expect(done.status, JSON.stringify(done.body)).toBe(200);
  });

  it('refuses syncs and submissions over their bounds, writing nothing', async () => {
    const o = await open(0, 'limits-browser-2');
    const sync = (body: Record<string, unknown>) =>
      api()
        .post(`/api/v1/public/s/${o.token}/sync`)
        .send({ deviceId: 'limits-browser-2', ops: [], ...body });
    const tooMany = Array.from({ length: RESPONDENT_MAX_OPS + 1 }, (_, i) =>
      answer(i + 1, 'AGE', i),
    );
    const refusals = [
      await sync({ ops: tooMany }),
      await sync({ ops: [answer(1, 'NOTE', 'x'.repeat(MAX_TEXT_ANSWER + 1))] }),
      await sync({
        ops: [
          {
            seq: 1,
            kind: 'paradata',
            type: 'enter_question',
            at: at(),
            payload: { key: 'k'.repeat(RESPONDENT_MAX_PAYLOAD_BYTES) },
          },
        ],
      }),
      await sync({ state: { answers: { NOTE: 'x'.repeat(RESPONDENT_MAX_STATE_BYTES) } } }),
      await api()
        .post(`/api/v1/public/s/${o.token}/submit`)
        .send({ deviceId: 'limits-browser-2', seq: 0, path: ['k'.repeat(201)] }),
    ];
    for (const r of refusals) expect(r.status, JSON.stringify(r.body)).toBe(400);
    // The most a sync takes still goes in.
    const most = Array.from({ length: RESPONDENT_MAX_OPS }, (_, i) => answer(i + 1, 'AGE', i));
    const ok = await sync({ ops: most });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.acks).toEqual({ [o.id]: RESPONDENT_MAX_OPS });
  });

  it('refuses a sync that would make one interview keep more than its quota', async () => {
    const o = await open(0, 'limits-browser-3');
    const big = 'x'.repeat(MAX_TEXT_ANSWER);
    const n = Math.floor((RESPONDENT_MAX_STORED * 0.75) / MAX_TEXT_ANSWER);
    const batch = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => answer(from + i, 'NOTE', big));
    const first = await api()
      .post(`/api/v1/public/s/${o.token}/sync`)
      .send({ deviceId: 'limits-browser-3', ops: batch(1, n) });
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(first.body.acks).toEqual({ [o.id]: n });
    // A repeat of what is kept is not counted again.
    const repeat = await api()
      .post(`/api/v1/public/s/${o.token}/sync`)
      .send({ deviceId: 'limits-browser-3', ops: batch(1, n) });
    expect(repeat.status, JSON.stringify(repeat.body)).toBe(200);
    // Half as much again is over the quota: refused, and nothing of it is written.
    const over = await api()
      .post(`/api/v1/public/s/${o.token}/sync`)
      .send({ deviceId: 'limits-browser-3', ops: batch(n + 1, Math.ceil(n / 2)) });
    expect(over.status, JSON.stringify(over.body)).toBe(413);
    expect(over.body.code).toBe('RESPONDENT_QUOTA');
    const res = await sql<{ n: number }>`
      SELECT COUNT(*) AS n FROM interview_answer_events WHERE interview_id = ${o.id}`.execute(
      t.owner,
    );
    expect(res.rows[0]!.n).toBe(n);
  });

  it('an open link starts so many interviews a day, then says it takes no more', async () => {
    const slug = slugOf(1);
    for (let i = 0; i < DAILY; i++)
      expect((await api().post(`/api/v1/public/o/${slug}/start`)).status).toBe(200);
    const full = await api().post(`/api/v1/public/o/${slug}/start`);
    expect(full.status, JSON.stringify(full.body)).toBe(429);
    expect(full.body.code).toBe('OPEN_LINK_LIMIT');
    const res = await sql<{ n: number }>`
      SELECT COUNT(*) AS n FROM invitations WHERE project_id = ${projects[1]}`.execute(t.owner);
    expect(res.rows[0]!.n).toBe(DAILY);
    // Another link has its own allowance.
    expect((await api().post(`/api/v1/public/o/${slugOf(2)}/start`)).status).toBe(200);
  });
});
