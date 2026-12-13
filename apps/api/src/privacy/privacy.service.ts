import { createHash } from 'node:crypto';
import {
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnModuleInit,
} from '@nestjs/common';
import type { CompiledQuestionnaire } from '@wansurvey/logic';
import { must } from '@wansurvey/schema';
import { AuditService } from '../audit/audit.service.js';
import { can, type AuthContext } from '../common/auth-context.js';
import { CasesService } from '../cases/cases.service.js';
import { AudioService, type RecordingFile } from '../audio/audio.service.js';
import { Engine } from '../db/engine.js';
import { FieldSealing } from './field-sealing.js';
import { personalVariables } from './personal-variables.js';
import { PRIVACY_REPO, type PrivacyRepo, type PrivacyTx } from './privacy-repo.js';
import { ImportMapping, type ImportReport } from '../cases/sample-mapping.js';
import { JobsService } from '../jobs/jobs.service.js';
import { orNotFound } from '../common/errors.js';
import { contactSeal } from '../common/keys.js';
import type { CaseFull } from '../cases/cases-views.js';

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** Cases of one project the nightly retention anonymises per run; the rest wait for the next. */
const RETENTION_BATCH = 5000;
/**
 * Cases anonymised per transaction by the nightly retention (some 10-15 statements each): each
 * batch commits on its own, so no lock is held for long and a failure loses one batch at most.
 */
const RETENTION_CHUNK = 100;
/** Unselected frame units cleared per transaction (one statement each). */
const FRAME_CHUNK = 500;
/** Cases sealed per transaction by `pii.encrypt`. */
const SEAL_BATCH = 1000;
/**
 * With Redis, erasures within the same window share one refresh of the analysis model, which
 * starts once the window has ended (plus a margin for the clocks of several instances): it reads every erasure
 * committed in the window, and one committed later falls in a later window, so a later one.
 */
export const ERASURE_REFRESH_WINDOW_MS = 10_000;
const ERASURE_REFRESH_MARGIN_MS = 2_000;

/** Removes the given keys at any depth (top-level answers and roster rows). */
export function stripKeys(value: unknown, names: Set<string>): unknown {
  if (Array.isArray(value)) return value.map((v) => stripKeys(v, names));
  if (!value || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    // Answer keys like `HH[2].NAME` (stash, confirmations) end with the variable name.
    if (names.has(k.replace(/^.*\./, ''))) continue;
    out[k] = stripKeys(v, names);
  }
  return out;
}

/**
 * Personal data over its life (H1–H3): sealing personal sample fields, removing personal data
 * after the project's retention period, and a data subject's requests to see or erase what is
 * held about them. Every change is audited.
 */
@Injectable()
export class PrivacyService implements OnModuleInit, OnApplicationBootstrap {
  private readonly logger = new Logger('Privacy');

  constructor(
    private readonly engine: Engine,
    @Inject(PRIVACY_REPO) private readonly repo: PrivacyRepo,
    private readonly cases: CasesService,
    private readonly audit: AuditService,
    private readonly jobs: JobsService,
    private readonly audio: AudioService,
  ) {}

  onModuleInit() {
    this.jobs.register('pii.encrypt', () => this.sealAll());
    this.jobs.schedule('pii.encrypt', { cron: '15 * * * *' });
    this.jobs.register('crypto.rekey', () => this.rekeyAll());
    this.jobs.schedule('crypto.rekey', { cron: '45 * * * *' });
    this.jobs.register('privacy.retention', () => this.retentionAll());
    this.jobs.schedule('privacy.retention', { cron: '30 2 * * *' });
  }

  async onApplicationBootstrap() {
    // Plain personal fields (written before encryption, or by a field newly marked personal)
    // are sealed when the background work starts (the worker, or the API without Redis), then
    // every hour.
    await this.jobs.atStart('pii.encrypt', 5000);
    // Values in the former format, or under a previous key (a rotation), sealed again.
    await this.jobs.atStart('crypto.rekey', 60_000);
  }

  private get sealing() {
    return new FieldSealing(this.engine.sql, this.cases.pii.keys);
  }

