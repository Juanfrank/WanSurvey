import {
  Inject,
  Injectable,
  Logger,
  type BeforeApplicationShutdown,
  type MessageEvent,
} from '@nestjs/common';
import {
  evaluate,
  truthy,
  type CompiledQuestionnaire,
  type Scope,
  type Value,
} from '@wansurvey/logic';
import { caseExpiryOf, must, projectSettings } from '@wansurvey/schema';
import { Observable, type Subscriber } from 'rxjs';
import { LIVE_REPO, type LiveRepo, type LiveTx } from './live-repo.js';
import { loadConfig } from '../config.js';
import { BUS, projectChannel, type Bus } from '../jobs/bus.js';
import { localDay } from '../stats/zoned-day.js';
import { orNotFound } from '../common/errors.js';
import { limitOrThrow } from '../common/errors.js';

/** Minutes without activity after which an interviewer no longer shows as working. */
const ACTIVE_MINUTES = 5;
const HEARTBEAT_MS = 15_000;
/**
 * How long a dashboard waits before reconnecting a stream that broke (the SSE `retry:` field,
 * L22): browsers default to about 3 s, and every open dashboard comes back at once after a
 * restart or a deploy.
 */
/**
 * A version's quotas. Versions compiled by an older release are stored without the field, so
 * it is read as optional (the type of a fresh compile says it is always there).
 */
const storedQuotas = (compiled: { quotas?: CompiledQuestionnaire['quotas'] }) =>
  compiled.quotas ?? [];

export const RECONNECT_MS = 10_000;
/**
 * A stream ends after this long and the browser's EventSource opens it again: a dashboard left
 * open for days does not hold its connection, or its place under the limits, for ever. Each one
 * ends somewhere in the last `STREAM_JITTER_MS` of it, so dashboards that opened together (after a
 * restart) do not all reconnect at the same second again.
 */
export const STREAM_MAX_MS = 30 * 60_000;
export const STREAM_JITTER_MS = 5 * 60_000;
/** A place taken by a stream that Nest never subscribed to (its client left first) comes back. */
const UNSUBSCRIBED_MS = 30_000;
/** Figures that are not announced (case outcomes, invitations) are re-read this often. */
const REFRESH_MS = 60_000;
/** Bursts of changes produce one snapshot. */
/** How long a computed snapshot is served to other viewers of the same project. */
const SHARE_MS = 1_000;
/** Bursts of changes (a wave of submissions) produce one snapshot per this window. */
const DEBOUNCE_MS = 1_000;
/** Flagged interviews awaiting review from one interviewer that make a risk. */
const REPEATED_FLAGS = 3;
/** Cases whose deadline falls within this many hours are at risk. */
const SOON_HOURS = 48;

/**
 * Variables from saved answers and the sample fields the interview ran with, enough to tell
 * which quota cell an interview is in.
 */
function answersScope(
  answers: Record<string, unknown>,
  sample: Record<string, unknown>,
  mode: string,
): Scope {
  return {
    // Unknown names stay undefined, so `case.x` and `mode` resolve as in the interview.
    get: (name) => (Object.hasOwn(answers, name) ? (answers[name] as Value) : undefined),
    namespace: (ns) => (ns === 'case' ? sample : undefined),
    rowIndex: () => null,
    rowScope: () => null,
    label: () => null,
    mode,
    today: new Date().toISOString().slice(0, 10),
  };
}

/** Sample fields an expression reads (`case.region`). */
function caseFields(node: unknown, out: string[] = []): string[] {
  if (!node || typeof node !== 'object') return out;
  const n = node as { type?: string; object?: { type?: string; name?: string }; property?: string };
  if (n.type === 'member' && n.object?.type === 'var' && n.object.name === 'case' && n.property)
    out.push(n.property);
  for (const v of Object.values(node)) if (v && typeof v === 'object') caseFields(v, out);
  return out;
}

export interface LiveSnapshot {
  at: string;
  target: number | null;
  completes: number;
  byMode: Record<string, number>;
  byDay: { day: string; completes: number }[];
  /** Today in the project's time zone, and the planned fieldwork dates (when set). */
  plan: { today: string; startsOn: string | null; endsOn: string | null };
  quotas: { id: string; name: string; max: number; target: number | null; count: number }[];
  field: {
    cases: number;
    byStatus: Record<string, number>;
    byDisposition: Record<string, number>;
    callbacksDue: number;
  };
  funnel: {
    total: number;
    sent: number;
    opened: number;
    started: number;
    completed: number;
    bounced: number;
  } | null;
  /**
   * Who is interviewing now, with case ids. `null` for viewers who do not follow the team
   * (`metrics.team`), such as external clients: see `forViewer`.
   */
  active:
    | {
        userId: string;
        name: string;
        mode: string;
        caseId: string | null;
        externalId: string | null;
        lastAt: string;
      }[]
    | null;
}

/**
 * The snapshot as one viewer may see it: interviewers' names, user ids and the cases they are
 * on only for those who follow the team (`metrics.team`). A client watching their study
 * (`dashboards.read` alone) sees the figures, not the people.
 */
