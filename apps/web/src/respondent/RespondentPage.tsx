import {
  createInterview,
  respondentFromCase,
  type ChangeEvent,
  type CompiledQuestionnaire,
  type InterviewSession,
  type InterviewState,
} from '@wansurvey/logic';
import { InterviewRunner, pick } from '@wansurvey/renderer';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, ApiError } from '../api.js';
import {
  alignCopy,
  InterviewStore,
  RESPONDENT_DB,
  MemoryStore,
  serverCopy,
  type LocalStore,
  type NewOp,
} from '../interview/store.js';
import { useOneTab } from '../interview/one-tab.js';
import { RESPONDENT_BATCH, Syncer, type SyncResult } from '../interview/sync.js';
import { forgetOpenLinkToken } from './open-link-store.js';
import { respondentText } from './text.js';
import { themeStyle, type Branding } from './theme.js';

interface RespondentPayload {
  interview: {
    id: string;
    language: string;
    status: string;
    startedAt: string;
    state: Partial<InterviewState>;
    stateVersion?: number;
    ownState?: boolean;
    activeMs: number;
    totalMs: number;
  };
  /** `params`: the link's parameters (`?sede=2`), as the server kept them for this interview. */
  context: { case: Record<string, unknown>; params?: Record<string, string> };
  compiled: CompiledQuestionnaire;
  lastSeq: number;
  completion: { message: string; redirectUrl: string };
  /** The project's look: colours, type, corners and logo (project settings). */
  branding?: Branding;
  /** How dates are written in the form: the organisation's regional format (null: the language's). */
  formatLocale?: string | null;
}

type AnswerOp = Extract<NewOp, { kind: 'answer' }>;

/** A pause in typing after which the text typed so far is recorded and sent. */
const TYPING_PAUSE_MS = 600;

/** A respondent typing in a text: a change of a text by them, and nothing else with it. */
const isTyping = (e: ChangeEvent) =>
  e.source === 'respondent' &&
  !e.reason &&
  typeof e.newValue === 'string' &&
  (e.oldValue === null || typeof e.oldValue === 'string');

const toOp = (e: ChangeEvent): AnswerOp => ({
  kind: 'answer',
  variable: e.key,
  oldValue: e.oldValue ?? null,
  newValue: e.newValue ?? null,
  at: new Date().toISOString(),
  source: e.source,
  reason: e.reason ?? null,
});

const hasState = (s: unknown): s is Partial<InterviewState> =>
  !!s && typeof s === 'object' && Object.keys(s).length > 0;

/**
 * The respondent's survey (`/s/$token`): the link is the credential. Pages on wide screens,
 * one question per page on phones; every change is kept on the device and sent at once, so a
 * respondent can stop and come back with the same link, on any device.
 */
export type ClosedReason =
  | 'notFound'
  | 'closed'
  | 'unavailable'
  | 'ended'
  | 'failed'
  | 'linkExpired'
  | 'linkRevoked'
  | 'projectClosed'
  | 'projectNotOpen'
  | 'openLinkFull';

/** Why a survey cannot be opened, in the respondent's words. */
export function closedReason(e: unknown): ClosedReason {
  if (!(e instanceof ApiError)) return 'failed';
  if (e.status === 404) return 'notFound';
  // An open link that has started all the interviews it takes today.
  if (e.code === 'OPEN_LINK_LIMIT') return 'openLinkFull';
  // The project is still being set up (409): the survey opens later.
  if (e.code === 'PROJECT_NOT_OPEN') return 'projectNotOpen';
  if (e.status !== 410) return 'failed';
  return e.code === 'QUESTIONNAIRE_DISABLED'
    ? 'unavailable'
    : e.code === 'QUESTIONNAIRE_COMPLETED'
      ? 'ended'
      : e.code === 'LINK_EXPIRED'
        ? 'linkExpired'
        : e.code === 'LINK_REVOKED'
          ? 'linkRevoked'
          : e.code === 'PROJECT_CLOSED'
            ? 'projectClosed'
            : 'closed';
}

/**
 * The link was withdrawn or expired, or the project closed, while the survey was open: said as
 * when it is opened.
 */