  /** Whether the last full re-encryption left nothing behind (and no previous key is set). */
  private rekeyClean = false;

  /**
   * Seals again, under the current key and in the current format, every sealed value that is
   * not: after a rotation of ENCRYPTION_KEY, and once for values sealed before the format had a
   * key id and a context. Once nothing is left the previous key can be removed; the log says so.
   */
  async rekeyAll(): Promise<{ done: number; failed: number }> {
    const keys = this.cases.pii.keys;
    // Nothing to move once a pass found nothing and there is no previous key to move from.
    if (this.rekeyClean && !keys.previous.length) return { done: 0, failed: 0 };
    const total = { done: 0, failed: 0 };
    for (const tenantId of await this.engine.allTenantIdsForRetention()) {
      try {
        const r = await this.sealing.rekey(tenantId);
        total.done += r.done;
        total.failed += r.failed;
      } catch (e) {
        total.failed++;
        this.logger.error(`Re-encryption failed for ${tenantId}: ${(e as Error).message}`);
      }
    }
    if (total.done || total.failed)
      this.logger.log(
        `Re-encryption under key ${keys.current.id}: ${total.done} values sealed again, ${total.failed} could not be opened`,
      );
    if (!total.failed) {
      if (keys.previous.length && !this.rekeyClean)
        this.logger.log(
          `Re-encryption complete: nothing is sealed with a previous key; ENCRYPTION_KEY_PREVIOUS can be removed`,
        );
      this.rekeyClean = true;
    } else this.rekeyClean = false;
    return total;
  }

  /**
   * Seals the personal fields still held in plain text in one project: one page of at most
   * SEAL_BATCH cases, in id order after `after`, in the caller's transaction. `next` is where the
   * following page starts, null when this was the last.
   */
  async sealProject(
    t: PrivacyTx,
    projectId: string,
    after: string | null = null,
  ): Promise<{ sealed: number; next: string | null }> {
    const pii = [...(await this.cases.piiFields(t, projectId))];
    if (!pii.length) return { sealed: 0, next: null };
    const rows = await t.unsealed(projectId, pii, SEAL_BATCH, after);
    const fields = new Set(pii);
    let sealedCount = 0;
    for (const r of rows) {
      // Read again under a lock: an edit made since the page was read is sealed, not undone (I7).
      const current = await t.lockSample(projectId, r.id);
      if (!current) continue;
      sealedCount++;
      const sealed = this.cases.pii.seal(this.cases.pii.read(current), fields);
      await t.updateCase(r.id, {
        sample: {
          sample: sealed.sample,
          samplePii: sealed.samplePii,
          index: sealed.samplePiiIndex,
        },
      });
    }
    if (sealedCount)
      await t.audit({
        action: 'cases.pii_sealed',
        targetType: 'project',
        targetId: projectId,
        details: { cases: sealedCount, fields: pii },
      });
    return {
      sealed: sealedCount,
      next:
        rows.length === SEAL_BATCH ? must(rows.at(-1), 'the last case of a full page').id : null,
    };
  }

  /** Every project of every organisation, a page of cases per transaction. */
  async sealAll(): Promise<number> {
    let n = 0;
    let contacts = 0;
    for (const tenantId of await this.engine.allTenantIdsForRetention()) {
      const projects = await this.repo.inTenantForRetention(tenantId, (t) => t.projectIds());
      for (const id of projects) {
        // A project that fails is logged and tried again at the next run; the others go on.
        try {
          let after: string | null = null;
          do {
            const from: string | null = after;
            const page: { sealed: number; next: string | null } =
              await this.repo.inTenantForRetention(tenantId, (t) => this.sealProject(t, id, from));
            n += page.sealed;
            after = page.next;
          } while (after);
        } catch (e) {
          this.logger.error(
            `Sealing failed for project ${id} of ${tenantId}: ${(e as Error).message}`,
          );
        }
      }
      // The direct contacts written before they were encrypted (M11); an organisation that fails
      // is tried again at the next run, without holding up the others.
      try {
        contacts += (await this.sealing.sealContacts(tenantId)).done;
      } catch (e) {
        this.logger.error(`Sealing contacts failed for ${tenantId}: ${(e as Error).message}`);
      }
    }
    if (n) this.logger.log(`Sealed personal fields of ${n} cases`);
    if (contacts) this.logger.log(`Sealed ${contacts} contacts written in plain text`);
    return n + contacts;
  }

