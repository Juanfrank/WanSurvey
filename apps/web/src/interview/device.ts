import { api, ApiError } from '../api.js';
import { audioDbName, LEGACY_AUDIO_DB } from './audio.js';
import {
  alignCopy,
  currentDeviceUser,
  dropDatabase,
  InterviewStore,
  LEGACY_DB,
  openExisting,
  type DeviceCase,
  type DeviceVisit,
  DeviceError,
  hasUnsent,
  keepStorage,
  serverCopy,
  stopDeviceUser,
  unsentVisits,
  userDbName,
} from './store.js';
import { noteIfRevoked, Syncer } from './sync.js';
import { recordVisitIn, sendVisits, type VisitInput } from './visits.js';

interface CheckoutResponse {
  project: { id: string; name: string };
  settings: {
    capi: DeviceCase['capi'];
    shortcuts?: DeviceCase['shortcuts'];
    audio?: DeviceCase['audio'];
  };
  versions: { id: string; version: number; compiled: unknown }[];
  cases: {
    caseId: string;
    externalId: string;
    context: Record<string, unknown>;
    questionnaireVersionId: string;
    interview: {
      id: string;
      mode: string;
      language: string;
      startedAt: string;
      state: unknown;
      stateVersion?: number;
      ownState?: boolean;
      activeMs: number;
      totalMs: number;
    } | null;
    lastSeq: number;
    /** The visits without an interview it already had (absent from older servers). */
    visits?: Omit<DeviceVisit, 'sent'>[];
  }[];
  refused: { caseId: string; code: string }[];
  serverTime: string;
}

/** The cases moved to the version in use, with the versions they need (each once). */
interface RefreshResponse {
  versions: { id: string; version: number; compiled: unknown }[];
  cases: { caseId: string; questionnaireVersionId: string; context: Record<string, unknown> }[];
}

/** A connection problem rather than an answer from the server. */
export const isOffline = (e: unknown) =>
  !(e instanceof ApiError) || (typeof navigator !== 'undefined' && navigator.onLine === false);

async function withStore<T>(fn: (store: InterviewStore) => Promise<T>): Promise<T> {
  const store = await InterviewStore.open();
  try {
    return await fn(store);
  } catch (e) {
    // The server refused this device as lost: the app deletes its data (M10).
    noteIfRevoked(e);
    throw e;
  } finally {
    store.close();
  }
}

/**
 * Downloads cases to this device (D1): versions, case data and any interview in progress,
 * so they can be interviewed with no connection.
 */
export function downloadCases(projectId: string, caseIds: string[]) {
  return withStore(async (store) => {
    // Cases on the device must not be evicted before they are interviewed and synced.
    await keepStorage();
    const deviceId = await store.deviceId();
    const r = await api<CheckoutResponse>(`/projects/${projectId}/capi/checkout`, {
      method: 'POST',
      body: { deviceId, caseIds },
    });
    for (const v of r.versions) await store.putVersion(v);
    const now = new Date().toISOString();
    for (const c of r.cases) {
      const existing = await store.getCase(c.caseId);
      if (c.interview) {
        await alignCopy(store, serverCopy({ interview: c.interview, lastSeq: c.lastSeq }));
        await store.patch(c.interview.id, {
          meta: {
            projectId,
            caseId: c.caseId,
            externalId: c.externalId,
            questionnaireVersionId: c.questionnaireVersionId,
            mode: c.interview.mode,
            language: c.interview.language,
            startedAt: c.interview.startedAt,
            context: c.context,
          },
        });
      }
      await store.putCase({
        caseId: c.caseId,
        projectId,
        projectName: r.project.name,
        externalId: c.externalId,
        context: c.context,
        questionnaireVersionId: c.questionnaireVersionId,
        interviewId: c.interview?.id ?? existing?.interviewId ?? null,
        status: c.interview ? 'started' : (existing?.status ?? 'ready'),
        // The server's visits, and those made here it does not have yet.
        visits: [
          ...(c.visits ?? []).map((v) => ({ ...v, sent: true })),
          ...(existing ? unsentVisits(existing) : []).filter(
            (v) => !c.visits?.some((s) => s.id === v.id),
          ),
        ].sort((a, b) => a.at.localeCompare(b.at)),
        disposition: null,
        problem: null,
        downloadedAt: existing?.downloadedAt ?? now,
        capi: r.settings.capi,
        ...(r.settings.shortcuts ? { shortcuts: r.settings.shortcuts } : {}),
        ...(r.settings.audio ? { audio: r.settings.audio } : {}),
      });
    }
    return { downloaded: r.cases.length, refused: r.refused };
  });
}

