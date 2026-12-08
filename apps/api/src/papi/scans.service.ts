import { Inject, Injectable, Logger, NotFoundException, type OnModuleInit } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { keysOf } from '../common/keys.js';
import { readFile } from 'node:fs/promises';
import {
  createInterview,
  type CompiledQuestionnaire,
  type InterviewSession,
} from '@wansurvey/logic';
import { must, pickText, type AnswerValue, type SpecialKind } from '@wansurvey/schema';
import { uuidv7 } from 'uuidv7';
import { AuditService } from '../audit/audit.service.js';
import { CasesService } from '../cases/cases.service.js';
import { can, type AuthContext } from '../common/auth-context.js';
import { CONFIG, type AppConfig } from '../config.js';
import { isUuid } from '../db/common.js';
import type { CaseFull } from '../interviews/interviews-repo.js';
import { fieldedIn, InterviewsService, type Writer } from '../interviews/interviews.service.js';
import { heartbeat, LostClaim } from '../jobs/claims.js';
import { JobsService } from '../jobs/jobs.service.js';
import { closedCode } from '../questionnaires/state.js';
import { interpret, type IssueKind } from './omr/interpret.js';
import {
  layoutForm,
  PAGE,
  parsePageCode,
  type CodeSigner,
  type Bubble,
  type FormLayout,
  type LayoutWords,
  type Measure,
} from './omr/layout.js';
import { measurer, scanFormsPdf } from './omr/pdf.js';
import { fill, findCode, locate, scanPages, type Affine } from './omr/read.js';
import { PAPI_REPO, type BatchView, type PapiRepo, type PapiTx } from './papi-repo.js';
import { PapiService, type FormsQuery } from './papi.service.js';
import type { z } from 'zod';

const JOB = 'papi.scan';

/** The words printed on forms, by the form's language (Spanish unless English). */
function wordsFor(lang: string, compiled: CompiledQuestionnaire) {
  const es = !lang.startsWith('en');
  const label = (k: SpecialKind, fallback: string) => {
    const l = compiled.questionnaire.settings.specialCodes[k].label;
    return pickText(l, lang, compiled.questionnaire.defaultLanguage) ?? fallback;
  };
  const words: LayoutWords = {
    markAll: es ? 'Marque todas las que correspondan' : 'Mark all that apply',
    writeHere: es ? 'escriba aquí' : 'write here',
    continued: es ? 'continúa' : 'continued',
    special: {
      DK: label('DK', es ? 'No sabe' : "Don't know"),
      RF: label('RF', es ? 'No responde' : 'Refused'),
      NA: label('NA', es ? 'No aplica' : 'Not applicable'),
    },
  };
  return {
    words,
    instructions: es
      ? 'Rellene completamente el círculo de cada respuesta con bolígrafo oscuro. No marque fuera de los círculos.'
      : 'Fill in the circle of each answer completely with a dark pen. Do not mark outside the circles.',
    pageOf: (n: number, of: number) => (es ? `Página ${n} de ${of}` : `Page ${n} of ${of}`),
  };
}

/** A page as read: kept while the batch is read, without its image. */
interface ScannedPage {
  id: string;
  n: number;
  code: ReturnType<typeof parsePageCode>;
  /** Its code carries a valid signature (false for codes printed before signing). */
  signed: boolean;
  t: Affine | null;
  problem: string | null;
  /** How much each of its bubbles is inked. */
  fills: Map<Bubble, number>;
}

export interface ScanIssue {
  name: string;
  kind: IssueKind;
  detail?: string;
}

/**
 * Machine-readable paper forms: printed with exact positions and a code on each page, then
 * scanned in batches. Each PDF may hold many forms; pages are grouped by the case in their code,
 * the marks read, the questionnaire's rules applied, and what cannot be read (handwriting,
 * conflicting or faint marks, missing pages) left for a second round in the keying screen.
 */
@Injectable()
export class ScansService implements OnModuleInit {
  private readonly logger = new Logger('Scans');
  private measure: Promise<Measure> | null = null;
  private layouts = new Map<string, FormLayout>();
  /** Signs page codes: derived from the server's key, used for nothing else. */
  private readonly codeKey: Buffer;

  constructor(
    @Inject(PAPI_REPO) private readonly repo: PapiRepo,
    private readonly cases: CasesService,
    private readonly runtime: InterviewsService,
    private readonly papi: PapiService,
    private readonly jobs: JobsService,
    private readonly audit: AuditService,
    @Inject(CONFIG) config: AppConfig,
  ) {
    // From the index root, not the encryption key: printed forms keep their codes when the
    // encryption key rotates (`FieldKeys`).
    this.codeKey = keysOf(config).derive('wansurvey-papi-code');
  }

