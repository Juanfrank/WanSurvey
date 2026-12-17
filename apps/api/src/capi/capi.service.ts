import { ConflictException, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import type { CompiledQuestionnaire } from '@wansurvey/logic';
import {
  finalDisposition,
  must,
  needsVisitTime,
  takesVisitTime,
  VISIT_DISPOSITION,
  VISIT_OUTCOMES,
  type ProjectSettings,
} from '@wansurvey/schema';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { CasesService } from '../cases/cases.service.js';
import {
  can,
  isClosed,
  isDraft,
  lateUploadAllowed,
  type AuthContext,
} from '../common/auth-context.js';
import type { InterviewRow, InterviewsTx } from '../interviews/interviews-repo.js';
import { fieldedIn, InterviewsService } from '../interviews/interviews.service.js';
import { DeviceId, type SyncItem } from '../interviews/schemas.js';
import { closedCode } from '../questionnaires/state.js';
import { RegistryService } from '../registry/registry.service.js';
import { refuseRevokedDevice } from './revoked.js';
import { notFound, orNotFound } from '../common/errors.js';
import { CATI_REPO, type CatiRepo, type CatiTx } from '../cati/cati-repo.js';
import { dispositionHistory } from '../cases/final-disposition.js';
import { decideVisit } from './visits.js';
import { InstallationSettings } from '../settings/installation-settings.service.js';

/** Days a device's last synchronisation keeps its person on the supervisors' list. */
const DEVICE_SYNC_DAYS = 14;

export const CheckoutBody = z.strictObject({
  deviceId: DeviceId,
  caseIds: z.array(z.uuid()).min(1).max(200),
  /** The questionnaire for new interviews; the first one in use when left out. */
  questionnaireId: z.uuid().optional(),
});
export type CheckoutBody = z.infer<typeof CheckoutBody>;

/** The cases a device holds and has not started, with the version each has there. */
export const RefreshBody = z.strictObject({
  deviceId: DeviceId,
  cases: z.array(z.strictObject({ caseId: z.uuid(), versionId: z.uuid() })).max(1000),
});
export type RefreshBody = z.infer<typeof RefreshBody>;

export const DeviceBody = z.strictObject({ deviceId: DeviceId });

/** How far back a device's last synchronisation lets it be marked lost from a project. */
const DEVICE_REVOKE_DAYS = 365;

export const CheckinBody = z.strictObject({
  deviceId: DeviceId,
  caseIds: z.array(z.uuid()).min(1).max(200),
});

/** An offline start may be dated a little ahead of the server's clock, not more. */
const CLOCK_SKEW_MS = 5 * 60_000;

/** A visit without an interview, made on the device (offline, often) and sent when it syncs. */
export const VisitItem = z
  .strictObject({
    /** Made by the device: sending the same visit again records it once. */
    id: z.uuid(),
    caseId: z.uuid(),
    outcome: z.enum(VISIT_OUTCOMES),
    /** When the visit was made, by the device's clock. */
    at: z.iso.datetime({ offset: true }),
    /** The date and time agreed for the next visit: needed for an appointment. */
    appointmentAt: z.iso.datetime({ offset: true }).optional(),
    note: z.string().max(2000).optional(),
  })
  .refine((v) => !needsVisitTime(v.outcome) || !!v.appointmentAt, {
    message: 'An appointment needs its date and time',
    path: ['appointmentAt'],
  });
export type VisitItem = z.infer<typeof VisitItem>;

export const VisitsBody = z.strictObject({
  deviceId: DeviceId,
  visits: z.array(VisitItem).min(1).max(200),
});
export type VisitsBody = z.infer<typeof VisitsBody>;

/**
 * Face-to-face interviewing on devices that go offline (spec §6.3): cases are downloaded to
 * one device (checkout), interviews can start there without a connection and reach the server
 * when it syncs, and cases go back when the device checks them in (D1–D5).
 */
@Injectable()
export class CapiService implements OnModuleInit {
  constructor(
    private readonly cases: CasesService,
    private readonly runtime: InterviewsService,
    private readonly audit: AuditService,
    private readonly registry: RegistryService,
    @Inject(CATI_REPO) private readonly attempts: CatiRepo,
    private readonly installation: InstallationSettings,
  ) {}

  onModuleInit() {
    this.runtime.createOffline = (t, ctx, deviceId, item) =>
      this.createOffline(t, ctx, deviceId, item);
  }

  /**
   * Downloads cases to a device: the caller's cases (or free ones in pool mode, which they
   * then hold) that are not finished and not on another device. Returns what the device needs
   * to interview offline: each version once, the case data, and any interview in progress
   * (which moves to this device).
   */
  async checkout(t: InterviewsTx, ctx: AuthContext, projectId: string, body: CheckoutBody) {
    await refuseRevokedDevice(t, body.deviceId);
    const settings = await this.cases.settings(t, projectId);
    if (!settings.contactBasis.visit)
      throw new ConflictException({
        code: 'NO_LAWFUL_BASIS',
        message: 'Declare the lawful basis for visiting this sample first (Settings → Privacy)',
      });
    const projectName = await t.projectName(projectId);
    if (projectName === null) throw notFound('Project not found');
    // Only questionnaires fielded face to face (Q1).
    const usable = await this.runtime.questionnairesFor(t, projectId, 'CAPI');
    const qid = usable.find((q) => q.id === body.questionnaireId)?.id ?? usable[0]?.id;
    // Each case is interviewed with its own questionnaire; the one asked for is for the rest.
    const latestOf = new Map<string, Awaited<ReturnType<InterviewsService['latestVersion']>>>();
    const latestFor = async (q: string | null | undefined) => {
      const id = q ? usable.find((u) => u.id === q)?.id : qid;
      if (!id) return null;
      if (!latestOf.has(id))
        latestOf.set(id, await this.runtime.latestVersion(t, projectId, id, 'CAPI'));
      return latestOf.get(id) ?? null;
    };

    const rows = await t.lockCases(projectId, body.caseIds);
    const refused: { caseId: string; code: string }[] = [];
    const out: unknown[] = [];
    const versions = new Map<string, { id: string; version: number; compiled: unknown }>();
    const now = new Date();
    for (const id of body.caseIds) {
      const c = rows.find((r) => r.id === id);
      if (!c) {
        refused.push({ caseId: id, code: 'NOT_FOUND' });
        continue;
      }
      if (c.status === 'finalised' || c.status === 'withdrawn') {
        refused.push({ caseId: id, code: 'CASE_CLOSED' });
        continue;
      }
      if (c.checkedOutDevice && c.checkedOutDevice !== body.deviceId) {
        refused.push({ caseId: id, code: 'CHECKED_OUT_ELSEWHERE' });
        continue;
      }
      if (c.callLockUserId && c.callLockUntil && c.callLockUntil > now) {
        refused.push({ caseId: id, code: 'ON_THE_PHONE' });
        continue;
      }
      if (!c.assignedTo && settings.assignmentMode === 'pool') {
        await this.cases.claim(t, ctx, projectId, c.id);
        c.assignedTo = ctx.userId;
      }
      if (c.assignedTo !== ctx.userId) {
        refused.push({ caseId: id, code: 'NOT_FOUND' });
        continue;
      }
      const open = await t.openInterview(c.id);
      // The no-contact list (ADR 0002): not for a case about to leave on a device, unless an
      // interview of it is already under way there.
      if (!open) {
        const { tx, tenantId } = t.handle();
        const known = await this.registry.store.contactsOfCase(tx, c.id);
        if (known.length && (await this.registry.blocked(tx, tenantId, known, ['CAPI'])).size) {
          refused.push({ caseId: id, code: 'NO_CONTACT' });
          continue;
        }
      }
      if (open && open.mode !== 'CAPI') {
        refused.push({ caseId: id, code: 'IN_PROGRESS_OTHER_MODE' });
        continue;
      }
      const latest = await latestFor(c.questionnaireId);
      if (!open && !latest) {
        refused.push({ caseId: id, code: 'NO_PUBLISHED_VERSION' });
        continue;
      }
      if (latest && !open) versions.set(latest.id, latest);
      await t.setCheckout(c.id, { device: body.deviceId, by: ctx.userId, at: now });
      if (c.checkedOutDevice !== body.deviceId)
        await this.cases.events(t, ctx.userId, [
          { caseId: c.id, type: 'checked_out', details: { deviceId: body.deviceId } },
        ]);
      let interview: Awaited<ReturnType<InterviewsService['payload']>>['interview'] | null = null;
      let lastSeq = 0;
      if (open) {
        // The interview continues on this device; the other device's copy is refused (I7).
        const moved = await t.takeOver(open.id, {
          deviceId: body.deviceId,
          interviewerId: ctx.userId,
          now,
        });
        await t.ensureDevice(open.id, body.deviceId);
        const p = await this.runtime.payload(t, moved, body.deviceId);
        interview = p.interview;
        lastSeq = p.lastSeq;
        if (!versions.has(moved.questionnaireVersionId)) {
          const v = must(
            await t.versionRow(moved.questionnaireVersionId),
            "the version of the interview's questionnaire",
          );
          versions.set(v.id, v);
        }
      }
      // Minimised for the version the device will interview with (kept in its offline copy).
      // Without an open interview the case was refused above unless a version is published.
      const versionId =
        interview?.questionnaireVersionId ??
        must(latest, "the questionnaire's published version").id;
      await t.setDeviceVersion(c.id, versionId);
      const context = await this.runtime.caseContext(t, ctx, projectId, c, settings, {
        versionId,
        compiled: versions.get(versionId)?.compiled ?? latest?.compiled,
        mode: 'CAPI',
      });
      // The visits it already had, so the interviewer sees them with no connection.
      const visits = (await this.attempts.extend(t).visits(c.id)).map((v) => ({
        id: v.id,
        at: v.at.toISOString(),
        outcome: v.outcome,
        appointmentAt: v.appointmentAt?.toISOString() ?? null,
        note: v.note,
      }));
      out.push({
        caseId: c.id,
        externalId: c.externalId,
        context,
        questionnaireVersionId: versionId,
        interview,
        lastSeq,
        visits,
      });
    }
    await t.noteDeviceSync(projectId, ctx.userId, body.deviceId);
    return {
      project: { id: projectId, name: projectName },
      settings: {
        capi: settings.capi,
        shortcuts: settings.shortcuts,
        // What a device needs to draw, as the server does, whether an interview it starts
        // offline is recorded (the draw depends only on the interview's id).
        ...(settings.audio.enabled && settings.audio.consentText.trim()
          ? {
              audio: {
                samplePercent: settings.audio.samplePercent,
                consentText: settings.audio.consentText,
                consentVersion: settings.audio.consentVersion,
              },
            }
          : {}),
      },
      versions: [...versions.values()].map((v) => ({
        id: v.id,
        version: v.version,
        compiled: v.compiled as CompiledQuestionnaire,
      })),
      cases: out,
      refused,
      serverTime: now.toISOString(),
    };
  }

  /**
   * Moves the cases a device holds and has not started to the version in use of their
   * questionnaire, when it is not the one the device has (a version published or retired since
   * they were downloaded): answers the new versions (each once) and, per case moved, its version
   * and its case data minimised for that version. Cases not this device's, closed, with an
   * interview, or whose questionnaire takes no new fills face to face are left as they are.
   */
  async refresh(t: InterviewsTx, ctx: AuthContext, projectId: string, body: RefreshBody) {
    await refuseRevokedDevice(t, body.deviceId);
    const settings = await this.cases.settings(t, projectId);
    const rows = body.cases.length
      ? await t.lockCases(
          projectId,
          body.cases.map((c) => c.caseId),
        )
      : [];
    type Latest = Awaited<ReturnType<InterviewsService['latestVersion']>>;
    const latestOf = new Map<string, Latest | null>();
    const latestFor = async (qid: string) => {
      if (!latestOf.has(qid))
        latestOf.set(
          qid,
          // Disabled, completed, not fielded face to face: the case keeps what it has.
          await this.runtime.latestVersion(t, projectId, qid, 'CAPI').catch(() => null),
        );
      return latestOf.get(qid) ?? null;
    };
    const versions = new Map<string, Latest>();
    const cases: { caseId: string; questionnaireVersionId: string; context: unknown }[] = [];
    for (const want of body.cases) {
      const c = rows.find((r) => r.id === want.caseId.toLowerCase());
      if (!c || c.checkedOutDevice !== body.deviceId || c.assignedTo !== ctx.userId) continue;
      if (c.status === 'finalised' || c.status === 'withdrawn') continue;
      if (await t.openInterview(c.id)) continue;
      const qid = c.questionnaireId ?? (await t.versionBrief(want.versionId))?.questionnaireId;
      if (!qid) continue;
      const latest = await latestFor(qid);
      if (!latest || latest.id === want.versionId.toLowerCase()) continue;
      versions.set(latest.id, latest);
      await t.setDeviceVersion(c.id, latest.id);
      const context = await this.runtime.caseContext(t, ctx, projectId, c, settings, {
        versionId: latest.id,
        compiled: latest.compiled,
        mode: 'CAPI',
      });
      cases.push({ caseId: c.id, questionnaireVersionId: latest.id, context });
    }
    return {
      versions: [...versions.values()].map((v) => ({
        id: v.id,
        version: v.version,
        compiled: v.compiled,
      })),
      cases,
    };
  }

  /**
   * Records the visits without an interview a device made (sent when it syncs, oldest first, as
   * each counts the ones before it), with the project's contact rules (`decideVisit`). Each is
   * taken or refused on its own, by the same rules as an interview started offline: only from
   * the device holding the case, by the person it was given to, and once the project is closed
   * only if it was made before. A visit sent again (the reply was lost) is recorded once.
   * Answers, per visit, the case's disposition and whether it is closed now (the device then
   * gives it back), or why it was refused.
   */
  async visits(t: InterviewsTx, ctx: AuthContext, projectId: string, body: VisitsBody) {
    await refuseRevokedDevice(t, body.deviceId);
    const ct = this.attempts.extend(t);
    const settings = await this.cases.settings(t, projectId);
    const results: Record<string, { disposition: string | null; final: boolean }> = {};
    const errors: Record<string, string> = {};
    const ordered = [...body.visits].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
    for (const v of ordered) {
      const r = await this.visit(ct, ctx, projectId, body.deviceId, v, settings);
      if (typeof r === 'string') errors[v.id] = r;
      else results[v.id] = r;
    }
    await t.noteDeviceSync(projectId, ctx.userId, body.deviceId);
    return { results, errors };
  }

  private async visit(
    t: CatiTx,
    ctx: AuthContext,
    projectId: string,
    deviceId: string,
    v: VisitItem,
    settings: ProjectSettings,
  ): Promise<{ disposition: string | null; final: boolean } | string> {
    const c = await t.lockCaseById(v.caseId);
    if (!c || c.projectId !== projectId) return 'NOT_FOUND';
    const closedNow = c.status === 'finalised' || c.status === 'withdrawn';
    // Sent again: it is recorded already, and the case says where it stands now.
    const known = await t.attemptForUpdate(v.id);
    if (known) {
      if (known.caseId !== c.id || known.interviewerId !== ctx.userId || known.mode !== 'CAPI')
        return 'NOT_FOUND';
      return { disposition: c.disposition, final: closedNow };
    }
    if (c.checkedOutDevice !== deviceId || c.checkedOutBy !== ctx.userId) return 'NOT_THIS_DEVICE';
    // The device's time, capped at the server's clock, as an interview started offline.
    const claimed = Math.min(Date.parse(v.at), Date.now() + CLOCK_SKEW_MS);
    const at = new Date(claimed);
    const witnessed = new Date(Math.max(claimed, c.checkedOutAt?.getTime() ?? claimed));
    // A case given to someone else meanwhile: only a visit made before it changed hands.
    if (
      c.assignedTo !== ctx.userId &&
      !(c.assignedTo && c.assignedAt && claimed < c.assignedAt.getTime())
    )
      return 'NOT_THIS_DEVICE';
    if (isClosed(ctx, projectId)) {
      if (!lateUploadAllowed(ctx, projectId, witnessed, ['interviews.conduct']))
        return 'PROJECT_CLOSED';
    } else if (!can(ctx.memberships, 'interviews.conduct', projectId)) return 'NOT_FOUND';
    if (isDraft(ctx, projectId)) return 'PROJECT_NOT_OPEN';

    const now = new Date();
    const appointmentAt =
      takesVisitTime(v.outcome) && v.appointmentAt ? new Date(v.appointmentAt) : null;
    const note = v.note?.trim() || null;
    // Visits made offline may arrive after later contacts: the last one stays the last.
    const lastAttemptAt = c.lastAttemptAt && c.lastAttemptAt > at ? c.lastAttemptAt : at;
    const record = (disposition: string) =>
      t.insertVisit({
        id: v.id,
        projectId,
        caseId: c.id,
        interviewerId: ctx.userId,
        at,
        outcome: v.outcome,
        disposition,
        appointmentAt,
        note,
      });
    // The case was finished meanwhile (an interview, or withdrawn): the visit is recorded, and
    // the case keeps its result, as a call made then would.
    if (closedNow) {
      await record(VISIT_DISPOSITION[v.outcome]);
      await t.patchCase(c.id, { attempts: c.attempts + 1, lastAttemptAt, updatedAt: now });
      await this.visitEvent(t, ctx, c.id, v, at, appointmentAt, c.disposition);
      return { disposition: c.disposition, final: true };
    }
    // The visits of this round: a case reopened after its attempts ran out starts again (its
    // attempts went back to 0; the visits stay in its history).
    const visitsBefore = Math.min((await t.visits(c.id)).length, c.attempts);
    const history = async () => (await dispositionHistory(t.handle().tx, [c.id])).get(c.id) ?? [];
    const d = decideVisit({
      outcome: v.outcome,
      appointmentAt,
      visitsBefore,
      maxVisits: settings.capi.maxVisits,
      history: await history(),
    });
    let caseDisposition = d.caseDisposition;
    if (d.final) {
      // An interview left open on the case stops here, as partial or break-off by how much was
      // answered, and counts in the case's final disposition.
      const open = await t.openInterview(c.id);
      if (open && (await this.runtime.breakOff(t, open.id, now, settings)))
        caseDisposition = finalDisposition([...(await history()), d.disposition], 'NON_CONTACT');
    }
    await record(d.disposition);
    await t.patchCase(c.id, {
      attempts: c.attempts + 1,
      lastAttemptAt,
      disposition: caseDisposition,
      ...(d.final ? { status: 'finalised' } : {}),
      ...(d.exhausted ? { closure: 'attempts_exhausted' } : {}),
      nextContactAt: d.nextContactAt,
      updatedAt: now,
    });
    await this.visitEvent(t, ctx, c.id, v, at, appointmentAt, caseDisposition);
    return { disposition: caseDisposition, final: d.final };
  }

  /** The visit in the case's history, with when it was made (it may reach the server later). */
  private async visitEvent(
    t: CatiTx,
    ctx: AuthContext,
    caseId: string,
    v: VisitItem,
    at: Date,
    appointmentAt: Date | null,
    disposition: string | null,
  ) {
    await this.cases.events(t, ctx.userId, [
      {
        caseId,
        type: 'visit',
        details: {
          attemptId: v.id,
          outcome: v.outcome,
          disposition,
          visitedAt: at.toISOString(),
          ...(appointmentAt ? { appointmentAt: appointmentAt.toISOString() } : {}),
        },
      },
    ]);
  }

  /** Gives cases back from a device. Interviews in progress stay as they are on the server. */
  async checkin(
    t: InterviewsTx,
    ctx: AuthContext,
    projectId: string,
    deviceId: string,
    ids: string[],
  ) {
    await refuseRevokedDevice(t, deviceId);
    const back = await t.checkIn(projectId, ids, deviceId, ctx.userId);
    await t.noteDeviceSync(projectId, ctx.userId, deviceId);
    await this.cases.events(
      t,
      ctx.userId,
      back.map((id) => ({ caseId: id, type: 'checked_in', details: { deviceId } })),
    );
    return { checkedIn: back };
  }

  /**
   * For supervisors (169): who holds cases on a device, how many, and when their devices last
   * synchronised with the project; also those who synchronised in the last two weeks.
   */
  async devices(t: InterviewsTx, projectId: string) {
    const rows = await t.devicesOverview(projectId, DEVICE_SYNC_DAYS);
    return rows.map((r) => ({
      ...r,
      checkedOutAt: r.checkedOutAt ? new Date(r.checkedOutAt).toISOString() : null,
      lastSync: r.lastSync ? new Date(r.lastSync).toISOString() : null,
    }));
  }

  /** A supervisor frees a case from a lost or broken device (D5). Audited. */
  async forceRelease(t: InterviewsTx, ctx: AuthContext, projectId: string, caseId: string) {
    const c = orNotFound(await t.lockCase(projectId, caseId), 'Case not found');
    const device = c.checkedOutDevice;
    if (!device) return { released: false };
    await t.setCheckout(caseId, null);
    await this.cases.events(t, ctx.userId, [
      { caseId, type: 'checkout_released', details: { deviceId: device, from: c.checkedOutBy } },
    ]);
    await this.audit.audited(t, ctx, {
      action: 'case.checkout_released',
      targetType: 'case',
      targetId: caseId,
      details: { deviceId: device, from: c.checkedOutBy },
    });
    return { released: true };
  }

  /**
   * Each device seen in a project, by person (M10): for marking one lost. Those holding cases or
   * synchronised in the last two weeks, as the overview.
   */
  async deviceList(t: InterviewsTx, projectId: string) {
    const rows = await t.projectDevices(projectId, DEVICE_SYNC_DAYS);
    return rows.map((r) => ({
      ...r,
      lastSync: r.lastSync ? new Date(r.lastSync).toISOString() : null,
      revokedAt: r.revokedAt ? new Date(r.revokedAt).toISOString() : null,
    }));
  }

  /**
   * Marks a device lost or revoked (M10): it is refused from now on and, the next time it
   * reaches the server, deletes what it keeps and signs out. The cases it held are freed at once
   * (its unsent work is lost by design). Only a device seen in this project. Audited.
   */
  async revokeDevice(t: InterviewsTx, ctx: AuthContext, projectId: string, deviceId: string) {
    const seen = orNotFound(
      (await t.projectDevices(projectId, DEVICE_REVOKE_DAYS)).find((d) => d.deviceId === deviceId),
      'Device not found',
    );
    if (!(await t.revokeDevice(deviceId, seen.userId, ctx.userId)))
      return { revoked: true, released: 0 };
    const released = await t.releaseDevice(deviceId);
    await this.cases.events(
      t,
      ctx.userId,
      released.map((c) => ({
        caseId: c.id,
        type: 'checkout_released',
        details: { deviceId, from: c.by, revoked: true },
      })),
    );
    await this.audit.audited(t, ctx, {
      action: 'device.revoked',
      targetType: 'user',
      targetId: seen.userId,
      details: { deviceId, projectId, released: released.length },
    });
    return { revoked: true, released: released.length };
  }

  /**
   * What a device asks at start and on each sync (M10): whether it was marked lost, and how many
   * days it may open with no connection since its person last signed in with the server.
   */
  async deviceStatus(t: InterviewsTx, deviceId: string) {
    return {
      revoked: !!(await t.deviceRevokedAt(deviceId)),
      offlineDays: this.installation.get().offlineSigninDays,
    };
  }

  /** A revoked device says it deleted its data (M10). Audited once. */
  async deviceWiped(t: InterviewsTx, ctx: AuthContext, deviceId: string) {
    if (!(await t.noteDeviceWiped(deviceId))) return { noted: false };
    await this.audit.audited(t, ctx, {
      action: 'device.wiped',
      targetType: 'user',
      targetId: ctx.userId,
      details: { deviceId },
    });
    return { noted: true };
  }

  private async createOffline(
    t: InterviewsTx,
    ctx: AuthContext,
    deviceId: string,
    item: SyncItem,
  ): Promise<InterviewRow | string> {
    const start = must(item.start, 'the start of an interview made offline');
    if (start.mode !== 'CAPI') return 'BAD_START';
    const c = await t.lockCaseById(start.caseId);
    if (!c || c.checkedOutDevice !== deviceId || c.checkedOutBy !== ctx.userId)
      return 'NOT_THIS_DEVICE';
    // The device's start time, capped at the server's clock; once the project is closed, also
    // no earlier than the case reached the device (what the server itself witnessed).
    const claimed = Math.min(new Date(start.startedAt).getTime(), Date.now() + CLOCK_SKEW_MS);
    const startedAt = new Date(claimed);
    const witnessed = new Date(Math.max(claimed, c.checkedOutAt?.getTime() ?? claimed));
    // A case given to someone else (or taken back) while it stayed on this device is no longer
    // this person's to start: the checkout alone does not say so, since reassigning leaves it
    // (a supervisor frees the device with a forced release). An interview the device started
    // before the case changed hands is still taken, so fieldwork already done is not lost.
    if (
      c.assignedTo !== ctx.userId &&
      !(c.assignedTo && c.assignedAt && startedAt.getTime() < c.assignedAt.getTime())
    )
      return 'NOT_THIS_DEVICE';
    // Downloading needed the permission; interviewing still does (it may have been taken away).
    // Once the project is closed, only an interview started on the device before the close.
    if (isClosed(ctx, c.projectId)) {
      if (!lateUploadAllowed(ctx, c.projectId, witnessed, ['interviews.conduct']))
        return 'PROJECT_CLOSED';
    } else if (!can(ctx.memberships, 'interviews.conduct', c.projectId)) return 'NOT_FOUND';
    // A draft project is not worked: nothing started on a device is taken (ADR 0003).
    if (isDraft(ctx, c.projectId)) return 'PROJECT_NOT_OPEN';
    if (c.status === 'finalised' || c.status === 'withdrawn') return 'CASE_CLOSED';
    if (await t.openInterview(c.id)) return 'CASE_IN_PROGRESS';
    // A retired version is still taken while the case has it on this device: the device cannot
    // know of the retire until it syncs, and fieldwork already done is not lost. On that sync,
    // after its starts are sent, the case moves to the version in use (`refresh`), and nothing
    // new starts on the old one. A case downloaded before the device's version was recorded
    // (0055): if started before the retire.
    const held = c.deviceVersionId;
    const v = await t.publishedVersion(c.projectId, start.questionnaireVersionId, {
      retiredAfter: !held
        ? witnessed
        : held === start.questionnaireVersionId.toLowerCase()
          ? new Date(0)
          : undefined,
    });
    if (!v) return 'NO_PUBLISHED_VERSION';
    // As when starting online: the case's own questionnaire, and one that takes new fills.
    if (c.questionnaireId && c.questionnaireId !== v.questionnaireId) return 'OTHER_QUESTIONNAIRE';
    const closed = closedCode(v.state);
    if (closed) return closed;
    if (!fieldedIn(v.compiled as CompiledQuestionnaire, 'CAPI')) return 'MODE_NOT_IN_QUESTIONNAIRE';
    const settings = await this.cases.settings(t, c.projectId);
    const context = await this.runtime.caseContext(t, ctx, c.projectId, c, settings, {
      versionId: v.id,
      compiled: v.compiled,
      mode: 'CAPI',
    });
    const row = await t.insertInterview({
      id: item.id,
      projectId: c.projectId,
      caseId: c.id,
      questionnaireVersionId: v.id,
      mode: 'CAPI',
      interviewerId: ctx.userId,
      language: start.language,
      context,
      deviceId,
      startedAt,
    });
    await t.setCaseInProgress(c.id);
    await this.cases.events(t, ctx.userId, [
      {
        caseId: c.id,
        type: 'interview_started',
        details: { interviewId: row.id, mode: 'CAPI', version: v.version, offline: true },
      },
    ]);
    return row;
  }
}