  /**
   * How many cases a retention of `days` would anonymise at the next nightly run (at most one
   * batch; `more` when others wait for the nights after), so the period is chosen knowing it.
   */
  async retentionPreview(t: PrivacyTx, projectId: string, days: number, now = new Date()) {
    await this.cases.settings(t, projectId);
    const due = await t.dueForRetention(
      projectId,
      new Date(now.getTime() - days * 86_400_000),
      RETENTION_BATCH + 1,
    );
    return {
      days,
      due: Math.min(due.length, RETENTION_BATCH),
      more: due.length > RETENTION_BATCH,
    };
  }

  /**
   * Nightly: cases finished longer ago than their project keeps personal data, and, once the
   * project has been closed for that long, its cases left open and the units of its sampling frame
   * that never became cases (`retentionFrames`). Short transactions: one per batch of cases, the
   * recordings' files deleted between them with none open.
   */
  async retentionAll(now = new Date()): Promise<number> {
    // Counted as each batch commits: a project that fails later keeps what it did.
    const done = { cases: 0 };
    for (const tenantId of await this.engine.allTenantIdsForRetention()) {
      try {
        const due = await this.repo.inTenantForRetention(tenantId, async (t) => {
          const out: { projectId: string; before: Date }[] = [];
          for (const projectId of await t.projectIds()) {
            const days = (await this.cases.settings(t, projectId)).retention.anonymiseAfterDays;
            if (days) out.push({ projectId, before: new Date(now.getTime() - days * 86_400_000) });
          }
          return out;
        });
        for (const { projectId, before } of due) {
          try {
            await this.retainProject(tenantId, projectId, before, done);
          } catch (e) {
            this.logger.error(
              `Retention failed for project ${projectId} of ${tenantId}: ${(e as Error).message}`,
            );
          }
        }
        // Recordings of erased cases whose file could not be deleted before: tried again.
        await this.audio.eraseLeftovers(tenantId);
      } catch (e) {
        this.logger.error(`Retention failed for ${tenantId}: ${(e as Error).message}`);
      }
    }
    if (done.cases) await this.refreshAnalysis();
    return done.cases;
  }

  /** One project's nightly retention, batch by batch; `done` counts the cases anonymised. */
  private async retainProject(
    tenantId: string,
    projectId: string,
    before: Date,
    done: { cases: number },
  ) {
    let cases = 0;
    while (cases < RETENTION_BATCH) {
      const limit = Math.min(RETENTION_CHUNK, RETENTION_BATCH - cases);
      const batch = await this.repo.inTenantForRetention(tenantId, async (t) => {
        const ids = await t.dueForRetention(projectId, before, limit);
        const files: RecordingFile[] = [];
        for (const id of ids)
          files.push(...(await this.anonymise(t, null, projectId, id, 'retention')).recordings);
        return { count: ids.length, files };
      });
      cases += batch.count;
      done.cases += batch.count;
      await this.removeRecordings(tenantId, batch.files, true);
      if (batch.count < limit) break;
    }
    let units = 0;
    while (units < RETENTION_BATCH) {
      const limit = Math.min(FRAME_CHUNK, RETENTION_BATCH - units);
      const k = await this.repo.inTenantForRetention(tenantId, (t) =>
        this.retentionFrames(t, projectId, before, limit),
      );
      units += k;
      if (k < limit) break;
    }
  }

  /**
   * The files of erased recordings, then their rows, after the erasure committed. A failure is
   * logged and left to the nightly retention (`AudioService.eraseLeftovers`): the case is erased
   * either way.
   */
  private async removeRecordings(tenantId: string, files: RecordingFile[], retention: boolean) {
    if (!files.length) return;
    try {
      await this.audio.removeRecordings(tenantId, files, { retention });
    } catch (e) {
      this.logger.error(
        `Recordings of erased cases of ${tenantId} not deleted, tried again tonight: ${(e as Error).message}`,
      );
    }
  }