  /** The signature printed in each page code (96 bits: forging one means guessing it). */
  readonly sign: CodeSigner = (text) =>
    createHmac('sha256', this.codeKey).update(text).digest().subarray(0, 12).toString('base64url');

  private signedBy(text: string, mac: string) {
    const want = Buffer.from(this.sign(text));
    const got = Buffer.from(mac);
    return want.length === got.length && timingSafeEqual(want, got);
  }

  onModuleInit() {
    this.jobs.register(JOB, (data) => this.process(String(data.tenantId), String(data.batchId)));
  }

  async layout(versionId: string, compiled: CompiledQuestionnaire, lang: string) {
    const key = `${versionId}|${lang}`;
    let l = this.layouts.get(key);
    if (!l) {
      this.measure ??= measurer();
      l = layoutForm(compiled, lang, wordsFor(lang, compiled).words, await this.measure);
      if (this.layouts.size > 50) this.layouts.clear();
      this.layouts.set(key, l);
    }
    return l;
  }

  /** The machine-readable forms of the chosen cases, as one PDF. */
  async formsPdf(tx: PapiTx, ctx: AuthContext, projectId: string, q: z.infer<typeof FormsQuery>) {
    const f = await this.papi.forms(tx, ctx, projectId, q);
    const v = {
      id: must(
        await tx.versionIdOf(f.questionnaire.id, f.version),
        `version ${f.version} of the questionnaire`,
      ),
    };
    const lang = f.compiled.questionnaire.defaultLanguage;
    const w = wordsFor(lang, f.compiled);
    const layout = await this.layout(v.id, f.compiled, lang);
    const pdf = await scanFormsPdf(
      layout,
      {
        title: f.questionnaire.name,
        versionId: v.id,
        lang,
        instructions: w.instructions,
        pageOf: w.pageOf,
        sign: this.sign,
      },
      f.cases.map((c) => ({ caseId: c.id, externalId: c.externalId })),
    );
    return { pdf: Buffer.from(pdf), name: f.questionnaire.name, count: f.cases.length };
  }

  /**
   * Stores uploaded PDFs and reads them in the background. The files wait on disk; each is
   * read into memory only while it is stored, so a request holds one PDF at a time.
   */
  async upload(
    ctx: AuthContext,
    projectId: string,
    files: { originalname: string; path: string }[],
  ) {
    const ids = await this.repo.inTenant(ctx.tenantId, async (tx) => {
      const out: string[] = [];
      for (const f of files)
        out.push(
          await tx.insertBatch({
            projectId,
            uploadedBy: ctx.userId,
            fileName: f.originalname.slice(0, 200),
            pdf: await readFile(f.path),
          }),
        );
      await tx.audit(
        this.audit.fromContext(ctx, {
          action: 'papi.scans_uploaded',
          targetType: 'project',
          targetId: projectId,
          details: { files: files.map((f) => f.originalname), batches: out },
        }),
      );
      return out;
    });
    // A batch not queued now (Redis away) is taken by the sweeper.
    for (const id of ids)
      await this.jobs.offer(JOB, { tenantId: ctx.tenantId, batchId: id }, { jobId: `scan-${id}` });
    return { batches: ids };
  }

  /**
   * Reads one uploaded PDF: splits it into forms, reads the marks and makes the interviews.
   * Page by page: each is drawn, its code found, the form aligned, its bubbles measured and
   * its image stored before the next is drawn, so memory holds one page whatever the PDF's
   * length. The forms are made at the end, from what was measured.
   */
  async process(tenantId: string, batchId: string) {
    // Taken once: a queued batch, or one whose worker was lost (its heartbeat stale).
    const batch = await this.repo.inTenant(tenantId, (tx) => tx.claimBatch(batchId));
    const pdf = batch?.pdf;
    if (!batch || !pdf) return;
    // This worker's claim: renewed every minute while the batch is read (a long batch is not
    // taken by another worker), and checked by every write, which lands only while it holds.
    const token = must(batch.claimToken, 'the claim of a batch just taken');
    const hb = heartbeat(`Scanned batch ${batchId}`, () =>
      this.repo.inTenant(tenantId, (tx) => tx.holdsBatch(batchId, token)),
    );
    try {
      await this.read(tenantId, batch, pdf, token, hb);
    } catch (e) {
      // Taken by another worker, whose work this one leaves alone (that one ends it).
      if (!(e instanceof LostClaim)) throw e;
      this.logger.warn(`${e.message}; this attempt stops`);
    } finally {
      hb.stop();
    }
  }