/** Starts an interview on a downloaded case, on the device only; it reaches the server on sync (D2). */
export function startOnDevice(caseId: string) {
  return withStore(async (store) => {
    const c = await store.getCase(caseId);
    if (!c) throw new DeviceError('CASE_NOT_ON_DEVICE', 'This case is not on this device');
    if (c.interviewId) return c.interviewId;
    const v = await store.getVersion(c.questionnaireVersionId);
    if (!v)
      throw new DeviceError('VERSION_NOT_ON_DEVICE', 'The questionnaire is not on this device');
    const compiled = v.compiled as { questionnaire: { defaultLanguage: string } };
    const id = crypto.randomUUID();
    const startedAt = new Date().toISOString();
    const language = compiled.questionnaire.defaultLanguage;
    await store.adopt(id, {
      seq: 0,
      acked: 0,
      state: null,
      position: null,
      activeMs: 0,
      totalMs: 0,
    });
    await store.patch(id, {
      meta: {
        projectId: c.projectId,
        caseId,
        externalId: c.externalId,
        questionnaireVersionId: c.questionnaireVersionId,
        mode: 'CAPI',
        language,
        startedAt,
        context: c.context,
      },
      start: {
        caseId,
        questionnaireVersionId: c.questionnaireVersionId,
        mode: 'CAPI',
        language,
        startedAt,
      },
    });
    await store.patchCase(caseId, { interviewId: id, status: 'started' });
    return id;
  });
}

export interface SyncReport {
  sent: number;
  submitted: number;
  /** Visits without an interview the server took. */
  visits: number;
  checkedIn: number;
  /** Cases not started here that moved to the version in use of their questionnaire. */
  updated: number;
  /** The newest version they moved to. */
  updatedTo: number | null;
  problems: Record<string, string>;
  at: string;
  /** Projects found closed on this sync, with what became of what the device kept of them. */
  closed: ClosedNotice[];
}

/**
 * A project closed while this device held something of it: once everything was sent, its cases
 * and answers are removed (`removed`); what could not be sent stays (`kept`, never thrown away).
 */
export interface ClosedNotice {
  projectId: string;
  name: string | null;
  at: string;
  removed: number;
  kept: number;
}

/**
 * What to do with a project the server says is closed: remove what this device keeps of it,
 * but only when nothing of it is left to send. Its cases are given back first (the server takes
 * them back after the close too); without a connection nothing is removed and the next sync
 * tries again. Interviews the server no longer takes (started after the close) stay on the
 * device, with a notice: the project may be reopened to receive them.
 */
export async function settleClosedProject(
  store: InterviewStore,
  projectId: string,
  deviceId: string,
  at: string,
  checkin: (projectId: string, caseIds: string[]) => Promise<unknown> = (p, caseIds) =>
    api(`/projects/${p}/capi/checkin`, { method: 'POST', body: { deviceId, caseIds } }),
): Promise<ClosedNotice | null> {
  const cases = await store.cases(projectId);
  const name =
    cases[0]?.projectName ?? (await store.getMeta<string>(`project:${projectId}`)) ?? null;
  const ofCases = new Set(cases.flatMap((c) => (c.interviewId ? [c.interviewId] : [])));
  const copies = (await store.all()).filter(
    (l) => l.meta?.projectId === projectId || ofCases.has(l.id),
  );
  // Nothing left of it here (removed on an earlier sync): the notice stays as it was.
  if (!cases.length && !copies.length) return null;
  const kept = copies.filter(hasUnsent).length + cases.filter((c) => unsentVisits(c).length).length;
  let removed = 0;
  if (!kept) {
    if (cases.length) {
      try {
        await checkin(
          projectId,
          cases.map((c) => c.caseId),
        );
      } catch (e) {
        // No connection: try again on the next sync. Refused: the data goes all the same.
        if (isOffline(e)) return null;
      }
    }
    removed = (await store.purgeProject(projectId)).cases;
  }
  const notice: ClosedNotice = { projectId, name, at, removed, kept };
  await store.setMeta(`closed:${projectId}`, notice);
  return notice;
}

/**
 * Sends everything this device holds: changes (creating offline interviews), then queued
 * submissions; finished cases are checked in and leave the device.
 */