const linkClosed = (e: unknown): ClosedReason | null =>
  e instanceof ApiError &&
  (e.code === 'LINK_EXPIRED' ||
    e.code === 'LINK_REVOKED' ||
    e.code === 'PROJECT_CLOSED' ||
    e.code === 'PROJECT_NOT_OPEN')
    ? closedReason(e)
    : null;

export function RespondentPage({ token }: { token: string }) {
  // Open in another tab of this browser: one tab at a time answers it (I6).
  const turn = useOneTab(`respondent:${token}`);
  if (turn === 'held') return <RespondentSurvey key={token} token={token} />;
  // The survey's language is known once it opens: until then, the browser's.
  const t = respondentText(navigator.language || 'es');
  return (
    <Shell title="" bare>
      {turn === 'waiting' ? <p role="status">{t.otherTab}</p> : <p aria-busy="true">{t.loading}</p>}
    </Shell>
  );
}

function RespondentSurvey({ token }: { token: string }) {
  const [payload, setPayload] = useState<RespondentPayload | null>(null);
  const [session, setSession] = useState<InterviewSession | null>(null);
  const [error, setError] = useState<ClosedReason | null>(null);
  const [save, setSave] = useState<'saved' | 'saving' | 'offline' | 'full'>('saved');
  const [phase, setPhase] = useState<'answering' | 'sending' | 'done' | 'already'>('answering');
  const [problem, setProblem] = useState('');
  /** This device's storage failed: the answers are only in this page until sent. */
  const [inMemory, setInMemory] = useState(false);
  const [, setTick] = useState(0);
  const ref = useRef<{
    store: LocalStore;
    syncer: Syncer;
    session: InterviewSession;
    writes: Promise<unknown>;
    lastKey: string | null;
  } | null>(null);
  /**
   * The text being typed, kept as one change until a pause or another change (L3): recorded at
   * each keystroke, a long answer would be sent and kept once per letter, in full each time.
   */
  const typing = useRef<{ op: AnswerOp; timer: ReturnType<typeof setTimeout> } | null>(null);
  const takeTyping = useCallback((): NewOp[] => {
    const t = typing.current;
    if (!t) return [];
    clearTimeout(t.timer);
    typing.current = null;
    return [t.op];
  }, []);

  /** Opens the survey for this device (which takes it over from any other). */
  const open = useCallback(
    (deviceId: string) =>
      api<RespondentPayload>(
        `/public/s/${token}?device=${encodeURIComponent(deviceId)}` +
          (window.location.search
            ? `&params=${encodeURIComponent(window.location.search.slice(1))}`
            : ''),
      ),
    [token],
  );
  const send = useCallback(
    async (body: unknown, keepalive = false): Promise<SyncResult> => {
      const b = body as { deviceId: string; interviews: Record<string, unknown>[] };
      const [first] = b.interviews;
      if (!first) throw new Error('Expected the interview to sync');
      const { id: _id, ...item } = first;
      return api<SyncResult>(`/public/s/${token}/sync`, {
        method: 'POST',
        body: { deviceId: b.deviceId, ...item },
        keepalive,
      });
    },
    [token],
  );

  useEffect(() => {
    let store: LocalStore | null = null;
    let cancelled = false as boolean; // set by the cleanup while loading
    void (async () => {
      try {
        // A browser that cannot store data (or refuses to) still answers, from memory.
        store = await InterviewStore.open(RESPONDENT_DB).catch(() => {
          setInMemory(true);
          return new MemoryStore();
        });
        const deviceId = await store.deviceId();
        const p = await open(deviceId);
        if (cancelled) return;
        document.documentElement.lang = p.interview.language;
        if (p.interview.status !== 'in_progress') {
          forgetOpenLinkToken(token);
          setPayload(p);
          setPhase('already');
          return;
        }
        const id = p.interview.id;
        // The link may have been answered on another device since this one last had it: the
        // server's copy wins unless this device has its own changes on the same state to send.
        const kept = await alignCopy(store, serverCopy(p));
        const state = hasState(kept?.state) ? kept.state : p.interview.state;
        const s = createInterview(p.compiled, {
          mode: 'CAWI',
          language: p.interview.language,
          seed: id,
          now: () => new Date(p.interview.startedAt),
          context: {
            case: p.context.case,
            respondent: respondentFromCase(p.context.case),
            params: p.context.params ?? {},
          },
          ...(hasState(state) ? { state: state } : {}),
        });
        s.drainEvents();
        ref.current = {
          store,
          syncer: respondentSyncer(store, deviceId, send),
          session: s,
          writes: Promise.resolve(),
          lastKey: s.currentKey(),
        };
        setPayload(p);
        setSession(s);
      } catch (e) {
        if (cancelled) return;
        // A completed questionnaire may continue in another one: go there.
        const next = e instanceof ApiError ? e.body.next : null;
        if (typeof next === 'string' && next.startsWith('/o/')) {
          window.location.replace(next);
          return;
        }
        setError(closedReason(e));
      }
    })();
    return () => {
      cancelled = true;
      store?.close();
    };
  }, [token, open, send]);

  const sync = useCallback(async () => {
    const r = ref.current;
    if (!r || !payload) return;
    await r.writes;
    if (!navigator.onLine) return setSave('offline');
    setSave('saving');
    try {
      // A send already under way answers for what it read before a later change was written;
      // if anything is still unacknowledged, send again rather than call it offline.
      // Each send carries at most RESPONDENT_BATCH changes: a long outbox (after a while
      // offline) goes in several, as long as each one gets further.
      let pending = true;
      let acked = -1;
      for (let attempt = 0; pending && attempt < 100; attempt++) {
        // A page in the background may be frozen or closed before the answer comes: the send
        // asks to outlive it (`api` grants that only within the browser's keepalive budget).
        await r.syncer.flush([payload.interview.id], {
          force: true,
          keepalive: document.visibilityState === 'hidden',
        });
        // Answered meanwhile on another device: show the survey as the server has it now.
        if (r.syncer.problems.get(payload.interview.id) === 'STALE_STATE')
          return window.location.reload();
        const local = await r.store.get(payload.interview.id);
        pending = !!local && local.seq > local.acked;
        const progressed = !!local && local.acked > acked;
        acked = local?.acked ?? acked;
        if (attempt >= 2 && !progressed) break;
      }
      setSave(pending ? 'offline' : 'saved');
    } catch (e) {
      const closed = linkClosed(e);
      if (closed) setError(closed);
      else if (e instanceof ApiError && e.code === 'RESPONDENT_QUOTA') setSave('full');
      else setSave('offline');
    }
  }, [payload]);

  /**
   * This device's storage failed: the page goes on with a copy in memory, under a device id of
   * its own that the survey is handed over to, so its answers still reach the server.
   */
  const toMemory = useCallback(async () => {
    // Checked here rather than with `must`: @wansurvey/schema stays out of the respondent's page.
    const r = ref.current;
    if (!r) throw new Error('Expected the open survey');
    const mem = new MemoryStore();
    const device = await mem.deviceId();
    const p = await open(device);
    const id = p.interview.id;
    await mem.adopt(id, {
      seq: p.lastSeq,
      acked: p.lastSeq,
      state: r.session.state(),
      position: null,
      activeMs: 0,
      totalMs: 0,
      ...(p.interview.stateVersion !== undefined ? { base: p.interview.stateVersion } : {}),
    });
    r.store = mem;
    r.syncer = respondentSyncer(mem, device, send);
  }, [open, send]);

  useEffect(() => {
    const back = () => void sync();
    window.addEventListener('online', back);
    const timer = setInterval(back, 10_000);
    return () => {
      window.removeEventListener('online', back);
      clearInterval(timer);
    };
  }, [sync]);

  /** Keeps these changes on the device with the survey's snapshot now, then sends them. */
  const record = useCallback(
    (ops: NewOp[]) => {
      const r = ref.current;
      if (!r || !payload || !ops.length) return;
      const s = r.session;
      const snapshot = { state: s.state(), position: s.currentKey(), activeMs: 0, totalMs: 0 };
      const id = payload.interview.id;
      // A failed write does not stop the ones after it: the page goes on in memory (or tries
      // again with the next change, when even that cannot be set up).
      r.writes = r.writes
        .then(() => r.store.record(id, ops, snapshot))
        .catch(async () => {
          setInMemory(true);
          if (!(r.store instanceof MemoryStore)) await toMemory();
          await r.store.record(id, ops, snapshot);
        })
        .catch(() => setSave('offline'));
      // Sent once written (the send itself waits for the writes, so it is not chained to them).
      void r.writes.then(() => sync());
    },
    [payload, sync, toMemory],
  );

  const onChange = useCallback(() => {
    const r = ref.current;
    if (!r || !payload) return;
    const s = r.session;
    const events = s.drainEvents();
    const key = s.currentKey();
    // A keystroke in a text (on the same page) joins the typing under way.
    const [only] = events;
    const typed = events.length === 1 && only && key === r.lastKey && isTyping(only) ? only : null;
    const ops: NewOp[] = [];
    if (typing.current && typed?.key !== typing.current.op.variable) ops.push(...takeTyping());
    if (typed) {
      const t = typing.current;
      if (t) {
        clearTimeout(t.timer);
        t.op.newValue = typed.newValue ?? null;
        t.op.at = new Date().toISOString();
      }
      const op = t?.op ?? toOp(typed);
      typing.current = { op, timer: setTimeout(() => record(takeTyping()), TYPING_PAUSE_MS) };
    } else ops.push(...events.map(toOp));
    // Moving between pages is recorded too, so the position (and the end) reaches the server.
    if (key !== r.lastKey) {
      const at = new Date().toISOString();
      if (r.lastKey)
        ops.push({ kind: 'paradata', type: 'leave_question', at, payload: { key: r.lastKey } });
      if (key) ops.push({ kind: 'paradata', type: 'enter_question', at, payload: { key } });
      r.lastKey = key;
    }
    record(ops);
    setTick((n) => n + 1);
  }, [payload, record, takeTyping]);

  // Leaving the page (or hiding it) keeps what was being typed and sends what waits: a phone
  // may close a page in the background without another event. Hiding then closing raises both
  // events; the second finds the first's send under way, or nothing left to send.
  useEffect(() => {
    const keep = () => {
      record(takeTyping());
      void sync();
    };
    const hidden = () => document.visibilityState === 'hidden' && keep();
    window.addEventListener('pagehide', keep);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', keep);
      document.removeEventListener('visibilitychange', hidden);
    };
  }, [record, takeTyping, sync]);
  // A pause that ends after the page is gone records nothing.
  useEffect(
    () => () => {
      if (typing.current) clearTimeout(typing.current.timer);
    },
    [],
  );

  const t = respondentText(payload?.interview.language ?? document.documentElement.lang);

  const submit = async () => {
    const r = ref.current;
    if (!r) throw new Error('Expected the open survey');
    setPhase('sending');
    setProblem('');
    try {
      if (!payload) throw new Error('Expected the loaded survey');
      const { id } = payload.interview;
      record(takeTyping());
      await r.writes;
      await sync();
      const local = await r.store.get(id);
      await api(`/public/s/${token}/submit`, {
        method: 'POST',
        body: {
          deviceId: await r.store.deviceId(),
          seq: local?.seq ?? 0,
          path: r.session.pathKeys(),
        },
      });
      await r.store.remove(id);
      forgetOpenLinkToken(token);
      setPhase('done');
    } catch (e) {
      if (e instanceof ApiError && e.code === 'SUBMITTED') {
        forgetOpenLinkToken(token);
        setPhase('done');
      } else if (linkClosed(e)) setError(linkClosed(e));
      else {
        setProblem(t.sendFailed);
        setPhase('answering');
      }
    }
  };

  const title = payload
    ? (pick(payload.compiled.questionnaire.title, payload.interview.language) ?? '')
    : '';
  useEffect(() => {
    if (title) document.title = title;
  }, [title]);

  if (error)
    return (
      <Shell title="" bare>
        <p role="alert">{t[error]}</p>
      </Shell>
    );
  if (!payload) return <Shell title="">{<p aria-busy="true">{t.loading}</p>}</Shell>;
  if (phase === 'done' || phase === 'already') {
    const message = phase === 'already' ? t.already : payload.completion.message || t.thanks;
    return (
      <Shell title={title} branding={payload.branding}>
        <div className="flex flex-col items-start gap-4" data-testid="completed">
          <p className="text-lg font-medium" role="status">
            {message}
          </p>
          {payload.completion.redirectUrl ? (
            <a
              className="rounded-md bg-indigo-600 px-4 py-2 font-medium text-on-fill"
              href={payload.completion.redirectUrl}
            >
              {t.continue}
            </a>
          ) : null}
        </div>
      </Shell>
    );
  }
  if (!session)
    return (
      <Shell title={title} branding={payload.branding}>
        {<p aria-busy="true">{t.loading}</p>}
      </Shell>
    );
  const finished = session.status().state !== 'in_progress';
  return (
    <Shell
      title={title}
      branding={payload.branding}
      status={
        save === 'saving'
          ? t.saving
          : save === 'saved'
            ? t.saved
            : save === 'full'
              ? t.full
              : // Not on the server yet, and not on this device either.
                inMemory
                ? t.notKept
                : t.offline
      }
    >
      <InterviewRunner
        session={session}
        mode="CAWI"
        lang={payload.interview.language}
        formatLocale={payload.formatLocale ?? null}
        onChange={onChange}
      />
      {finished ? (
        <div className="mt-6 flex flex-col items-start gap-2 border-t border-slate-200 pt-4">
          <button
            type="button"
            className="rounded-md bg-indigo-600 px-5 py-2.5 font-medium text-on-fill disabled:bg-indigo-300"
            disabled={phase === 'sending'}
            onClick={() => void submit()}
          >
            {phase === 'sending' ? t.sending : t.send}
          </button>
          <p role="alert" className="empty:hidden text-red-ink-800">
            {problem}
          </p>
        </div>
      ) : null}
    </Shell>
  );
}