export function forViewer(snap: LiveSnapshot, team: boolean): LiveSnapshot {
  return team ? snap : { ...snap, active: null };
}

/**
 * The live dashboard (M2): a snapshot of fieldwork, sent over Server-Sent Events when the
 * stats job announces a change, re-read every minute, with a heartbeat that keeps proxies
 * from closing the connection.
 */
@Injectable()
export class LiveService implements BeforeApplicationShutdown {
  private readonly logger = new Logger('Live');
  /** The open streams, ended at shutdown (an open stream would keep the server from closing). */
  private readonly streams = new Set<Subscriber<MessageEvent>>();
  /**
   * Places taken under the limits, in all (`LIVE_STREAMS_MAX`) and per person
   * (`LIVE_STREAMS_PER_USER`): taken when a stream is granted, before it is subscribed to, so
   * requests arriving together cannot all get past the check.
   */
  private taken = 0;
  private readonly perUser = new Map<string, number>();

  constructor(
    @Inject(LIVE_REPO) private readonly repo: LiveRepo,
    @Inject(BUS) private readonly bus: Bus,
  ) {}

  /** One snapshot in its own transaction (the endpoint behind the dashboard's first paint). */
  snapshotOf(tenantId: string, projectId: string) {
    return this.repo.inTenant(tenantId, (t) => this.snapshot(t, projectId));
  }

  async snapshot(tx: LiveTx, projectId: string): Promise<LiveSnapshot> {
    const t = tx;
    const p = await t.project(projectId);
    const fieldwork = projectSettings(p?.settings).fieldwork;
    const target = fieldwork.targetCompletes;

    const modes = await t.modeTotals(projectId);
    const byMode = Object.fromEntries(modes.map((r) => [r.mode, r.n]));
    const completes = modes.reduce((a, r) => a + r.n, 0);

    const days = await t.recentDays(projectId, p?.timezone ?? 'UTC');

    // Quota cells of the latest version of each questionnaire, each counted over the
    // interviews of its own questionnaire.
    const versions = await t.latestVersions(projectId);
    const quotaDefs = versions.flatMap((v) =>
      storedQuotas(v.compiled).map((quota) => ({ ...quota, qid: v.qid })),
    );
    const quotas = quotaDefs.map((q) => ({
      id: q.id,
      name: q.name,
      max: q.max,
      target: q.target ?? null,
      count: 0,
    }));
    if (quotaDefs.length) {
      const refs = [...new Set(quotaDefs.flatMap((q) => q.expr.refs))];
      const fields = [...new Set(quotaDefs.flatMap((q) => caseFields(q.expr.ast)))];
      const rows = await t.quotaRows(projectId, refs, fields);
      for (const r of rows) {
        const scope = answersScope(r.a ?? {}, r.c ?? {}, r.mode);
        quotaDefs.forEach((q, i) => {
          if (q.qid === r.qid && q.expr.ast && truthy(evaluate(q.expr.ast, scope)))
            must(quotas[i], `quota cell ${i}`).count++;
        });
      }
    }

    const status = await t.caseStatuses(projectId);
    const byStatus: Record<string, number> = {};
    const byDisposition: Record<string, number> = {};
    for (const r of status) {
      byStatus[r.status] = (byStatus[r.status] ?? 0) + r.n;
      // Final results only: an open case's disposition (a no-answer of a case still assigned)
      // is provisional, and would make the results outnumber the finalised cases.
      if (r.disposition && r.status === 'finalised')
        byDisposition[r.disposition] = (byDisposition[r.disposition] ?? 0) + r.n;
    }
    const due = await t.callbacksDue(projectId);
    const f = await t.funnel(projectId);
    const active = await t.activeInterviewers(projectId, ACTIVE_MINUTES);

    return {
      at: new Date().toISOString(),
      target,
      completes,
      byMode,
      byDay: days.map((d) => ({ day: d.day, completes: d.n })),
      plan: {
        today: localDay(new Date(), p?.timezone ?? 'UTC'),
        startsOn: fieldwork.startsOn,
        endsOn: fieldwork.endsOn,
      },
      quotas,
      field: {
        cases: status.reduce((a, r) => a + r.n, 0),
        byStatus,
        byDisposition,
        callbacksDue: due,
      },
      funnel: f.total ? f : null,
      active: active.map((a) => ({ ...a, lastAt: new Date(a.lastAt).toISOString() })),
    };
  }

  /**
   * Fieldwork risks for supervisors (not in the shared snapshot, which clients also see):
   * interviewers whose interviews awaiting review carry repeated quality flags, and cases
   * whose deadline falls within the next 48 hours.
   */
  risks(tenantId: string, projectId: string) {
    return this.repo.inTenant(tenantId, async (t) => {
      const p = orNotFound(await t.project(projectId), 'Project not found');
      const rule = caseExpiryOf(projectSettings(p.settings).fieldwork);
      if (rule) await t.refreshDue(projectId, 'rule');
      const interviewers = (await t.flaggedByInterviewer(projectId)).filter(
        (r) => r.flagged >= REPEATED_FLAGS,
      );
      return {
        repeatedFlags: REPEATED_FLAGS,
        interviewers,
        expiringSoon: rule === null ? null : await t.expiringWithin(projectId, SOON_HOURS),
        soonHours: SOON_HOURS,
      };
    });
  }

