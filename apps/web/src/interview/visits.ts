import {
  needsVisitTime,
  takesVisitTime,
  VISIT_DISPOSITION,
  visitClosesCase,
  type VisitOutcome,
} from '@wansurvey/schema';
import { api } from '../api.js';
import { DeviceError, unsentVisits, type DeviceVisit, type InterviewStore } from './store.js';

/** What the interviewer says of a visit that ended without an interview. */
export interface VisitInput {
  outcome: VisitOutcome;
  note?: string;
  /** The date and time agreed for the next visit (ISO): needed for an appointment. */
  appointmentAt?: string | null;
}

/** An appointment may be noted a minute late (the time typed as the visit ends), not more. */
const PAST_MS = 60_000;

/**
 * Records a visit without an interview on a case downloaded to this device, with no connection
 * needed: it waits in the case's copy until a sync sends it (`sendVisits`). Only a case not
 * started here. A visit that closes the case (a refusal, an address not to visit) or that is the
 * last the project allows, unless it books an appointment, leaves the case waiting to be sent,
 * so no other visit or interview starts on it; the server has the last word when it arrives.
 */
export async function recordVisitIn(
  store: Pick<InterviewStore, 'getCase' | 'updateCase'>,
  caseId: string,
  input: VisitInput,
  now: Date = new Date(),
): Promise<DeviceVisit> {
  const c = await store.getCase(caseId);
  if (!c) throw new DeviceError('CASE_NOT_ON_DEVICE', 'This case is not on this device');
  if (c.status !== 'ready')
    throw new DeviceError('CASE_NOT_READY', 'A visit is recorded only on a case not started here');
  const appointmentAt = takesVisitTime(input.outcome) ? (input.appointmentAt ?? null) : null;
  if (needsVisitTime(input.outcome) && !appointmentAt)
    throw new DeviceError('VISIT_TIME_REQUIRED', 'Say when to come back');
  if (appointmentAt && Date.parse(appointmentAt) < now.getTime() - PAST_MS)
    throw new DeviceError('VISIT_TIME_PAST', 'The time to come back has passed');
  const visit: DeviceVisit = {
    id: crypto.randomUUID(),
    at: now.toISOString(),
    outcome: input.outcome,
    appointmentAt,
    note: input.note?.trim() || null,
    sent: false,
  };
  await store.updateCase(caseId, (cur) => {
    const visits = [...(cur.visits ?? []), visit];
    const last =
      input.outcome !== 'appointment' &&
      cur.capi.maxVisits !== undefined &&
      visits.length >= cur.capi.maxVisits;
    return {
      visits,
      problem: null,
      ...(visitClosesCase(input.outcome) || last
        ? { status: 'queued', disposition: VISIT_DISPOSITION[input.outcome] }
        : {}),
    };
  });
  return visit;
}

/** What the server answers for the visits a device sends. */
export interface VisitsReply {
  results: Record<string, { disposition: string | null; final: boolean }>;
  errors: Record<string, string>;
}

type Send = (projectId: string, body: unknown) => Promise<VisitsReply>;

const defaultSend: Send = (projectId, body) =>
  api<VisitsReply>(`/projects/${projectId}/capi/visits`, { method: 'POST', body });

/** Visits per request (the server takes up to 200). */
const BATCH = 200;

/**
 * Sends the visits this device holds for a project's cases, oldest first, and writes down what
 * the server answered: each visit it took is marked sent; a case it closed is done (given back by
 * the sync that follows), and one it left open is ready again for another visit; a visit it
 * refused stays unsent, with the reason on its case. Without a connection it throws and nothing
 * changes: the next sync sends them again (the server records each visit once).
 */
export async function sendVisits(
  store: Pick<InterviewStore, 'cases' | 'updateCase'>,
  projectId: string,
  deviceId: string,
  send: Send = defaultSend,
): Promise<{ sent: number; closed: number; problems: Record<string, string> }> {
  const pending = (await store.cases(projectId))
    .flatMap((c) => unsentVisits(c).map((v) => ({ caseId: c.caseId, v })))
    .sort((a, b) => a.v.at.localeCompare(b.v.at));
  const out = { sent: 0, closed: 0, problems: {} as Record<string, string> };
  for (let i = 0; i < pending.length; i += BATCH) {
    const part = pending.slice(i, i + BATCH);
    const res = await send(projectId, {
      deviceId,
      visits: part.map(({ caseId, v }) => ({
        id: v.id,
        caseId,
        outcome: v.outcome,
        at: v.at,
        ...(v.appointmentAt ? { appointmentAt: v.appointmentAt } : {}),
        ...(v.note ? { note: v.note } : {}),
      })),
    });
    for (const caseId of new Set(part.map((p) => p.caseId))) {
      const mine = part.filter((p) => p.caseId === caseId).map((p) => p.v.id);
      const taken = mine.filter((id) => res.results[id]);
      const refused = mine.find((id) => res.errors[id]);
      const refusal = refused ? res.errors[refused] : undefined;
      // The answer to the latest visit taken says where the case stands now.
      const latest = taken.at(-1);
      const now = latest ? res.results[latest] : undefined;
      out.sent += taken.length;
      if (now?.final) out.closed++;
      if (refusal) out.problems[caseId] = refusal;
      await store.updateCase(caseId, (c) => ({
        visits: (c.visits ?? []).map((v) => (taken.includes(v.id) ? { ...v, sent: true } : v)),
        // A case not started here has only its visits to report on.
        problem: refused ? (refusal ?? null) : taken.length && !c.interviewId ? null : c.problem,
        ...(now?.final
          ? { status: 'done', disposition: now.disposition }
          : now && c.status === 'queued' && !c.interviewId && !refused
            ? { status: 'ready', disposition: now.disposition }
            : {}),
      }));
    }
  }
  return out;
}