  /**
   * The units of a sampling frame that were not selected keep their personal data (sealed fields,
   * contacts) for supplementary samples and replacements while the project runs; once it has been
   * closed for longer than its retention period nobody will draw from it again, so they go as a
   * finished case's do. The rest of each unit (stratum, weights, non-personal fields) stays. At most
   * `limit` units in the caller's transaction.
   */
  async retentionFrames(
    t: PrivacyTx,
    projectId: string,
    before: Date,
    limit = RETENTION_BATCH,
  ): Promise<number> {
    const pii = await this.cases.piiFields(t, projectId);
    const withoutPii = (sample: Record<string, unknown>) =>
      Object.fromEntries(Object.entries(sample).filter(([k]) => !pii.has(k)));
    const units = await t.framesDueForRetention(projectId, before, [...pii], limit);
    if (!units.length) return 0;
    for (const u of units) await t.scrubUnit(u.id, withoutPii(u.sample));
    const imports = [...new Set(units.map((u) => u.importId).filter((x): x is string => !!x))];
    await this.scrubImportReports(t, projectId, imports, pii);
    await t.audit({
      action: 'cases.frame_anonymised',
      targetType: 'project',
      targetId: projectId,
      details: { units: units.length, reason: 'retention' },
    });
    return units.length;
  }

  /**
   * The analysis model keeps copies of the answers, notes and positions: refreshed once erased
   * cases are committed, not at its next scheduled time. Forced: a frequency set in the
   * application would otherwise make the job stand aside, and the copies stay until then.
   */
  refreshAnalysis(now = Date.now()) {
    // An id per window, never a fixed one: BullMQ ignores an id it still keeps (a refresh
    // running, which may have read the tables already, or one that failed, kept a week), and
    // the erasures after it would wait for the next scheduled refresh, or for ever. Without
    // Redis the job runs at once: this process drops a duplicate only while it waits, and a
    // delay would be lost with the process.
    const window = Math.floor(now / ERASURE_REFRESH_WINDOW_MS);
    const delayMs = this.jobs.inline
      ? 0
      : (window + 1) * ERASURE_REFRESH_WINDOW_MS - now + ERASURE_REFRESH_MARGIN_MS;
    return this.jobs.offer('bi.refresh', { force: true }, { jobId: `erasure.${window}`, delayMs });
  }

  /**
   * A data subject's request to erase a case's personal data (H3): anonymised in one transaction,
   * then the files of its recordings deleted with none open.
   */
  async erase(ctx: AuthContext, projectId: string, caseId: string, note: string) {
    const { recordings, ...out } = await this.repo.inTenant(ctx.tenantId, (t) =>
      this.anonymise(t, ctx, projectId, caseId, 'request', note),
    );
    await this.removeRecordings(ctx.tenantId, recordings, false);
    await this.refreshAnalysis();
    return out;
  }

