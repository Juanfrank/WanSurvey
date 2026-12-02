import type { CompiledQuestionnaire } from '@wansurvey/logic';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { JobsService } from '../../src/jobs/jobs.service.js';
import { SweeperService } from '../../src/jobs/sweeper.service.js';
import type { CodeSigner } from '../../src/papi/omr/layout.js';
import { scanFormsPdf } from '../../src/papi/omr/pdf.js';
import { ScansService } from '../../src/papi/scans.service.js';
import { createQuestionnaire, newCase, ownerQuery } from './fixtures.js';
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
import { fillAndScan } from '../support/scan.js';

/** Scanned paper forms: printed with a code per page, read back, finished by hand. */
/** Scanned paper forms over HTTP on SQL Server (test/scans.test.ts). */
describe.skipIf(!configured)('SQL Server: scanned paper forms', () => {
  let t: MssqlTestApp;
  let admin: ReturnType<typeof ownerQuery>;
  let tenant: { id: string; slug: string };
  let project: string;
  let qid: string;
  let pm: Session;
  let clerk: Session;
  let other: Session;
  let clerkId: string;
  let otherId: string;
  const ids: Record<string, string> = {};

  beforeAll(async () => {
    t = await bootstrap();
    admin = ownerQuery(t.owner);
    tenant = await createTenant(t.owner);
    project = await createProject(t.owner, tenant.id);
    qid = await createQuestionnaire(t.owner, tenant.id, project, { publish: true });
    pm = await login(
      t,
      await createUser(t.owner, tenant.id, [{ role: 'project_manager' }]),
      tenant.slug,
    );
    const c = await createUser(t.owner, tenant.id, [{ role: 'interviewer', projectId: project }]);
    clerk = await login(t, c, tenant.slug);
    clerkId = c.id;
    const o = await createUser(t.owner, tenant.id, [{ role: 'interviewer', projectId: project }]);
    other = await login(t, o, tenant.slug);
    otherId = o.id;
    // The clerk holds the first cases (whoever uploads a form holds its case, M4).
    for (const ext of ['P001', 'P002', 'P004', 'P006', 'P007'])
      ids[ext] = await newCase(t.owner, tenant.id, project, {
        questionnaireId: qid,
        externalId: ext,
        sample: { city: 'Lima' },
        holder: clerkId,
      });
    for (const ext of ['P003', 'P005'])
      ids[ext] = await newCase(t.owner, tenant.id, project, {
        questionnaireId: qid,
        externalId: ext,
        sample: { city: 'Lima' },
        holder: otherId,
      });
  });
  afterAll(async () => {
    await t?.close();
  });

  const base = () => `/api/v1/projects/${project}/papi`;

  it('prints the forms, splits a PDF of two, reads the marks, and leaves the rest for the second round', async () => {
    const pdf = await pm.agent
      .get(`${base()}/scan-forms.pdf`)
      .query({ questionnaireId: qid, caseIds: `${ids.P001},${ids.P002}` })
      .buffer(true)
      .parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (c: Buffer) => parts.push(c));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      });
    expect(pdf.status).toBe(200);
    expect(pdf.headers['content-type']).toBe('application/pdf');
    expect(pdf.headers['x-form-count']).toBe('2');

    // The layout the reader will use.
    const [v] =
      await admin`select id, compiled from questionnaire_versions where questionnaire_id = ${qid}`;
    const compiled = v!.compiled as CompiledQuestionnaire;
    const layout = await t.app
      .get(ScansService)
      .layout(v!.id as string, compiled, compiled.questionnaire.defaultLanguage);
    const consent = layout.questions.find((q) => q.name === 'A1_CONSENT')!;
    const yes = consent.bubbles.find((b) => b.code === 1)!;
    const no = consent.bubbles.find((b) => b.code === 2)!;
    const sex = layout.questions.find((q) => q.name === 'A3_SEX');
    // P001 accepts (and has two marks on sex, if it is on paper); P002 refuses, which ends it.
    const marks = [yes, { ...no, page: no.page + layout.pages }];
    if (sex) marks.push(sex.bubbles[0]!, sex.bubbles[1]!);
    // The scanner took the pages in a different order.
    const order = Array.from({ length: layout.pages * 2 }, (_, i) => i).reverse();
    const scan = await fillAndScan(pdf.body as Buffer, marks, { order });

    const notPdf = await clerk.agent
      .post(`${base()}/scans`)
      .set('x-csrf-token', clerk.csrf)
      .attach('files', Buffer.from('hello'), 'x.pdf');
    expect(notPdf.status).toBe(422);
    const up = await clerk.agent
      .post(`${base()}/scans`)
      .set('x-csrf-token', clerk.csrf)
      .attach('files', scan, 'lote-1.pdf');
    expect(up.status, JSON.stringify(up.body)).toBe(202);

    await t.app.get(JobsService).drain();
    const list = await clerk.agent.get(`${base()}/scans`).expect(200);
    const batch = list.body[0];
    expect(batch).toMatchObject({
      fileName: 'lote-1.pdf',
      status: 'done',
      pages: layout.pages * 2,
    });
    expect(batch.unreadPages).toEqual([]);
    const byCase = Object.fromEntries(
      batch.forms.map((f: { externalId: string }) => [f.externalId, f]),
    );
    // P002 refused: complete, nothing to check, submitted at once.
    expect(byCase.P002).toMatchObject({ status: 'done', pagesExpected: layout.pages });
    const [c2] = await admin`select status, disposition from cases where id = ${ids.P002!}`;
    expect(c2).toMatchObject({ status: 'finalised', disposition: 'REFUSAL' });
    // P001 goes on: handwritten answers (age) and, if printed, the doubly marked sex.
    expect(byCase.P001.status).toBe('review');
    const issues = byCase.P001.issues as { name: string; kind: string }[];
    expect(issues).toEqual(expect.arrayContaining([{ name: 'A2_AGE', kind: 'manual' }]));
    if (sex) expect(issues.find((i) => i.name === 'A3_SEX')?.kind).toMatch(/multiple|manual/);
    const [ans] = await admin`select answers from interviews where id = ${byCase.P001.interviewId}`;
    expect(ans!.answers).toMatchObject({ A1_CONSENT: 1 });

    // The second round: the clerk takes the form; its interview tells where each question is.
    const claimed = await clerk.agent
      .post(`${base()}/scans/forms/${byCase.P001.id}/claim`)
      .set('x-csrf-token', clerk.csrf)
      .expect(200);
    const info = await clerk.agent.get(`/api/v1/interviews/${claimed.body.interviewId}/scan`);
    expect(info.status, JSON.stringify(info.body)).toBe(200);
    const age = info.body.questions.A2_AGE;
    expect(age).toMatchObject({ reading: 'manual', issue: { kind: 'manual' } });
    expect(age.areas[0].w).toBeGreaterThan(0.5);
    const img = await clerk.agent.get(`${base()}/scans/pages/${age.areas[0].pageId}`);
    expect(img.status).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    // The interview opens for the clerk like any keyed form.
    await clerk.agent.get(`/api/v1/interviews/${claimed.body.interviewId}`).expect(200);
  }, 120_000);
  /** Machine-readable forms of these cases, printed (signed or not) and "scanned". */
  async function scanned(cases: string[], sign?: CodeSigner, versionId?: string) {
    const [v] =
      await admin`select id, compiled from questionnaire_versions where questionnaire_id = ${qid}`;
    const compiled = v!.compiled as CompiledQuestionnaire;
    const lang = compiled.questionnaire.defaultLanguage;
    const layout = await t.app.get(ScansService).layout(v!.id as string, compiled, lang);
    const pdf = await scanFormsPdf(
      layout,
      {
        title: 'Forms',
        versionId: versionId ?? (v!.id as string),
        lang,
        instructions: 'Fill the circles.',
        pageOf: (n, of) => `${n}/${of}`,
        ...(sign ? { sign } : {}),
      },
      cases.map((ext) => ({ caseId: ids[ext]!, externalId: ext })),
    );
    return { scan: await fillAndScan(pdf, []), pages: layout.pages };
  }
  const uploadAs = async (s: Session, file: Buffer, name: string) => {
    const up = await s.agent
      .post(`${base()}/scans`)
      .set('x-csrf-token', s.csrf)
      .attach('files', file, name);
    expect(up.status, JSON.stringify(up.body)).toBe(202);
    await t.app.get(JobsService).drain();
    return up.body.batches[0] as string;
  };
  type Listed = {
    id: string;
    fileName: string;
    forms: { id: string; externalId: string }[];
    unreadPages: { pageNo: number; problem: string }[];
  };

  it('reads only signed forms of cases the uploader holds, and shows keyers only theirs (M4)', async () => {
    const sign = t.app.get(ScansService).sign;
    const forged: CodeSigner = () => 'A'.repeat(16);
    const parts = [
      // Someone else's case, with a good code: not the clerk's to read.
      await scanned(['P003'], sign),
      // The clerk's own case on a form printed before codes were signed: still read.
      await scanned(['P004']),
      // Someone else's case on an unsigned (edited) code: refused.
      await scanned(['P005']),
      // A code whose signature is wrong: refused, whoever's case it names.
      await scanned(['P006'], forged),
      // A version that is not one of this project's: refused.
      await scanned(['P007'], sign, '00000000-0000-4000-8000-0000000000ff'),
    ];
    const { PDFDocument } = await import('pdf-lib');
    const all = await PDFDocument.create();
    for (const p of parts) {
      const doc = await PDFDocument.load(p.scan);
      for (const pg of await all.copyPages(doc, doc.getPageIndices())) all.addPage(pg);
    }
    const batchId = await uploadAs(clerk, Buffer.from(await all.save()), 'lote-2.pdf');
    const n = parts[0]!.pages;

    const mine = (await clerk.agent.get(`${base()}/scans`).expect(200)).body as Listed[];
    const b = mine.find((x) => x.id === batchId)!;
    expect(b.forms.map((f) => f.externalId)).toEqual(['P004']);
    const problems = (from: number) =>
      b.unreadPages.filter((p) => p.pageNo > from * n && p.pageNo <= (from + 1) * n);
    expect(problems(0).map((p) => p.problem)).toEqual(Array(n).fill('not_held'));
    expect(problems(2).map((p) => p.problem)).toEqual(Array(n).fill('bad_code'));
    expect(problems(3).map((p) => p.problem)).toEqual(Array(n).fill('bad_code'));
    expect(problems(4).map((p) => p.problem)).toEqual(Array(n).fill('unknown_version'));
    // No interview was made on the cases the clerk does not hold.
    const made =
      await admin`select case_id from interviews where case_id in (${ids.P003!}, ${ids.P005!}, ${ids.P006!}, ${ids.P007!})`;
    expect(made).toEqual([]);

    // Another interviewer sees none of it: no batch, no page, no claim.
    const theirs = (await other.agent.get(`${base()}/scans`).expect(200)).body as Listed[];
    expect(theirs.some((x) => x.id === batchId)).toBe(false);
    expect(theirs.flatMap((x) => x.forms)).toEqual([]);
    const [page] =
      await admin`select p.id from papi_scan_pages p join papi_scan_forms f on f.id = p.form_id
        where f.case_id = ${ids.P004!}`;
    const [stray] =
      await admin`select id from papi_scan_pages where batch_id = ${batchId} and form_id is null`;
    for (const id of [page!.id, stray!.id])
      expect((await other.agent.get(`${base()}/scans/pages/${id}`)).status).toBe(404);
    expect((await clerk.agent.get(`${base()}/scans/pages/${page!.id}`)).status).toBe(200);
    expect((await clerk.agent.get(`${base()}/scans/pages/${stray!.id}`)).status).toBe(200);
    expect((await pm.agent.get(`${base()}/scans/pages/${stray!.id}`)).status).toBe(200);
    const form = b.forms[0]!;
    const claim = await other.agent
      .post(`${base()}/scans/forms/${form.id}/claim`)
      .set('x-csrf-token', other.csrf);
    expect(claim.status).toBe(404);
    const [held] = await admin`select assigned_to from cases where id = ${ids.P004!}`;
    expect(String(held!.assigned_to).toLowerCase()).toBe(clerkId);

    // Whoever may see every case reads any signed form; the case's holder then sees that form
    // (not the rest of the batch).
    const pmBatch = await uploadAs(pm, (await scanned(['P003'], sign)).scan, 'lote-3.pdf');
    const pmList = (await pm.agent.get(`${base()}/scans`).expect(200)).body as Listed[];
    expect(pmList.find((x) => x.id === pmBatch)!.forms.map((f) => f.externalId)).toEqual(['P003']);
    expect(pmList.some((x) => x.id === batchId)).toBe(true);
    const holder = (await other.agent.get(`${base()}/scans`).expect(200)).body as Listed[];
    expect(holder.map((x) => x.id)).toEqual([pmBatch]);
    expect(holder[0]!.unreadPages).toEqual([]);
  }, 180_000);

  it('a batch that cannot be read keeps no PDF, and unread pages expire', async () => {
    const failed = await uploadAs(clerk, Buffer.from('%PDF-1.4 not really'), 'broken.pdf');
    const [f] = await admin`select status, pdf from papi_scan_batches where id = ${failed}`;
    expect(f).toMatchObject({ status: 'failed', pdf: null });

    const unread = async () =>
      (
        await admin`select count(*) as n from papi_scan_pages where form_id is null and tenant_id = ${tenant.id}`
      )[0]!.n as number;
    const read = async () =>
      (
        await admin`select count(*) as n from papi_scan_pages where form_id is not null and tenant_id = ${tenant.id}`
      )[0]!.n as number;
    expect(await unread()).toBeGreaterThan(0);
    const before = await read();
    // Recent batches keep their unread pages; a month later they are gone, read ones stay.
    await t.app.get(SweeperService).sweep();
    expect(await unread()).toBeGreaterThan(0);
    await admin`update papi_scan_batches set finished_at = dateadd(day, -31, sysdatetimeoffset())
      where tenant_id = ${tenant.id}`;
    await t.app.get(SweeperService).sweep();
    expect(await unread()).toBe(0);
    expect(await read()).toBe(before);
  }, 60_000);
});