export function syncDevice(projectId: string): Promise<SyncReport> {
  return withStore(async (store) => {
    const deviceId = await store.deviceId();
    const syncer = new Syncer(store, deviceId);
    const report: SyncReport = {
      sent: 0,
      submitted: 0,
      visits: 0,
      checkedIn: 0,
      updated: 0,
      updatedTo: null,
      problems: {},
      at: new Date().toISOString(),
      closed: [],
    };
    const ids = await store.unsynced();
    for (let i = 0; i < ids.length; i += 50) {
      const part = ids.slice(i, i + 50);
      const res = await syncer.flush(part, { force: true });
      report.sent += Object.keys(res?.acks ?? {}).length;
      Object.assign(report.problems, res?.errors ?? {});
    }
    const cases = await store.cases(projectId);
    for (const local of await store.all()) {
      if (!local.submit || local.start || local.seq > local.acked) continue;
      const c = cases.find((x) => x.interviewId === local.id);
      try {
        const r = await api<{ disposition: string }>(`/interviews/${local.id}/submit`, {
          method: 'POST',
          body: { deviceId, seq: local.submit.seq, path: local.submit.path },
        });
        await store.remove(local.id);
        if (c) await store.patchCase(c.caseId, { status: 'done', disposition: r.disposition });
        report.submitted++;
      } catch (e) {
        if (e instanceof ApiError && e.code === 'SUBMITTED') {
          await store.remove(local.id);
          if (c) await store.patchCase(c.caseId, { status: 'done' });
        } else if (e instanceof ApiError) {
          report.problems[local.id] = e.code ?? String(e.status);
          if (c) await store.patchCase(c.caseId, { problem: e.code ?? String(e.status) });
        } else throw e;
      }
    }
    // Visits without an interview: a case one of them closed is given back with the others.
    const visits = await sendVisits(store, projectId, deviceId);
    report.visits = visits.sent;
    const done = (await store.cases(projectId)).filter((c) => c.status === 'done');
    if (done.length) {
      await api(`/projects/${projectId}/capi/checkin`, {
        method: 'POST',
        body: { deviceId, caseIds: done.map((c) => c.caseId) },
      });
      for (const c of done) await store.removeCase(c.caseId);
      report.checkedIn = done.length;
    }
    // Cases not started here move to the version in use of their questionnaire (one published,
    // or retired, since they came): after the starts above were sent, so an interview begun
    // offline on the older version is still taken. Without an answer they keep what they have.
    const waiting = (await store.cases(projectId)).filter(
      (c) => !c.interviewId && c.status === 'ready',
    );
    if (waiting.length) {
      const moved = await api<RefreshResponse>(`/projects/${projectId}/capi/refresh`, {
        method: 'POST',
        body: {
          deviceId,
          cases: waiting.map((c) => ({ caseId: c.caseId, versionId: c.questionnaireVersionId })),
        },
      }).catch((e: unknown) => {
        noteIfRevoked(e);
        return null;
      });
      if (moved) {
        for (const v of moved.versions) await store.putVersion(v);
        for (const m of moved.cases) {
          const now = await store.getCase(m.caseId);
          // Started meanwhile: the interview keeps the version it began with.
          if (!now || now.interviewId) continue;
          await store.patchCase(m.caseId, {
            questionnaireVersionId: m.questionnaireVersionId,
            context: m.context,
          });
          report.updated++;
          const n = moved.versions.find((v) => v.id === m.questionnaireVersionId)?.version ?? null;
          if (n !== null && (report.updatedTo === null || n > report.updatedTo))
            report.updatedTo = n;
        }
      }
    }
    for (const [id, code] of Object.entries(report.problems)) {
      const c = cases.find((x) => x.interviewId === id);
      if (c) await store.patchCase(c.caseId, { problem: code });
    }
    // The server notes this device's synchronisation, for the supervisors' view (169), and
    // says which projects this device holds something of are closed. Only bookkeeping: the
    // work above is done whether or not this last note gets through.
    const noticed = Object.keys(await store.metaWith<ClosedNotice>('closed:'));
    const held = [...new Set([...(await store.projectsHeld()), ...noticed])]
      .filter((p) => p !== projectId)
      .slice(0, 100);
    const note = await api<{ closedProjects?: string[] }>('/interviews/sync', {
      method: 'POST',
      body: { deviceId, projectId, interviews: [], ...(held.length ? { projectIds: held } : {}) },
    }).catch((e: unknown) => {
      noteIfRevoked(e);
      return null;
    });
    await store.setMeta(`lastSync:${projectId}`, report.at);
    if (note) {
      const closed = new Set((note.closedProjects ?? []).map((p) => p.toLowerCase()));
      // Only now, with everything above sent: what is left of a closed project goes.
      for (const p of [projectId, ...held])
        if (closed.has(p.toLowerCase())) {
          const n = await settleClosedProject(store, p, deviceId, report.at);
          if (n) report.closed.push(n);
        } else {
          // Reopened since: the notice no longer holds.
          await store.deleteMeta(`closed:${p}`);
        }
    }
    return report;
  });
}