  private async read(
    tenantId: string,
    batch: BatchView,
    pdf: Buffer,
    token: string,
    hb: { check(): void },
  ) {
    const batchId = batch.id;
    batch.pdf = null;
    // The pages an earlier attempt stored are read again.
    await this.repo.inTenant(tenantId, (tx) => tx.clearPages(batchId, token));
    const found: ScannedPage[] = [];
    // The layouts of this batch's forms, by version and language (null: not a paper version
    // of this project); kept for the whole batch, as fills are keyed by their bubbles.
    const layouts = new Map<string, FormLayout | null>();
    try {
      let n = 0;
      for await (const img of scanPages(pdf)) {
        hb.check();
        n++;
        const raw = findCode(img);
        const code = raw ? parsePageCode(raw.text) : null;
        // A code with a wrong signature was not printed here: nothing on its page is read.
        const forged = !!code?.mac && !this.signedBy(code.text, code.mac);
        const t = raw && code && !forged ? locate(img, raw) : null;
        const fills = new Map<Bubble, number>();
        if (code && t) {
          const layout = await this.paperLayout(tenantId, batch.projectId, code, layouts);
          for (const q of layout?.questions ?? [])
            for (const b of q.bubbles) if (b.page === code.page) fills.set(b, fill(img, t, b));
        }
        const page: ScannedPage = {
          id: uuidv7(),
          n,
          code: forged ? null : code,
          signed: !!code?.mac && !forged,
          t,
          problem: !code ? 'no_code' : forged ? 'bad_code' : !t ? 'unaligned' : null,
          fills,
        };
        await this.repo.inTenant(tenantId, (tx) =>
          tx.insertPages(batchId, token, [
            {
              id: page.id,
              batchId,
              formId: null,
              pageNo: n,
              formPage: page.code?.page ?? null,
              problem: page.problem,
              transform: t,
              width: img.width,
              height: img.height,
              image: img.png,
            },
          ]),
        );
        found.push(page);
      }
    } catch (e) {
      if (e instanceof LostClaim) throw e;
      await this.repo.inTenant(tenantId, async (tx) => {
        await tx.clearPages(batchId, token);
        await tx.failBatch(
          batchId,
          token,
          e instanceof Error ? e.message.slice(0, 500) : 'unreadable',
        );
      });
      return;
    }
    await this.repo.inTenant(tenantId, async (tx) => {
      // First: the batch stays this worker's until the forms are made (a second worker never
      // makes the same interviews).
      await tx.fenceBatch(batchId, token);
      // The forms: pages grouped by case (and version), in page order.
      const groups = new Map<string, ScannedPage[]>();
      for (const f of found)
        if (f.code && f.t && !f.problem) {
          const k = `${f.code.caseId}|${f.code.versionId}|${f.code.lang}`;
          groups.set(k, [...(groups.get(k) ?? []), f]);
        }
      // Whoever uploaded reads forms of the cases they hold, or of any case if they may see
      // them all (as they could key them): never one of someone else's otherwise.
      const seesAll = batch.uploadedBy
        ? await tx.seesAllCases(batch.projectId, batch.uploadedBy)
        : false;
      const formOf = new Map<ScannedPage, string>();
      // The batch's cases are locked until it commits, all at once in id order (as every other
      // lock of several cases): another batch, or someone keying the same case, waits and then
      // sees the interview this one makes (I12).
      const locked = new Map(
        (
          await tx.lockCases(batch.projectId, [
            ...new Set([...groups.keys()].flatMap((k) => k.split('|', 1)).filter(isUuid)),
          ])
        ).map((c) => [c.id, c]),
      );
      for (const [key, pages] of groups) {
        const [caseId, versionId, lang] = key.split('|') as [string, string, string];
        const c = locked.get(caseId.toLowerCase()) ?? null;
        const holds = !!c && !!batch.uploadedBy && c.assignedTo === batch.uploadedBy;
        // Forms printed before codes were signed are trusted only from the case's holder,
        // who could key that case by hand anyway; anyone else needs a signed code.
        const unsigned = pages.some((p) => !p.signed);
        let problem: string | null =
          unsigned && !holds
            ? 'bad_code'
            : !c
              ? 'unknown_case'
              : !holds && !seesAll
                ? 'not_held'
                : null;
        // The version as CAPI takes it: published (not retired), of a questionnaire of the
        // project (the case's own, if it has one), open, and fielded on paper.
        const v = problem ? null : await tx.publishedVersion(batch.projectId, versionId);
        const layout = layouts.get(`${versionId}|${lang}`);
        // With no problem so far, the case is there (else it is 'unknown_case').
        if (!problem) {
          if (!c || !v || (c.questionnaireId && c.questionnaireId !== v.questionnaireId))
            problem = 'unknown_version';
          else if (closedCode(v.state) || !fieldedIn(v.compiled as CompiledQuestionnaire, 'PAPI'))
            problem = 'version_closed';
          else if (!layout) problem = 'unknown_version';
          else {
            const formId = await this.readForm(tx, batch, c, v, lang, layout, pages);
            for (const p of pages) formOf.set(p, formId);
            continue;
          }
        }
        for (const p of pages) p.problem = problem;
      }
      await tx.linkPages(
        found.map((f) => ({ id: f.id, formId: formOf.get(f) ?? null, problem: f.problem })),
      );
      if (!(await tx.finishBatch(batchId, token, found.length)))
        throw new LostClaim(`Scanned batch ${batchId}`);
    });
  }