/** A respondent's syncer: sends of at most `RESPONDENT_BATCH` changes, as the server takes. */
const respondentSyncer = (
  store: LocalStore,
  deviceId: string,
  send: (body: unknown, keepalive: boolean) => Promise<SyncResult>,
) => new Syncer(store, deviceId, send, Date.now, RESPONDENT_BATCH);

/** A plain page for respondents: the survey's title and nothing of the staff application. */
export function Shell({
  title,
  status,
  children,
  embedded,
  branding,
  bare,
}: {
  title: string;
  status?: string;
  children: React.ReactNode;
  /** A message alone (the link cannot open): without a title, no band above it. */
  bare?: boolean;
  /** Inside the staff preview: no page landmarks, no full-screen height. */
  embedded?: boolean;
  branding?: Branding;
}) {
  const Heading = embedded ? 'p' : 'h1';
  const Body = embedded ? 'div' : 'main';
  const dark = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark';
  const logoAt = branding?.logo ? branding.theme.logo : 'hidden';
  const logo =
    branding?.logo && logoAt !== 'hidden' ? (
      // Named when the project gives a description (who is asking); decorative otherwise.
      <img
        src={branding.logo}
        alt={branding.theme.logoAlt ?? ''}
        className="h-10 w-auto max-w-[10rem] object-contain"
      />
    ) : null;
  return (
    <div
      className={`${embedded ? '' : 'min-h-screen'} bg-slate-50`}
      // In the public pages' column (respondent/entry.tsx) it fills what the privacy link leaves.
      data-respondent-shell=""
      style={themeStyle(branding?.theme, dark)}
      data-testid="respondent-shell"
    >
      {/* A message alone (`bare`: a link that no longer opens) has no empty white band above
          it; the header stays only for its status's announcements. */}
      <header
        className={
          bare && !title && !logo && !status ? 'sr-only' : 'border-b border-slate-200 bg-white'
        }
      >
        {logoAt === 'center' && logo ? (
          <div className="mx-auto flex max-w-3xl justify-center px-4 pt-3">{logo}</div>
        ) : null}
        <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 px-4 py-3">
          <span className="flex min-w-0 items-center gap-3">
            {logoAt === 'left' ? logo : null}
            {/* Pages that name themselves (the feedback question) pass no title: no empty h1. */}
            {title ? (
              <Heading className="text-base font-semibold text-indigo-ink-800">{title}</Heading>
            ) : null}
          </span>
          <p
            className="text-xs text-slate-600 empty:hidden"
            role="status"
            data-testid="respondent-save"
          >
            {status || null}
          </p>
        </div>
      </header>
      <Body {...(embedded ? {} : { id: 'main' })} className="mx-auto max-w-3xl px-4 py-6">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">{children}</div>
      </Body>
    </div>
  );
}