  /**
   * Removes a case's personal data and keeps the rest for statistics: personal sample fields
   * (also on its unit of the sampling frame), contacts, answers marked personal (with their
   * history and their double-entry differences), notes, the case copy kept with each
   * interview, call notes, invitation addresses, scanned pages of its paper forms and the
   * personal values shown as examples in the report of the import it came from. The recordings
   * of its interviews are returned, not deleted: their files go after the transaction commits
   * (`AudioService.removeRecordings`), so Blob Storage is never called with locks held.
   */
  async anonymise(
    t: PrivacyTx,
    ctx: AuthContext | null,
    projectId: string,
    caseId: string,
    reason: 'retention' | 'request',
    note?: string,
  ): Promise<{ interviews: number; contacts: number; recordings: RecordingFile[] }> {
    const c = orNotFound(await t.caseRow(projectId, caseId), 'Case not found');
    const pii = await this.cases.piiFields(t, projectId);
    const withoutPii = (sample: unknown) =>
      Object.fromEntries(
        Object.entries((sample ?? {}) as Record<string, unknown>).filter(([k]) => !pii.has(k)),
      );
    const now = new Date();
    await t.anonymiseCase(caseId, withoutPii(c.sample), now);
    const gone = await t.deleteContacts(caseId);
    await t.scrubCalls(caseId);
    await t.scrubInvitations(caseId);
    const units = await t.unitsOfCase(projectId, caseId, c.frameUnitId);
    for (const u of units) await t.scrubUnit(u.id, withoutPii(u.sample));
    const imports = [c.importId, ...units.map((u) => u.importId)].filter((x): x is string => !!x);
    await this.scrubImportReports(t, projectId, [...new Set(imports)], pii);
    // Scanned pages show the whole form, handwriting and all.
    await t.deleteScanPages(caseId);

    const ivs = await t.interviewsOfCase(caseId);
    const personal = new Set<string>();
    for (const iv of ivs) {
      const names = personalVariables(iv.compiled as CompiledQuestionnaire);
      names.forEach((n) => personal.add(n));
      await t.scrubInterview(iv.id, stripKeys(iv.answers, names), stripKeys(iv.state, names), now);
      await t.eraseHistory(iv.id, [...names]);
    }
    // A voice is personal data too: the recordings of these interviews go with them.
    const recordings = await t.recordingsOf(ivs.map((iv) => iv.id));
    // Double-entry differences keep both keyed values: personal ones go, rosters lose theirs.
    for (const m of await t.mismatches(caseId)) {
      const isGone = personal.has(m.variable);
      const strip = (v: unknown) => (isGone ? null : stripKeys(v, personal));
      await t.setMismatch(m.id, {
        firstValue: strip(m.firstValue),
        secondValue: strip(m.secondValue),
        resolvedValue: strip(m.resolvedValue),
      });
    }
    await this.cases.events(t, ctx?.userId ?? null, [
      { caseId, type: 'anonymised', details: { reason } },
    ]);
    const entry = {
      action: 'case.anonymised' as const,
      targetType: 'case',
      targetId: caseId,
      details: {
        projectId,
        reason,
        interviews: ivs.length,
        contacts: gone,
        ...(recordings.length ? { recordings: recordings.length } : {}),
        // The request's reference is free text: a person's name or number fits in it, and the
        // audit log outlives every erasure. Kept is its fingerprint, which the reference in the
        // institution's own register of requests matches (SHA-256 of the text as typed, trimmed).
        ...(note ? { noteSha256: sha256(note), noteLength: note.length } : {}),
      },
    };
    await t.audit(ctx ? this.audit.fromContext(ctx, entry) : entry);
    return { interviews: ivs.length, contacts: gone, recordings };
  }

  /**
   * Blanks the example values of personal columns (contacts and personal sample fields) in
   * the validation reports of these imports.
   */
  private async scrubImportReports(
    t: PrivacyTx,
    projectId: string,
    importIds: string[],
    pii: ReadonlySet<string>,
  ) {
    if (!importIds.length) return;
    const rows = await t.importsToScrub(projectId, importIds);
    for (const r of rows) {
      // As stored, possibly by an older version: it may have no issues.
      const report = r.report as
        (Omit<ImportReport, 'issues'> & Partial<Pick<ImportReport, 'issues'>>) | null;
      if (!report?.issues?.length) continue;
      const mapping = ImportMapping.safeParse(r.mapping);
      const headers = (r.headers ?? []) as string[];
      const personal = new Set<string>();
      // Without a mapping nothing says which columns are personal: every example goes.
      if (mapping.success)
        mapping.data.columns.forEach((col, i) => {
          if (col.kind === 'contact' || (col.kind === 'sample' && (col.pii || pii.has(col.field))))
            personal.add(headers[i] ?? `Column ${i + 1}`);
        });
      const issues = report.issues.map((it) => ({
        ...it,
        examples: it.examples.map((e) =>
          !mapping.success || personal.has(e.column) ? { ...e, value: '' } : e,
        ),
      }));
      await t.setImportReport(r.id, { ...report, issues });
    }
  }

