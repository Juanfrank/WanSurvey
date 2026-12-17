import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ANALYSIS_REPO, type AnalysisRepo } from '../../src/analysis/analysis-repo.js';
import { ANALYSIS_CACHE_TTL_MS } from '../../src/analysis/analysis.service.js';
import { DatasetService } from '../../src/analysis/dataset.service.js';
import { SAMPLE_REPO, type SampleRepo } from '../../src/sampling/sampling-repo.js';
import { createQuestionnaire, get, patch, post } from './fixtures.js';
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

const both = (es: string, en: string) => ({ es, en });
const definition = {
  id: 'LIMITS',
  title: both('Límites', 'Limits'),
  defaultLanguage: 'es',
  languages: ['es', 'en'],
  sections: [
    {
      id: 'S',
      title: both('S', 'S'),
      items: [
        { kind: 'question', id: 'AGE', name: 'AGE', type: 'numeric', text: both('Edad', 'Age') },
        {
          kind: 'question',
          id: 'WORK',
          name: 'WORK',
          type: 'single',
          text: both('¿Trabaja?', 'Works?'),
          options: [
            { code: 1, label: both('Sí', 'Yes') },
            { code: 2, label: both('No', 'No') },
          ],
        },
        {
          kind: 'question',
          id: 'ZONE',
          name: 'ZONE',
          type: 'single',
          text: both('Zona', 'Zone'),
          options: [
            { code: 1, label: both('Urbana', 'Urban') },
            { code: 2, label: both('Rural', 'Rural') },
          ],
        },
      ],
    },
  ],
};

/**
 * The analysis cache and its limits over HTTP (L4): the data read in pages gives the same
 * results, made-up label languages read nothing again, concurrent views share one read, and
 * the heavy routes and the public share link answer 429 past their limits.
 */