  /** Snapshots being computed, and the last ones, per organisation and project. */
  private readonly inFlight = new Map<string, Promise<LiveSnapshot>>();
  private readonly recent = new Map<string, { at: number; snap: LiveSnapshot }>();

  /**
   * One snapshot shared by every open dashboard of a project in this process: a change wakes
   * all of them at once, and N viewers would otherwise run N identical queries. Requests that
   * arrive while one is being computed wait for it; a result serves for a second.
   */
  private shared(tenantId: string, projectId: string) {
    const key = `${tenantId}:${projectId}`;
    const r = this.recent.get(key);
    if (r && Date.now() - r.at < SHARE_MS) return Promise.resolve(r.snap);
    let p = this.inFlight.get(key);
    if (!p) {
      // Dated when the read began: a change committed while it ran (here or in another process,
      // whose notice comes after) is not hidden behind a snapshot that may predate it.
      const began = Date.now();
      p = this.repo
        .inTenant(tenantId, (t) => this.snapshot(t, projectId))
        .then((snap) => {
          this.recent.set(key, { at: began, snap });
          return snap;
        })
        .finally(() => {
          this.inFlight.delete(key);
          // Nothing is kept for a project once its second has passed.
          for (const [k, v] of this.recent)
            if (Date.now() - v.at >= SHARE_MS) this.recent.delete(k);
        });
      this.inFlight.set(key, p);
    }
    return p;
  }

  /**
   * The SSE stream: a snapshot now, after each announced change, and every minute; it ends after
   * `STREAM_MAX_MS`. 429 TOO_MANY_STREAMS when `userId` already has `LIVE_STREAMS_PER_USER` open in
   * this process, or the process `LIVE_STREAMS_MAX` (these streams are not counted by load
   * shedding, so without a limit they could take every file descriptor).
   */
  stream(
    tenantId: string,
    projectId: string,
    team: boolean,
    userId: string,
  ): Observable<MessageEvent> {
    const { LIVE_STREAMS_PER_USER, LIVE_STREAMS_MAX } = loadConfig();
    limitOrThrow(
      this.taken >= LIVE_STREAMS_MAX || (this.perUser.get(userId) ?? 0) >= LIVE_STREAMS_PER_USER,
      {
        code: 'TOO_MANY_STREAMS',
        message: 'Too many live dashboards are open; close some of them and try again',
      },
    );
    this.taken++;
    this.perUser.set(userId, (this.perUser.get(userId) ?? 0) + 1);
    let held = true;
    const release = () => {
      if (!held) return;
      held = false;
      this.taken--;
      const left = (this.perUser.get(userId) ?? 1) - 1;
      if (left > 0) this.perUser.set(userId, left);
      else this.perUser.delete(userId);
    };
    const unclaimed = setTimeout(release, UNSUBSCRIBED_MS);
    unclaimed.unref();
    return new Observable<MessageEvent>((sub) => {
      clearTimeout(unclaimed);
      let timer: ReturnType<typeof setTimeout> | null = null;
      let closed = false;
      this.streams.add(sub);
      const send = async () => {
        timer = null;
        try {
          const snap = await this.shared(tenantId, projectId);
          if (!closed)
            sub.next({ type: 'snapshot', data: forViewer(snap, team), retry: RECONNECT_MS });
        } catch (e) {
          // The details go to the log; the dashboard only learns that this update failed.
          this.logger.warn(`Live snapshot failed for ${projectId}: ${(e as Error).message}`);
          if (!closed)
            sub.next({ type: 'error', data: { code: 'SNAPSHOT_FAILED' }, retry: RECONNECT_MS });
        }
      };
      const soon = () => {
        if (!timer) timer = setTimeout(() => void send(), DEBOUNCE_MS);
      };
      void send();
      const off = this.bus.subscribe(projectChannel(projectId), soon);
      const refresh = setInterval(soon, REFRESH_MS);
      const beat = setInterval(
        () =>
          sub.next({
            type: 'heartbeat',
            data: { at: new Date().toISOString() },
            retry: RECONNECT_MS,
          }),
        HEARTBEAT_MS,
      );
      // Completing ends the response; the browser reconnects (to any instance) on its own.
      const expiry = setTimeout(
        () => sub.complete(),
        STREAM_MAX_MS - Math.random() * STREAM_JITTER_MS,
      );
      return () => {
        closed = true;
        this.streams.delete(sub);
        release();
        clearTimeout(expiry);
        off();
        clearInterval(refresh);
        clearInterval(beat);
        if (timer) clearTimeout(timer);
      };
    });
  }

  /**
   * Shutdown: every open stream ends (its response is completed), so closing the HTTP server does
   * not wait for them. The dashboards' EventSource reconnects on its own, to a running instance.
   */
  beforeApplicationShutdown() {
    const n = this.streams.size;
    for (const sub of [...this.streams]) sub.complete();
    if (n) this.logger.log(`Shutdown: ${n} live dashboard streams ended`);
  }
}