let sweeping: Promise<string[]> | null = null;

/**
 * Asks the server which projects this device holds something of are closed, and syncs each of
 * them as "My device" does: everything waiting is sent first, then what is left of the project
 * is removed (or kept, with a notice, when it cannot be sent). For someone who no longer sees a
 * closed project, so never opens its device page. Resolves to the closed projects; quietly does
 * nothing without a connection, offline storage or the right to send interviews.
 */
export function sweepClosedProjects(): Promise<string[]> {
  sweeping ??= (async () => {
    if (typeof indexedDB === 'undefined' || navigator.onLine === false) return [];
    const found = await withStore(async (store) => {
      const held = (await store.projectsHeld()).slice(0, 100);
      return held.length ? { held, deviceId: await store.deviceId() } : null;
    });
    if (!found) return [];
    const note = await api<{ closedProjects?: string[] }>('/interviews/sync', {
      method: 'POST',
      body: { deviceId: found.deviceId, interviews: [], projectIds: found.held },
    });
    const closed = found.held.filter((p) => (note.closedProjects ?? []).includes(p.toLowerCase()));
    for (const p of closed) await syncDevice(p);
    return closed;
  })()
    .catch(() => [])
    .finally(() => {
      sweeping = null;
    });
  return sweeping;
}

/** Gives back cases not started on this device (not one with a visit still to send). */
export function returnCases(projectId: string, caseIds: string[]) {
  return withStore(async (store) => {
    for (const id of caseIds) {
      const c = await store.getCase(id);
      if (c && unsentVisits(c).length)
        throw new DeviceError('UNSENT_ON_DEVICE', 'Interviews on this device are not sent yet');
    }
    const deviceId = await store.deviceId();
    await api(`/projects/${projectId}/capi/checkin`, {
      method: 'POST',
      body: { deviceId, caseIds },
    });
    for (const id of caseIds) await store.removeCase(id);
  });
}

/** The device's view of a project: downloaded cases, what waits to be sent, the last sync. */
export function deviceState(projectId: string) {
  return withStore(async (store) => {
    const cases = await store.cases(projectId);
    const locals = await store.all();
    const waiting = locals.filter((l) => l.meta?.projectId === projectId && hasUnsent(l)).length;
    return {
      cases,
      waiting,
      /** Visits without an interview made here and not sent yet. */
      visitsWaiting: cases.reduce((n, c) => n + unsentVisits(c).length, 0),
      /** Projects found closed, this one first: what was removed from the device or kept. */
      closed: Object.values(await store.metaWith<ClosedNotice>('closed:')).sort(
        (a, b) => Number(b.projectId === projectId) - Number(a.projectId === projectId),
      ),
      lastSync: await store.getMeta<string>(`lastSync:${projectId}`),
      projectName: cases[0]?.projectName ?? (await store.getMeta<string>(`project:${projectId}`)),
    };
  });
}

/** Records a visit without an interview on a downloaded case; it is sent on the next sync. */
export function recordVisit(caseId: string, input: VisitInput) {
  return withStore((store) => recordVisitIn(store, caseId, input));
}

export function rememberProject(projectId: string, name: string) {
  return withStore((store) => store.setMeta(`project:${projectId}`, name));
}

/** Notes what the server says of cases on this device (deadline, priority) for offline use. */
export function noteCaseDetails(
  details: { caseId: string; dueAt: string | null; priority: number }[],
) {
  return withStore(async (store) => {
    for (const d of details) {
      const c = await store.getCase(d.caseId);
      if (c && (c.dueAt !== d.dueAt || c.priority !== d.priority))
        await store.patchCase(d.caseId, { dueAt: d.dueAt, priority: d.priority });
    }
  });
}

/**
 * Recording segments waiting for upload (the audio database, `audio.ts`), without creating
 * that database when it does not exist.
 */
async function recordingsWaiting(): Promise<number> {
  const user = currentDeviceUser();
  // The person's own recordings, and those of the time before not yet moved there (M10).
  const names = [...(user ? [audioDbName(user)] : []), LEGACY_AUDIO_DB];
  let n = 0;
  for (const name of names) n += await segmentsIn(name);
  return n;
}

async function segmentsIn(name: string): Promise<number> {
  const db = await openExisting(name);
  if (!db) return 0;
  try {
    if (!db.objectStoreNames.contains('segments')) return 0;
    return await new Promise<number>((resolve) => {
      const count = db.transaction('segments', 'readonly').objectStore('segments').count();
      count.onsuccess = () => resolve(count.result);
      count.onerror = () => resolve(0);
    });
  } finally {
    db.close();
  }
}