  /** The layout of a page's form, when its version is one this project fields on paper. */
  private async paperLayout(
    tenantId: string,
    projectId: string,
    code: { versionId: string; lang: string },
    layouts: Map<string, FormLayout | null>,
  ) {
    const key = `${code.versionId}|${code.lang}`;
    if (!layouts.has(key)) {
      const v = await this.repo.inTenant(tenantId, (tx) =>
        tx.publishedVersion(projectId, code.versionId),
      );
      layouts.set(
        key,
        v ? await this.layout(v.id, v.compiled as CompiledQuestionnaire, code.lang) : null,
      );
    }
    return layouts.get(key) ?? null;
  }

  /**
   * One form: reads its marks, applies them through the questionnaire's logic (so skips,
   * ranges and other rules hold) and stores them as a paper interview. Complete forms with
   * nothing to check are submitted; the rest wait for the second round.
   */
  private async readForm(
    tx: PapiTx,
    batch: { id: string; tenantId: string; projectId: string; uploadedBy: string | null },
    c: CaseFull,
    v: { id: string; version: number; compiled: unknown },
    lang: string,
    layout: FormLayout,
    pages: ScannedPage[],
  ) {
    const compiled = v.compiled as CompiledQuestionnaire;
    const byPage = new Map(
      pages.map((p) => [must(p.code, 'the code of a page of a form').page, p]),
    );
    const formId = uuidv7();
    const issues: ScanIssue[] = [];
    const answers = new Map<string, AnswerValue>();
    for (const q of layout.questions) {
      const missing = q.rects.some((r) => !byPage.has(r.page));
      if (missing) {
        issues.push({ name: q.name, kind: 'missing_page' });
        continue;
      }
      const fills = new Map<Bubble, number>();
      for (const b of q.bubbles)
        fills.set(b, must(byPage.get(b.page), `page ${b.page} of the form`).fills.get(b) ?? 0);
      const r = interpret(q, fills);
      if (r.value !== undefined) answers.set(q.name, r.value);
      else if (r.issue)
        issues.push({
          name: q.name,
          kind: r.issue.kind,
          ...(r.issue.detail ? { detail: r.issue.detail } : {}),
        });
    }
    const base = {
      id: formId,
      projectId: batch.projectId,
      batchId: batch.id,
      caseId: c.id,
      questionnaireVersionId: v.id,
      lang,
      pagesExpected: layout.pages,
      pagesFound: [...byPage.keys()].sort((a, b) => a - b),
    };
    // A form already keyed, or being keyed, is not read twice.
    if (
      (await tx.hasTakenInterview(c.id)) ||
      c.status === 'finalised' ||
      c.status === 'withdrawn'
    ) {
      await tx.insertForm({ ...base, status: 'duplicate', issues });
      return formId;
    }

    // The interview, as if keyed by whoever uploaded the scans.
    const interviewId = uuidv7();
    const deviceId = `scan-${formId}`;
    const context = await this.runtime.caseContext(tx, null, batch.projectId, c, null, {
      versionId: v.id,
      compiled: v.compiled,
      mode: 'PAPI',
    });
    const row = await tx.insertInterview({
      id: interviewId,
      projectId: batch.projectId,
      caseId: c.id,
      questionnaireVersionId: v.id,
      mode: 'PAPI',
      interviewerId: batch.uploadedBy,
      language: lang,
      context,
      deviceId,
      entryPass: 1,
    });
    await tx.setCaseInProgress(c.id);
    await this.cases.events(tx, batch.uploadedBy, [
      {
        caseId: c.id,
        type: 'interview_started',
        details: { interviewId, mode: 'PAPI', version: v.version, pass: 1, via: 'scan' },
      },
    ]);
    await tx.ensureDevice(interviewId, deviceId);

    const session = createInterview(compiled, this.runtime.engineOptions(row));
    issues.push(...this.apply(session, answers));
    const events = session.drainEvents();
    const now = new Date().toISOString();
    const ops = events.map((e, i) => ({
      seq: i + 1,
      kind: 'answer' as const,
      variable: e.key,
      oldValue: e.oldValue,
      newValue: e.newValue,
      at: now,
      source: 'interviewer' as const,
      reason: 'scan',
    }));
    // Forward through what is answered, so the second round opens where work is left.
    while (session.next().ok && session.currentKey()) {
      /* moves on */
    }
    const writer: Writer = { tenantId: batch.tenantId, userId: batch.uploadedBy, ctx: null };
    await this.runtime.sync(
      tx,
      writer,
      deviceId,
      [
        {
          id: interviewId,
          ops,
          state: session.state() as unknown as Record<string, unknown>,
          position: session.currentKey(),
        },
      ],
      () => null,
    );
    // Nothing to check, and the questionnaire reached its end: submitted at once.
    // Only what the flow reaches matters; a mark the flow skips is worth a look too.
    const path = new Set(session.pathKeys());
    const open = issues.filter((i) => i.kind === 'off_path' || path.has(i.name));
    let status = 'review';
    if (!open.length && session.status().state !== 'in_progress') {
      const fresh = must(await tx.interview(interviewId), 'the interview just made from the form');
      await this.runtime.submit(
        tx,
        fresh,
        { deviceId, seq: ops.length, path: session.pathKeys() },
        writer,
      );
      status = 'done';
    }
    await tx.insertForm({ ...base, interviewId, status, issues: open });
    return formId;
  }