  /** Everything held about a case's respondent, for a data subject access request (H3). */
  async subjectData(t: PrivacyTx, ctx: AuthContext, projectId: string, caseId: string) {
    if (!can(ctx.memberships, 'pii.view', projectId))
      throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You may not see personal data' });
    const c = orNotFound(await t.caseRow(projectId, caseId), 'Case not found');
    const held = await this.caseHeld(t, c);
    await this.audit.audited(t, ctx, {
      action: 'case.subject_exported',
      targetType: 'case',
      targetId: caseId,
      details: { projectId },
    });
    return { generatedAt: new Date().toISOString(), ...held };
  }

  /**
   * A data subject's access request across the organisation (H3), by one phone or e-mail: every
   * case with that contact or an invitation to it, in any project, each as the one-case request
   * gives it, with the entries of the no-contact list, the person register (who took part in
   * what) and the e-mail suppressions for it. Found by the keyed hashes the contacts already
   * have (`contactSeal.hash`), and by the plain value on rows not sealed yet: nothing sealed is
   * opened to search. The caller checks the organisation-wide permissions.
   *
   * `values` are the forms to look for (the value as typed and as the registry normalises it);
   * the request is audited once with its counts, and each case found as its own export.
   */
  async subjectRequest(
    t: PrivacyTx,
    ctx: AuthContext,
    contact: { kind: 'phone' | 'email'; value: string },
    values: string[],
    note: string,
  ) {
    const forms = [...new Set(values.map((v) => v.trim()).filter(Boolean))];
    const hashes = [...new Set(forms.map((v) => contactSeal.hash(v)))];
    const found = await t.casesWithContact(hashes, forms);
    const cases = [];
    for (const f of found) {
      const c = must(await t.caseRow(f.projectId, f.caseId), 'a case just found');
      cases.push({
        projectId: f.projectId,
        projectName: f.projectName,
        // So the organisation's privacy page can open the case, to erase it there.
        caseId: f.caseId,
        ...(await this.caseHeld(t, c)),
      });
      await this.audit.audited(t, ctx, {
        action: 'case.subject_exported',
        targetType: 'case',
        targetId: f.caseId,
        details: { projectId: f.projectId, scope: 'organisation' },
      });
    }
    const [noContact, participations, suppressions] = await Promise.all([
      t.noContactWith(hashes, forms),
      t.participationsWith(hashes, forms),
      t.suppressionsWith(hashes, forms),
    ]);
    // Neither the value nor the reference goes in the audit log, which outlives every erasure:
    // their fingerprints do, which the institution's own register of requests matches.
    await this.audit.audited(t, ctx, {
      action: 'privacy.subject_request',
      targetType: 'tenant',
      targetId: ctx.tenantId,
      details: {
        kind: contact.kind,
        cases: found.length,
        noContact: noContact.length,
        participations: participations.length,
        suppressions: suppressions.length,
        noteSha256: sha256(note),
        noteLength: note.length,
      },
    });
    return {
      generatedAt: new Date().toISOString(),
      request: contact,
      cases,
      noContact,
      participations,
      suppressions,
    };
  }

  /** What one case holds about its respondent: the body of both access requests. */
  private async caseHeld(t: PrivacyTx, c: CaseFull) {
    const [cs, ivs, calls, invs, events, views] = await Promise.all([
      t.subjectContacts(c.id),
      t.subjectInterviews(c.id),
      t.subjectCalls(c.id),
      t.subjectInvitations(c.id),
      t.subjectEvents(c.id),
      t.piiViews(c.id),
    ]);
    return {
      case: {
        externalId: c.externalId,
        status: c.status,
        disposition: c.disposition,
        anonymisedAt: c.anonymisedAt,
        sample: this.cases.pii.read(c),
      },
      contacts: cs,
      interviews: ivs,
      calls,
      invitations: invs,
      history: events,
      /** When staff looked at this person's data. */
      personalDataViews: views,
    };
  }
}