/**
 * What this device holds, all projects together: interviews not yet sent, recordings not yet
 * uploaded and cases.
 */
export function deviceSummary() {
  return withStore(async (store) => ({
    // Interviews and visits without an interview not sent yet.
    unsent:
      (await store.all()).filter(hasUnsent).length +
      (await store.allCases()).reduce((n, c) => n + unsentVisits(c).length, 0),
    recordings: await recordingsWaiting(),
    cases: (await store.allCases()).length,
  }));
}

/**
 * Gives back every case on this device and forgets the offline data (personal data included).
 * Needs the connection, and nothing unsent: the store refuses to throw an interview away. Cases
 * the server does not release (another person's, say) stay, and the data is then kept.
 */
export function clearDevice() {
  return withStore(async (store) => {
    if (
      (await store.all()).some(hasUnsent) ||
      (await store.allCases()).some((c) => unsentVisits(c).length) ||
      (await recordingsWaiting())
    )
      throw new DeviceError('UNSENT_ON_DEVICE', 'Interviews on this device are not sent yet');
    const deviceId = await store.deviceId();
    const byProject = new Map<string, string[]>();
    for (const c of await store.allCases())
      byProject.set(c.projectId, [...(byProject.get(c.projectId) ?? []), c.caseId]);
    let kept = 0;
    for (const [projectId, caseIds] of byProject) {
      const r = await api<{ checkedIn: string[] }>(`/projects/${projectId}/capi/checkin`, {
        method: 'POST',
        body: { deviceId, caseIds },
      });
      const back = new Set(r.checkedIn);
      // Released cases leave at once, so a later failure leaves no case here the server freed.
      for (const id of caseIds) if (back.has(id)) await store.removeCase(id);
      kept += caseIds.filter((id) => !back.has(id)).length;
    }
    if (kept) throw new DeviceError('CASES_NOT_RETURNED', 'Some cases could not be given back');
    await store.clearAll();
  });
}

/** What the server says of this device (M10). */
export interface DeviceStatus {
  revoked: boolean;
  /** Days the app may open offline since the person last signed in with the server. */
  offlineDays: number;
}

/**
 * Asks the server whether this device was marked lost or revoked (M10), at the app's start and
 * when the connection comes back. Only for a person who keeps something on this browser (their
 * database exists): no database is made by asking. Null without a connection or an answer.
 */
export async function checkDevice(): Promise<DeviceStatus | null> {
  const user = currentDeviceUser();
  if (!user || typeof indexedDB === 'undefined') return null;
  const db = await openExisting(userDbName(user));
  if (!db) return null;
  let deviceId: string | undefined;
  try {
    if (db.objectStoreNames.contains('meta'))
      deviceId = await new Promise<string | undefined>((resolve) => {
        const r = db.transaction('meta', 'readonly').objectStore('meta').get('deviceId');
        r.onsuccess = () => resolve(r.result as string | undefined);
        r.onerror = () => resolve(undefined);
      });
  } finally {
    db.close();
  }
  if (!deviceId) return null;
  try {
    return await api<DeviceStatus>('/devices/status', { method: 'POST', body: { deviceId } });
  } catch (e) {
    noteIfRevoked(e);
    return null;
  }
}

/**
 * Deletes everything this browser keeps for offline work of a person whose device was marked
 * lost or revoked (M10): their cases, answers, outbox and recordings, sent or not (unsent work
 * of a lost device is lost by design), and the shared data of the time before. Then tells the
 * server, which notes it in the activity log. Never throws: a database another tab holds open
 * goes as soon as that tab lets it (each closes on the request).
 */
export async function wipeDevice(userId: string): Promise<void> {
  // From now on nothing opens this person's data (a page still loading would make it again),
  // and a sweep under way ends first.
  stopDeviceUser(userId);
  await sweeping;
  let deviceId: string | undefined;
  const db = await openExisting(userDbName(userId));
  if (db) {
    try {
      if (db.objectStoreNames.contains('meta'))
        deviceId = await new Promise<string | undefined>((resolve) => {
          const r = db.transaction('meta', 'readonly').objectStore('meta').get('deviceId');
          r.onsuccess = () => resolve(r.result as string | undefined);
          r.onerror = () => resolve(undefined);
        });
    } finally {
      db.close();
    }
  }
  await Promise.all(
    [userDbName(userId), audioDbName(userId), LEGACY_DB, LEGACY_AUDIO_DB].map((n) =>
      dropDatabase(n, 10_000),
    ),
  );
  if (deviceId)
    await api('/devices/wiped', { method: 'POST', body: { deviceId } }).catch(() => undefined);
}