describe.skipIf(!configured)('SQL Server: analysis memory and limits', () => {
  let t: MssqlTestApp;
  let tenant: { id: string; slug: string };
  let project: string;
  let qid: string;
  let pm: Session;
  let token: string;
  let datasets: DatasetService;
  /** Public share requests made so far from this test's IP (10 a minute). */
  let shareCalls = 0;
  const anon = () => request(t.app.getHttpServer());
  const share = (query = '') => {
    shareCalls++;
    return anon().get(`/api/v1/public/share/${token}${query}`);
  };

  beforeAll(async () => {
    t = await bootstrap();
    datasets = t.app.get(DatasetService);
    tenant = await createTenant(t.owner);
    project = await createProject(t.owner, tenant.id);
    qid = await createQuestionnaire(t.owner, tenant.id, project, { definition, publish: true });
    const interviewer = await createUser(t.owner, tenant.id, [
      { role: 'interviewer', projectId: project },
    ]);
    pm = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'project_manager', projectId: project }]),
      tenant.slug,
    );
    const v = (
      (await sql`SELECT id FROM questionnaire_versions WHERE questionnaire_id = ${qid}`.execute(
        t.owner,
      )) as { rows: { id: string }[] }
    ).rows[0]!;
    // 23 completes; groups of three share one submission time, so pages split between equal
    // times (the id breaks the tie) as well as between distinct ones.
    const instant = (d: Date) => sql`CAST(${d.toISOString()} AS datetimeoffset(3))`;
    for (let n = 0; n < 23; n++) {
      const at = new Date(Date.UTC(2026, 10, 1 + Math.floor(n / 3), 12, 0, 0, 250));
      const answers = { AGE: 20 + n, WORK: (n % 2) + 1, ZONE: (n % 3 === 0 ? 2 : 1) as number };
      await sql`INSERT INTO interviews (id, tenant_id, project_id, case_id, questionnaire_version_id,
          mode, interviewer_id, status, disposition, language, device_id, answers, flags,
          entry_pass, started_at, submitted_at, active_ms)
        VALUES (${randomUUID()}, ${tenant.id}, ${project}, NULL, ${v.id}, ${n % 2 ? 'CAPI' : 'CATI'},
          ${interviewer.id}, ${n % 4 === 0 ? 'approved' : 'submitted'}, 'COMPLETE', 'es', 'd1',
          ${JSON.stringify(answers)}, '{}', 1, ${instant(new Date(at.getTime() - 300_000))},
          ${instant(at)}, ${300_000 + n * 1000})`.execute(t.owner);
    }
    const link = await post(pm, `/projects/${project}/share-links`, { days: 7 });
    expect(link.status, JSON.stringify(link.body)).toBe(201);
    token = (link.body.url as string).split('/share/')[1]!;
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await t?.close();
  });

  /** A new data stamp, so the next request reads the data again. */
  const touch = () =>
    sql`UPDATE interviews SET updated_at = SYSDATETIMEOFFSET() WHERE project_id = ${project}`.execute(
      t.owner,
    );
  const strip = (b: Record<string, unknown>) => ({ ...b, generatedAt: undefined });

  it('reads the same interviews in pages as in one query, and gives the same results', async () => {
    const repo = t.app.get<AnalysisRepo>(ANALYSIS_REPO);
    const read = (page: number) =>
      repo.inTenant(tenant.id, async (tx) => {
        const src = await datasets.source(tx, project, {});
        const whole = await tx.readInterviews(project, src, {}, { completesOnly: true }, null);
        datasets.loadPage = page;
        try {
          return {
            whole: whole.interviews,
            paged: await datasets.load(tx, project, {}, { completesOnly: true }),
          };
        } finally {
          datasets.loadPage = 1000;
        }
      });
    const { whole, paged } = await read(4);
    expect(whole).toHaveLength(23);
    expect(paged.interviews).toEqual(whole);
    expect((await read(23)).paged.interviews).toEqual(whole);

    const views = async () => ({
      top: (await get(pm, `/projects/${project}/topline`)).body,
      x: (await get(pm, `/projects/${project}/crosstab?row=WORK&col=ZONE`)).body,
      sum: strip((await get(pm, `/projects/${project}/summary?mode=CAPI`)).body),
    });
    const once = await views();
    expect(once.top.n).toBe(23);
    await touch();
    datasets.loadPage = 2;
    try {
      expect(await views()).toEqual(once);
    } finally {
      datasets.loadPage = 1000;
    }
  });

  it('serves a share link in any language without reading the data again', async () => {
    await touch();
    const loads = vi.spyOn(datasets, 'load');
    const first = await share();
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    expect(loads).toHaveBeenCalledTimes(1);
    for (const lang of ['aa', 'ab', 'zz-ZZ']) {
      const s = await share(`?lang=${lang}`);
      expect(s.status, JSON.stringify(s.body)).toBe(200);
      // A language the questionnaire lacks reads as its default one.
      expect(s.body.items).toEqual(first.body.items);
    }
    const en = await share('?lang=en');
    expect(en.status).toBe(200);
    const work = (b: { items: { name: string; label?: string; rows: { label: string }[] }[] }) =>
      b.items.find((i) => i.name === 'WORK')!.rows.map((r) => r.label);
    expect(work(first.body)).toEqual(['Sí', 'No']);
    expect(work(en.body)).toEqual(['Yes', 'No']);
    expect(loads).toHaveBeenCalledTimes(1);
    loads.mockRestore();
  });

  it('shares one read among concurrent requests for the same data', async () => {
    await touch();
    const loads = vi.spyOn(datasets, 'load');
    const all = await Promise.all(
      ['', '?lang=en', '?lang=xx', '?where=ZONE:2', ''].map((q) =>
        get(pm, `/projects/${project}/topline${q}`),
      ),
    );
    expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200, 200]);
    expect(all[3]!.body.n).toBe(8);
    expect(loads).toHaveBeenCalledTimes(1);
    loads.mockRestore();
  });

  it('reads the data again when the weights or the time zone change, or after a while', async () => {
    // A session of its own: the limits test counts the other one's requests.
    const me = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'project_manager', projectId: project }]),
      tenant.slug,
    );
    const topline = async () =>
      expect((await get(me, `/projects/${project}/topline`)).status).toBe(200);
    await touch();
    const loads = vi.spyOn(datasets, 'load');
    try {
      await topline();
      await topline();
      expect(loads).toHaveBeenCalledTimes(1);
      // The days of the date filters follow the project's time zone.
      const tz = await patch(me, `/projects/${project}`, { timezone: 'America/Bogota' });
      expect(tz.status, JSON.stringify(tz.body)).toBe(200);
      await topline();
      expect(loads).toHaveBeenCalledTimes(2);
      // Sampling weighs the units again: their cases' weights change, the interviews do not.
      const sample = t.app.get<SampleRepo>(SAMPLE_REPO);
      await sample.inTenant(tenant.id, (s) => s.reweigh(project, [randomUUID()], 0.5, 2));
      await topline();
      expect(loads).toHaveBeenCalledTimes(3);
      await topline();
      expect(loads).toHaveBeenCalledTimes(3);
      // Nothing changed, but the data kept is old: what the stamp cannot see is read again too.
      const later = Date.now() + ANALYSIS_CACHE_TTL_MS + 1000;
      vi.spyOn(Date, 'now').mockReturnValue(later);
      await topline();
      expect(loads).toHaveBeenCalledTimes(4);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it('limits toplines, crosstabs and summaries to 30 a minute per session', async () => {
    const viewer = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'client_viewer', projectId: project }]),
      tenant.slug,
    );
    for (const path of ['topline', 'crosstab?row=WORK&col=ZONE', 'summary']) {
      for (let i = 0; i < 30; i++) {
        const r = await get(viewer, `/projects/${project}/${path}`);
        expect(r.status, `${path} #${i + 1}: ${JSON.stringify(r.body)}`).toBe(200);
      }
      expect((await get(viewer, `/projects/${project}/${path}`)).status).toBe(429);
    }
    // Another session (another user) is counted on its own.
    expect((await get(pm, `/projects/${project}/topline`)).status).toBe(200);
  });

  it('limits the public share link to 10 a minute per address and link, 60 over all links', async () => {
    while (shareCalls < 10) expect((await share()).status).toBe(200);
    expect((await share()).status).toBe(429);
    expect((await share('?lang=en')).status).toBe(429);
    // Another link from the same address has its own 10.
    const other = await post(pm, `/projects/${project}/share-links`, { days: 7 });
    const second = (other.body.url as string).split('/share/')[1]!;
    expect((await anon().get(`/api/v1/public/share/${second}`)).status).toBe(200);
    // Made-up tokens each count on their own link, but all together on the address: 60.
    let notFound = 0;
    let status = 404;
    while (status === 404 && notFound < 60) {
      status = (await anon().get(`/api/v1/public/share/${randomUUID()}x`)).status;
      if (status === 404) notFound++;
    }
    expect(status).toBe(429);
    // 11 views above were let through (and counted), so fewer than 50 made-up ones are.
    expect(notFound).toBeLessThanOrEqual(49);
    expect(notFound).toBeGreaterThan(30);
  });

  it('shows by default the questionnaire with the latest interview, not the newest published', async () => {
    // A second questionnaire, published after the first and with no interview yet.
    const empty = await createQuestionnaire(t.owner, tenant.id, project, {
      definition,
      publish: true,
    });
    await touch();
    const list = await get(pm, `/projects/${project}/data/questionnaires`);
    expect(list.status).toBe(200);
    expect((list.body as { id: string }[]).map((q) => q.id)).toEqual([qid, empty]);
    const top = await get(pm, `/projects/${project}/topline`);
    expect(top.body.n).toBe(23);
  });
});