  /**
   * Puts the read answers through the questionnaire, in path order, until nothing changes: a
   * mark the logic refuses (out of range, too many choices…) is left empty with its reason, and
   * one the flow skips is reported. Questions on the path with no answer are the second round.
   */
  private apply(session: InterviewSession, answers: Map<string, AnswerValue>): ScanIssue[] {
    const issues = new Map<string, ScanIssue>();
    const tried = new Set<string>();
    for (let round = 0; round < 50; round++) {
      let changed = false;
      for (const key of session.pathKeys()) {
        const value = answers.get(key);
        if (tried.has(key) || value === undefined) continue;
        tried.add(key);
        const r = session.setAnswer(key, value, 'interviewer');
        if (!r.ok) {
          issues.set(key, { name: key, kind: 'invalid', detail: r.error });
          continue;
        }
        const check = session.validate(key);
        const errors = check.errors;
        if (errors.length) {
          session.clearAnswer(key, 'interviewer');
          issues.set(key, {
            name: key,
            kind: 'invalid',
            detail: errors.map((e) => e.message).join('; '),
          });
        }
        changed = true;
      }
      if (!changed) break;
    }
    const path = new Set(session.pathKeys());
    for (const name of answers.keys())
      if (!path.has(name)) issues.set(name, { name, kind: 'off_path' });
    return [...issues.values()];
  }

  // ------------------------------------------------------------------------------------------

  /**
   * The batches of a project, newest first, with their forms. Whoever may see every case sees
   * them all; anyone else, the forms of the cases they hold and the unread pages of what they
   * uploaded themselves.
   */
  async list(tx: PapiTx, ctx: AuthContext, projectId: string) {
    const viewer = can(ctx.memberships, 'cases.read_all', projectId) ? null : ctx.userId;
    const batches = await tx.batches(projectId, viewer);
    if (!batches.length) return [];
    const ids = batches.map((b) => b.id);
    const forms = await tx.scanForms(ids, viewer);
    const stray = await tx.strayPages(batches.filter((b) => !viewer || b.mine).map((b) => b.id));
    return batches.map(({ mine: _m, ...b }) => ({
      ...b,
      forms: forms
        .filter((f) => f.batchId === b.id)
        .map((f) => ({
          ...f,
          // A form finished in the second round is done.
          status:
            f.status === 'review' && f.interviewStatus && f.interviewStatus !== 'in_progress'
              ? 'done'
              : f.status,
        })),
      unreadPages: stray.filter((p) => p.batchId === b.id).map(({ batchId: _b, ...p }) => p),
    }));
  }

  /**
   * What the second round needs for an interview read from a scan: per question its reason
   * and where it is on the scanned page (as fractions of the page), and the pages.
   */
  async forInterview(tx: PapiTx, interviewId: string) {
    const form = await tx.formOfInterview(interviewId);
    if (!form) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not read from a scan' });
    const v = must(
      await tx.versionRow(form.questionnaireVersionId),
      `version ${form.questionnaireVersionId} of the form`,
    );
    const layout = await this.layout(v.id, v.compiled as CompiledQuestionnaire, form.lang);
    const pages = await tx.formPages(form.id);
    const issues = form.issues as ScanIssue[];
    const at = (r: { page: number; x: number; y: number; w: number; h: number }) => {
      const p = pages.find((x) => x.formPage === r.page);
      if (!p?.transform) return null;
      const t = p.transform as Affine;
      // The rectangle's corners on the image, then their bounding box as fractions.
      const pts = [
        { x: r.x, y: r.y },
        { x: r.x + r.w, y: r.y },
        { x: r.x, y: r.y + r.h },
        { x: r.x + r.w, y: r.y + r.h },
      ].map(({ x, y }) => ({
        x: t[0] * x + t[1] * y + t[2],
        y: t[3] * x + t[4] * y + t[5],
      }));
      const xs = pts.map((q) => q.x);
      const ys = pts.map((q) => q.y);
      return {
        pageId: p.id,
        x: Math.max(0, Math.min(...xs)) / p.width,
        y: Math.max(0, Math.min(...ys)) / p.height,
        w: (Math.max(...xs) - Math.min(...xs)) / p.width,
        h: (Math.max(...ys) - Math.min(...ys)) / p.height,
      };
    };
    return {
      formId: form.id,
      status: form.status,
      pagesExpected: form.pagesExpected,
      pagesFound: form.pagesFound,
      pages: pages.map((p) => ({
        id: p.id,
        formPage: p.formPage,
        width: p.width,
        height: p.height,
      })),
      page: { w: PAGE.w, h: PAGE.h },
      questions: Object.fromEntries(
        layout.questions.map((q) => [
          q.name,
          {
            reading: q.reading,
            issue: issues.find((i) => i.name === q.name) ?? null,
            areas: q.rects.map(at).filter((a) => a !== null),
          },
        ]),
      ),
    };
  }

  /**
   * A scanned page's image: any page of the project for whoever sees every case or reviews
   * interviews; for anyone else, pages of forms they hold or key, and unread ones they uploaded.
   */
  async pageImage(tx: PapiTx, ctx: AuthContext, projectId: string, pageId: string) {
    const any =
      can(ctx.memberships, 'cases.read_all', projectId) ||
      can(ctx.memberships, 'interviews.review', projectId);
    const image = await tx.pageImage(projectId, pageId, any ? null : ctx.userId);
    if (!image) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Page not found' });
    return image;
  }

  /**
   * Takes a form's interview to do its second round: the person keying it becomes its holder
   * (of the case too), so it opens on their screen like any other keyed form.
   */
  async claim(tx: PapiTx, ctx: AuthContext, projectId: string, formId: string) {
    const form = await tx.formOf(projectId, formId);
    // Only the case's holder, or someone who may see every case, takes its form: taking it
    // makes them the case's holder.
    const mine = async (caseId: string) =>
      (await tx.caseInProject(projectId, caseId))?.assignedTo === ctx.userId;
    if (
      !form?.interviewId ||
      !(can(ctx.memberships, 'cases.read_all', projectId) || (await mine(form.caseId)))
    )
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Form not found' });
    const id = await tx.claimInterview(form.interviewId, ctx.userId);
    if (!id)
      throw new NotFoundException({
        code: 'FORM_FINISHED',
        message: 'This form is already finished',
      });
    await tx.assignCase(form.caseId, ctx.userId);
    return { interviewId: id };
  }

  /** A questionnaire's name for file names. */
  async questionnaireName(tx: PapiTx, id: string) {
    return (await tx.questionnaireName(id)) ?? 'forms';
  }
}
