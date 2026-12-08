import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ScriptBox } from '@wansurvey/renderer';
import {
  CALL_OUTCOMES,
  needsCallbackTime,
  utcToZoned,
  withinHours,
  zonedToUtc,
  exitReasonLabel,
  type CallOutcome,
  type ExitReason,
} from '@wansurvey/schema';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { api, apiFull } from '../api.js';
import { dateTime, locale, number, timeOnly, wordsLocale } from '../format.js';
import { controlCls, inputCls, smallBtn } from '../ui/fields.js';
import { useCan } from '../ui/useCan.js';
import { useNote } from '../i18n-messages.js';
import { deviceId, keepOnDevice, type InterviewPayload } from '../interview/useInterview.js';
import { useMe } from '../routes/AppLayout.js';
import { currentGoal, GoalBadge } from '../routes/HomePage.js';
import { PhoneIcon } from '../routes/icons.js';
import { CallbackReminders } from '../routes/Notifications.js';
import { SideDrawer, useDrawer } from '../routes/SideDrawer.js';
import { Button } from '../routes/ui.js';
import { InfoTip } from '../cases/samplingControls.js';
import {
  allDay,
  fromNow,
  groupOutcomes,
  keyIndex,
  longWhen,
  outcomeKey,
  phoneKind,
  startOfDay,
  type OutcomeGroup,
} from './calls-logic.js';
import { useGoals, useSaveMutation } from '../queries.js';
import type { Goal } from '../types/goal.js';

interface Script {
  id: string;
  text: string;
}

export interface CallRow {
  id: string;
  startedAt: string;
  endedAt: string | null;
  outcome: CallOutcome | null;
  disposition: string | null;
  callbackAt: string | null;
  numberMasked: string | null;
  connectedMs: number | null;
  note: string | null;
  interviewer: string | null;
}

interface Served {
  attempt: { id: string; startedAt: string; outcome: string | null; interviewId: string | null };
  case: {
    id: string;
    externalId: string;
    attempts: number;
    timezone: string;
    sample: Record<string, unknown>;
    /** Labels of the sample fields that have one. */
    fieldLabels?: Record<string, string>;
  };
  /**
   * The case's numbers, read masked (the last digits); `dial` is the `tel:` link that hands the
   * whole number to the phone.
   */
  phones: { id: string; masked: string; dial: string; label: string | null }[];
  history: CallRow[];
  callingHours: { from: string; to: string };
  earlyExit: { reasons: ExitReason[]; required: boolean };
  questionnaires: { id: string; name: string }[];
  questionnaireId: string | null;
  scripts: { intro: Script[]; outcomes: Record<string, Script[]> } | null;
}

interface Callback {
  caseId: string;
  externalId: string;
  at: string;
  due: boolean;
  mine: boolean;
  /** The caller made this one the next to call. */
  pinned: boolean;
  forUserName: string | null;
  timezone: string;
  kind: 'callback' | 'appointment';
  bookedBy: string | null;
  note: string | null;
  attempts: number;
  callableNow: boolean;
  reason: string | null;
}

interface Shift {
  calls: number;
  contacts: number;
  completes: number;
  talkMs: number;
}

/** How each group of outcomes looks: answered stands out, the final ones read as such. */
const GROUP_CLS: Record<OutcomeGroup, string> = {
  reached:
    'border-indigo-300 bg-indigo-50/60 font-semibold has-[:checked]:border-indigo-600 has-[:checked]:bg-indigo-100',
  notReached: 'border-slate-200 has-[:checked]:border-indigo-600 has-[:checked]:bg-indigo-50',
  reschedule: 'border-slate-200 has-[:checked]:border-indigo-600 has-[:checked]:bg-indigo-50',
  final: 'border-red-200 bg-red-50/40 has-[:checked]:border-red-600 has-[:checked]:bg-red-50',
};

/**
 * Outcomes an answered call can still end with, when its interview stopped early (in the order
 * their groups are shown, so the keys read 1–4).
 */
const INTERRUPTED: CallOutcome[] = ['refusal', 'do_not_contact', 'callback', 'appointment'];

function clock(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(Math.floor(s / 60))}:${pad(s % 60)}`;
}

const isTyping = (el: EventTarget | null) =>
  el instanceof Element &&
  !!el.closest('textarea, select, input:not([type=radio]):not([type=checkbox])');

/** `YYYY-MM-DDTHH:mm` in the respondent's zone, `days` from now at `hhmm` (or now + minutes). */
function localAt(tz: string, opts: { minutes?: number; days?: number; hhmm?: string }) {
  if (opts.minutes !== undefined)
    return utcToZoned(new Date(Date.now() + opts.minutes * 60_000), tz);
  const today = utcToZoned(new Date(), tz).slice(0, 10);
  const d = new Date(`${today}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + (opts.days ?? 0));
  return `${d.toISOString().slice(0, 10)}T${opts.hhmm ?? '10:00'}`;
}

/**
 * The telephone interviewer's workspace: the next case to call, its numbers and data, the
 * introduction to read, then what happened on the call. Answered starts the interview;
 * callbacks are booked in the respondent's time zone. Keyboard-first: N, Alt+1–3, 1–9 and 0
 * (the tenth outcome), and Ctrl+Enter.
 */
export function CallsTab({
  projectId,
  notice,
  call,
}: {
  projectId: string;
  notice?: string;
  /** A case to call at once, chosen in its drawer. */
  call?: string;
}) {
  const { t, i18n } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [served, setServed] = useState<Served | null>(null);
  const [idle, setIdle] = useState<{ reason: string; nextAt: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  /** A new case has been asked for and has not come yet. */
  const [seeking, setSeeking] = useState(false);
  const [message, setMessage] = useNote(
    notice === 'interview_done' ? { key: 'cati.interviewDone' } : null,
  );
  // Also when the workspace was already open as the interview ended.
  useEffect(() => {
    if (notice === 'interview_done') setMessage({ key: 'cati.interviewDone' });
  }, [notice, setMessage]);
  const [phone, setPhone] = useState(0);
  const [outcome, setOutcome] = useState<CallOutcome | null>(null);
  const [callback, setCallback] = useState('');
  const [callbackFor, setCallbackFor] = useState<'me' | 'anyone'>('me');
  const [note, setNote] = useState('');
  const [exitReason, setExitReason] = useState('');
  const [qid, setQid] = useState('');
  const [servedAt, setServedAt] = useState(0);
  const [outcomeAt, setOutcomeAt] = useState(0);
  const [now, setNow] = useState(Date.now());
  const nextRef = useRef<HTMLButtonElement>(null);
  const outcomeRef = useRef<HTMLFieldSetElement>(null);
  const announced = useRef(new Set<string>());
  const [due, setDue] = useState('');

  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const drawer = useDrawer('ws.callbacks.pinned.v2', false);
  const callbacks = useQuery({
    queryKey: ['cati-callbacks', projectId],
    queryFn: () => api<Callback[]>(`/projects/${projectId}/cati/callbacks`),
    refetchInterval: 30_000,
  });

  // The caller's day so far, shown while no case is open.
  const since = startOfDay(now).toISOString();
  const shift = useQuery({
    queryKey: ['cati-shift', projectId, since],
    queryFn: () =>
      api<Shift>(`/projects/${projectId}/cati/shift?since=${encodeURIComponent(since)}`),
    enabled: !served,
  });

  // The caller's own goal and pace, as on Home (89, 108).
  const me = useMe();
  const canOwn = useCan('metrics.own', projectId);
  const canTeam = useCan('metrics.team', projectId);
  const goals = useGoals(projectId, { enabled: !served && (canOwn || canTeam) });
  const myGoal = currentGoal((goals.data ?? []).filter((g) => g.userId === me.data?.user.id));

  // What "Next case" would bring, read without taking it (19).
  const peek = useQuery({
    queryKey: ['cati-peek', projectId, qid],
    queryFn: () =>
      api<Peek>(`/projects/${projectId}/cati/peek${qid ? `?questionnaireId=${qid}` : ''}`),
    enabled: !served && !busy,
    refetchInterval: 30_000,
  });

  // A callback coming due is announced once.
  useEffect(() => {
    for (const c of callbacks.data ?? []) {
      if (new Date(c.at).getTime() <= now && !announced.current.has(c.caseId)) {
        announced.current.add(c.caseId);
        setDue(c.externalId);
      }
    }
  }, [callbacks.data, now, t]);

  const reset = () => {
    setPhone(0);
    setOutcome(null);
    setCallback('');
    setCallbackFor('me');
    setNote('');
    setExitReason('');
    setOutcomeAt(0);
  };

  // The writes of the workspace. Their failures are shown by the callers (they also have to
  // end the busy state), except the pin's, which has nothing else to do.
  /** Asks the queue for a case (to call a given one, or the next in line). */
  const takeNext = useSaveMutation({
    mutationFn: (v: { questionnaireId?: string; caseId?: string }) =>
      apiFull<Served>(`/projects/${projectId}/cati/next`, { method: 'POST', body: v }),
  });
  /** The outcome of the call being made. */
  const saveOutcome = useSaveMutation({
    mutationFn: (v: { attemptId: string; body: Record<string, unknown> }) =>
      api<{
        outcome: CallOutcome;
        disposition?: string;
        final?: boolean;
        nextContactAt?: string | null;
        interview?: InterviewPayload;
      }>(`/cati/attempts/${v.attemptId}/outcome`, { method: 'POST', body: v.body }),
    // Not awaited: the workspace moves on at once, the lists catch up.
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ['cati-callbacks', projectId] });
      void qc.invalidateQueries({ queryKey: ['cati-shift', projectId] });
    },
  });
  /** Gives the open call back to the queue. */
  const release = useSaveMutation({
    mutationFn: (attemptId: string) =>
      api(`/cati/attempts/${attemptId}/release`, { method: 'POST' }),
  });
  /** Pins a callback to the top of the list, or lets it go. */
  const pin = useSaveMutation({
    mutationFn: (c: Callback) =>
      api(`/projects/${projectId}/cati/callbacks/${c.caseId}/pin`, {
        method: c.pinned ? 'DELETE' : 'POST',
      }),
    invalidate: [['cati-callbacks', projectId]],
    setNote: setMessage,
  });
  const { mutateAsync: requestNext } = takeNext;
  const { mutateAsync: requestOutcome } = saveOutcome;
  const { mutateAsync: requestRelease } = release;

  // A request for a case made while another request runs (N pressed as the tab opens and
  // checks for an open call, say) is served when that one ends, not dropped.
  // A case chosen in its drawer is called once the open call (if any) has been checked.
  const pending = useRef<{ caseId?: string } | null>(call ? { caseId: call } : null);

  /** `current`: only the caller's open call, if any (opening the tab never takes a case). */
  const next = useCallback(
    async (current = false, caseId?: string) => {
      if (busy) {
        if (!current) pending.current = { caseId };
        return;
      }
      setBusy(true);
      if (!current) {
        setMessage(null);
        setIdle(null);
        setSeeking(true);
      }
      setDue('');
      try {
        const r = current
          ? await apiFull<Served>(`/projects/${projectId}/cati/current`)
          : await requestNext({
              ...(qid ? { questionnaireId: qid } : {}),
              ...(caseId ? { caseId } : {}),
            });
        if (current && r.status === 204) return;
        reset();
        if (r.status === 204 || !r.body) {
          setServed(null);
          setIdle({
            reason: r.headers.get('x-queue-reason') ?? 'empty',
            nextAt: r.headers.get('x-next-callback'),
          });
        } else {
          setIdle(null);
          setServed(r.body);
          setServedAt(Date.now());
          setQid(r.body.questionnaireId ?? '');
          requestAnimationFrame(() =>
            outcomeRef.current?.querySelector<HTMLInputElement>('input')?.focus(),
          );
        }
      } catch (e) {
        setMessage({ error: e });
        if (caseId) void qc.invalidateQueries({ queryKey: ['cati-callbacks', projectId] });
      } finally {
        setBusy(false);
        setSeeking(false);
      }
    },
    [busy, projectId, qid, qc, setMessage, requestNext],
  );

  // An open call (after a reload or coming back from the interview) is shown straight away.
  const latest = useRef(next);
  latest.current = next;
  useEffect(() => {
    void latest.current(true);
  }, [projectId]);
  useEffect(() => {
    if (busy || !pending.current) return;
    const p = pending.current;
    pending.current = null;
    // An open call shown meanwhile is kept: the queue returns it again rather than a new case.
    void latest.current(false, p.caseId);
  }, [busy]);

  const interrupted = served?.attempt.outcome === 'answered';
  const interruptedInterviewId = served?.attempt.interviewId;
  const choices = interrupted ? INTERRUPTED : [...CALL_OUTCOMES];
  const tz = served?.case.timezone ?? 'UTC';
  const hours = served?.callingHours ?? { from: '09:00', to: '21:00' };
  const anyHour = allDay(hours);
  const callbackDate = callback ? zonedToUtc(callback, tz) : null;
  const callbackProblem =
    outcome && needsCallbackTime(outcome)
      ? !callbackDate
        ? 'none'
        : callbackDate.getTime() < now - 60_000
          ? 'past'
          : !withinHours(callbackDate, tz, hours)
            ? 'hours'
            : null
      : null;
  const exitMissing = interrupted && !!served.earlyExit.required && !exitReason;
  const canSave =
    !!served &&
    !!outcome &&
    !busy &&
    !callbackProblem &&
    !exitMissing &&
    (outcome !== 'answered' || !!qid || !!served.questionnaireId);

  const choose = (o: CallOutcome) => {
    setOutcome(o);
    setOutcomeAt((at) => at || Date.now());
    if (needsCallbackTime(o) && !callback) setCallback(localAt(tz, { minutes: 60 }));
  };

  const save = useCallback(async () => {
    if (!served || !outcome || !canSave) return;
    setBusy(true);
    setMessage(null);
    const stop = outcomeAt || Date.now();
    try {
      const body: Record<string, unknown> = {
        outcome,
        note: note.trim() || undefined,
        connectedMs: Math.round(stop - servedAt),
        wrapUpMs: Math.round(Date.now() - stop),
        ...(served.phones[phone] ? { contactId: served.phones[phone].id } : {}),
        ...(interrupted && exitReason ? { exitReason } : {}),
        ...(callbackDate && needsCallbackTime(outcome)
          ? { callbackAt: callbackDate.toISOString(), callbackFor }
          : {}),
      };
      if (outcome === 'answered')
        body.interview = {
          id: crypto.randomUUID(),
          deviceId: await deviceId(),
          questionnaireId: qid || served.questionnaireId,
        };
      const r = await requestOutcome({ attemptId: served.attempt.id, body });
      if (r.interview) {
        await keepOnDevice(r.interview);
        await navigate({
          to: '/projects/$projectId/interviews/$interviewId',
          params: { projectId, interviewId: r.interview.interview.id },
        });
        return;
      }
      const label = { key: `cati.outcomes.${outcome}` };
      setMessage(
        r.final
          ? {
              key: 'cati.savedFinal',
              vars: {
                outcome: label,
                disposition: {
                  key: `analysis.dispositionLabels.${r.disposition ?? ''}`,
                  vars: { defaultValue: r.disposition ?? '' },
                },
              },
            }
          : r.nextContactAt
            ? {
                key: 'cati.savedRetry',
                vars: { outcome: label, time: { dateTime: r.nextContactAt } },
              }
            : { key: 'cati.saved', vars: { outcome: label } },
      );
      setServed(null);
      setIdle(null);
      reset();
      requestAnimationFrame(() => nextRef.current?.focus());
    } catch (e) {
      setMessage({ error: e });
    } finally {
      setBusy(false);
    }
  }, [
    served,
    outcome,
    canSave,
    outcomeAt,
    note,
    servedAt,
    phone,
    callbackDate,
    callbackFor,
    exitReason,
    interrupted,
    qid,
    navigate,
    projectId,
    requestOutcome,
    setMessage,
  ]);

  const skip = async () => {
    if (!served) return;
    setBusy(true);
    try {
      await requestRelease(served.attempt.id);
      setServed(null);
      reset();
      requestAnimationFrame(() => nextRef.current?.focus());
    } catch (e) {
      setMessage({ error: e });
    } finally {
      setBusy(false);
    }
  };

  // Shortcuts work anywhere on the tab.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        e.preventDefault();
        void save();
        return;
      }
      if (e.altKey && /^Digit[1-3]$/.test(e.code) && served) {
        const i = Number(e.code.slice(5)) - 1;
        if (served.phones[i]) {
          e.preventDefault();
          setPhone(i);
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      if (e.key.toLowerCase() === 'n' && !served) {
        e.preventDefault();
        void next();
      } else if (served && keyIndex(e.key) >= 0) {
        const o = choices[keyIndex(e.key)];
        if (o) {
          e.preventDefault();
          choose(o);
          requestAnimationFrame(() =>
            outcomeRef.current?.querySelector<HTMLInputElement>(`input[value="${o}"]`)?.focus(),
          );
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const theirTime = (at: Date, zone: string) =>
    at.toLocaleString(wordsLocale(i18n.language), {
      timeZone: zone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  const dueCallbacks = (callbacks.data ?? []).filter((c) => new Date(c.at).getTime() <= now).length;

  return (
    <div className="flex flex-col gap-4" data-testid="calls">
      {/* The title row: the next case, and the callbacks' button at its right end (in the row,
          not floating, so that it never covers an outcome or the form's buttons). Outside the
          section: the callbacks are a landmark of their own. */}
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="calls-title" className="text-lg font-semibold">
          {t('cati.title')}
        </h2>
        {!served ? (
          <button
            ref={nextRef}
            type="button"
            className="rounded-md bg-indigo-600 px-4 py-2 font-medium text-on-fill hover:bg-indigo-700 disabled:bg-indigo-300"
            disabled={busy}
            onClick={() => void next()}
            aria-keyshortcuts="N"
          >
            {t('cati.next')}{' '}
            <kbd className="ml-1 text-xs opacity-80 [@media(hover:none)]:hidden pointer-coarse:hidden">
              N
            </kbd>
          </button>
        ) : null}
        <div className="ml-auto">
          <SideDrawer
            id="calls-callbacks-drawer"
            drawer={drawer}
            side="right"
            label={t('cati.callbacks')}
            width="21rem"
            icon={<PhoneIcon className="h-[18px] w-[18px]" />}
            badge={dueCallbacks}
            badgeLabel={`${t('cati.callbacksGroup.overdue')}: ${dueCallbacks}`}
            float={t('cati.callbacksButton', { count: callbacks.data?.length ?? 0 })}
            docked
            className="text-sm"
          >
            <CallbackReminders />
            <Callbacks
              rows={callbacks.data ?? []}
              now={now}
              canCall={!served && !busy}
              onCall={(c) => {
                drawer.setOpen(false);
                void next(false, c.caseId);
              }}
              onPin={(c) => pin.mutate(c)}
            />
          </SideDrawer>
        </div>
      </div>
      <section aria-labelledby="calls-title" className="flex min-w-0 flex-col gap-4">
        <p
          role="status"
          aria-live="polite"
          className="empty:hidden text-sm"
          data-testid="calls-message"
        >
          {message}
          {/* The key is said apart, and not on a touch screen, which has no N to press (R8). */}
          {message === t('cati.interviewDone') ? (
            <span data-kbd-hint=""> {t('cati.nextCaseKey')}</span>
          ) : null}
        </p>
        <p
          role="status"
          aria-live="assertive"
          className="empty:hidden rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-ink-900"
          data-testid="callback-due"
        >
          {due ? (
            <>
              {t('cati.callbackDue', { id: due })}
              <span data-kbd-hint=""> {t('cati.callbackKey')}</span>
            </>
          ) : null}
        </p>
        {!served && seeking ? (
          <p className="text-slate-700" data-testid="queue-loading">
            {t('cati.loading')}
          </p>
        ) : null}
        {!served && idle ? (
          <p className="text-slate-700" data-testid="queue-empty">
            {t(`cati.reason.${idle.reason}`, { defaultValue: t('cati.reason.empty') })}{' '}
            {idle.nextAt
              ? t('cati.nextCallback', {
                  time: dateTime(idle.nextAt),
                })
              : null}
          </p>
        ) : null}
        {!served && !seeking && peek.data ? (
          <QueuePeek peek={peek.data} now={now} hideReason={!!idle} />
        ) : null}
        {!served && shift.data ? <ShiftSummary shift={shift.data} goal={myGoal} /> : null}

        {served ? (
          <form
            className="flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
            aria-label={t('cati.case', { id: served.case.externalId })}
            data-case={served.case.externalId}
            onSubmit={(e) => {
              e.preventDefault();
              void save();
            }}
          >
            <header className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
              <h3 className="text-lg font-semibold">
                {t('cati.case', { id: served.case.externalId })}
              </h3>
              <span className="text-sm text-slate-600">
                {t('cati.attempts', { count: served.case.attempts })}
              </span>
              <span className="text-sm" data-testid="their-time">
                {t('cati.theirTime', { time: theirTime(new Date(now), tz), tz })}
              </span>
              <dl className="flex gap-4 text-sm">
                <div>
                  <dt className="text-xs text-slate-600">{t('cati.callTime')}</dt>
                  <dd className="font-mono" data-testid="call-timer">
                    {clock((outcomeAt || now) - servedAt)}
                  </dd>
                </div>
                {outcomeAt ? (
                  <div>
                    <dt className="text-xs text-slate-600">{t('cati.wrapUp')}</dt>
                    <dd className="font-mono">{clock(now - outcomeAt)}</dd>
                  </div>
                ) : null}
              </dl>
            </header>

            <fieldset className="flex flex-wrap gap-2">
              <legend className="mb-1 text-sm font-medium">{t('cati.phones')}</legend>
              {served.phones.map((p, i) => {
                const kind = phoneKind(p.label);
                return (
                  // On a phone the number fills the line: the number and its kind one under the
                  // other, never cut inside a word, and Call as an icon beside them.
                  <div
                    key={p.id}
                    className="flex max-w-full min-w-0 items-stretch gap-1.5 max-sm:w-full"
                    data-testid="phone"
                  >
                    <label className="flex min-w-0 items-center gap-2 rounded-md border border-slate-300 px-3 py-1.5 has-[:checked]:border-indigo-600 has-[:checked]:bg-indigo-50 max-sm:flex-1 pointer-coarse:min-h-11">
                      <input
                        type="radio"
                        name="phone"
                        checked={phone === i}
                        onChange={() => setPhone(i)}
                        aria-keyshortcuts={i < 3 ? `Alt+${i + 1}` : undefined}
                      />
                      <span className="flex min-w-0 flex-col sm:flex-row sm:items-baseline sm:gap-2">
                        <span className="font-mono whitespace-nowrap">{p.masked}</span>
                        {p.label ? (
                          <span className="truncate text-slate-600" title={p.label}>
                            {kind ? t(`cati.phoneKind.${kind}`) : p.label}
                          </span>
                        ) : null}
                      </span>
                      {i < 3 ? (
                        <kbd className="whitespace-nowrap text-xs text-slate-600 max-sm:ml-auto [@media(hover:none)]:hidden pointer-coarse:hidden">
                          {t('cati.phoneKey', { n: i + 1 })}
                        </kbd>
                      ) : null}
                    </label>
                    <a
                      href={p.dial}
                      className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md bg-indigo-600 px-3 text-sm font-semibold text-on-fill hover:bg-indigo-500"
                      aria-label={t('cati.dial', { number: p.masked })}
                    >
                      <PhoneIcon className="h-4 w-4" />
                      <span className="max-sm:hidden">{t('cati.dialShort')}</span>
                    </a>
                  </div>
                );
              })}
            </fieldset>

            {/* Under 1024 px the number, Call and the script come first; the case's data and
                the earlier calls go to the end, folded behind a line each. */}
            <Fold
              // Each case served starts folded.
              key={`sample-${served.attempt.id}`}
              id="calls-sample"
              title={t('cati.sample')}
              summary={Object.values(served.case.sample)
                .filter((v) => v !== null && v !== undefined && v !== '')
                .map((v) => (typeof v === 'object' ? JSON.stringify(v) : String(v)))
                .join(' · ')}
            >
              <p className="mb-1 flex items-center text-xs text-slate-600">
                {t('cases.detail.confidentialShort')}
                <InfoTip
                  id="calls-confidential"
                  term={t('cases.detail.confidentialShort')}
                  text={t('cases.detail.confidential')}
                  align="start"
                />
              </p>
              <dl className="flex flex-wrap gap-x-5 gap-y-1" data-testid="case-sample">
                {Object.entries(served.case.sample).map(([k, v]) => {
                  const label = served.case.fieldLabels?.[k];
                  return (
                    <div key={k} className="flex gap-1.5">
                      <dt className={label ? 'text-slate-600' : 'font-mono text-slate-600'}>
                        {label ?? k}
                      </dt>
                      <dd className="font-medium">
                        {v === null || v === undefined ? '—' : String(v)}
                      </dd>
                    </div>
                  );
                })}
              </dl>
            </Fold>

            {interrupted ? (
              <div className="flex flex-col items-start gap-2 rounded-md bg-amber-50 p-3 text-sm">
                <p>{t('cati.interrupted')}</p>
                {interruptedInterviewId ? (
                  <Button
                    type="button"
                    onClick={() =>
                      void navigate({
                        to: '/projects/$projectId/interviews/$interviewId',
                        params: { projectId, interviewId: interruptedInterviewId },
                      })
                    }
                  >
                    {t('cati.continue')}
                  </Button>
                ) : null}
                <p>{t('cati.interruptedOutcome')}</p>
                {served.earlyExit.reasons.length ? (
                  <label className="flex flex-col gap-1">
                    <span className="font-medium">
                      {t('cati.exitReason')}
                      {served.earlyExit.required ? ' *' : ''}
                    </span>
                    <select
                      className={controlCls}
                      value={exitReason}
                      required={served.earlyExit.required}
                      onChange={(e) => setExitReason(e.target.value)}
                      data-testid="exit-reason"
                    >
                      <option value="">{t('cati.exitReasonPick')}</option>
                      {served.earlyExit.reasons.map((r) => (
                        <option key={r.code} value={r.code}>
                          {exitReasonLabel(r, i18n.resolvedLanguage ?? 'es')}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
              </div>
            ) : served.scripts?.intro.length ? (
              <ScriptBox scripts={served.scripts.intro} />
            ) : null}

            <fieldset ref={outcomeRef} className="flex flex-col gap-2" data-testid="outcomes">
              <legend className="mb-1 text-sm font-medium">{t('cati.outcome')}</legend>
              {groupOutcomes(choices).map((g) => (
                <div
                  key={g.id}
                  role="group"
                  aria-labelledby={`outcomes-${g.id}`}
                  data-group={g.id}
                  className="flex flex-col gap-1"
                >
                  <span
                    id={`outcomes-${g.id}`}
                    className={`text-xs font-semibold ${g.id === 'final' ? 'text-red-ink-800' : 'text-slate-600'}`}
                  >
                    {t(`cati.outcomeGroup.${g.id}`)}
                  </span>
                  <div
                    className={
                      g.id === 'reached' ? 'grid gap-1' : 'grid gap-1 sm:grid-cols-2 lg:grid-cols-4'
                    }
                  >
                    {g.outcomes.map((o) => {
                      const key = outcomeKey(choices.indexOf(o));
                      return (
                        <label
                          key={o}
                          // 48 px on a touch screen: the outcome is picked in a hurry (R8).
                          className={`flex items-center gap-2 rounded-md border px-2 py-1.5 text-sm pointer-coarse:min-h-12 ${GROUP_CLS[g.id]}`}
                        >
                          <input
                            type="radio"
                            name="outcome"
                            value={o}
                            checked={outcome === o}
                            onChange={() => choose(o)}
                            aria-keyshortcuts={key ?? undefined}
                          />
                          {key ? (
                            <kbd className="w-4 text-xs text-slate-600 [@media(hover:none)]:hidden pointer-coarse:hidden">
                              {key}
                            </kbd>
                          ) : null}
                          {t(`cati.outcomes.${o}`)}
                        </label>
                      );
                    })}
                  </div>
                </div>
              ))}
            </fieldset>

            {outcome && served.scripts?.outcomes[outcome]?.length ? (
              <ScriptBox scripts={served.scripts.outcomes[outcome]} />
            ) : null}

            {outcome === 'do_not_contact' ? (
              <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm" role="note">
                {t('cati.doNotContactHint')}
              </p>
            ) : null}

            {outcome && needsCallbackTime(outcome) ? (
              <div
                className="flex flex-col gap-2 rounded-md border border-indigo-200 bg-indigo-50/50 p-3 text-sm"
                data-testid="callback-picker"
              >
                <label className="flex flex-col gap-1">
                  <span className="font-medium">{t('cati.callbackAt', { tz })}</span>
                  <input
                    type="datetime-local"
                    className={`${controlCls} w-auto`}
                    value={callback}
                    min={utcToZoned(new Date(now), tz)}
                    onChange={(e) => setCallback(e.target.value)}
                    aria-describedby="callback-when callback-hours callback-problem"
                    aria-invalid={callbackProblem ? true : undefined}
                  />
                </label>
                <p
                  id="callback-when"
                  className="empty:hidden font-medium"
                  aria-live="polite"
                  data-testid="callback-when"
                >
                  {callbackDate && !Number.isNaN(callbackDate.getTime())
                    ? t('cati.callbackWhen', {
                        when: longWhen(callbackDate, tz, wordsLocale(i18n.language)),
                        rel: fromNow(callbackDate, now, i18n.language),
                      })
                    : ''}
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    className={smallBtn}
                    onClick={() => setCallback(localAt(tz, { minutes: 60 }))}
                  >
                    {t('cati.inHour')}
                  </button>
                  {[anyHour ? '10:00' : hours.from, '18:00'].map((hhmm) => (
                    <button
                      key={hhmm}
                      type="button"
                      className={smallBtn}
                      onClick={() => setCallback(localAt(tz, { days: 1, hhmm }))}
                    >
                      {t('cati.tomorrowAt', { time: hhmm })}
                    </button>
                  ))}
                </div>
                <p id="callback-hours" className="text-slate-600">
                  {anyHour ? t('cati.callbackAnyHour') : t('cati.callbackHours', hours)}
                </p>
                <p id="callback-problem" className="empty:hidden font-medium text-red-ink-800">
                  {callbackProblem === 'hours'
                    ? t('cati.outsideHours')
                    : callbackProblem === 'past'
                      ? t('cati.inPast')
                      : ''}
                </p>
                <fieldset className="flex gap-4">
                  <legend className="mb-1 font-medium">{t('cati.callbackFor')}</legend>
                  {(['me', 'anyone'] as const).map((w) => (
                    <label key={w} className="flex items-center gap-1.5">
                      <input
                        type="radio"
                        name="callback-for"
                        checked={callbackFor === w}
                        onChange={() => setCallbackFor(w)}
                      />
                      {w === 'me' ? t('cati.forMe') : t('cati.forAnyone')}
                    </label>
                  ))}
                </fieldset>
              </div>
            ) : null}

            {outcome === 'answered' && served.questionnaires.length > 1 ? (
              <label className="flex flex-col gap-1 text-sm">
                <span className="font-medium">{t('cati.questionnaire')}</span>
                <select
                  className={`${controlCls} w-auto`}
                  value={qid}
                  onChange={(e) => setQid(e.target.value)}
                >
                  {served.questionnaires.map((q) => (
                    <option key={q.id} value={q.id}>
                      {q.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">{t('cati.note')}</span>
              <textarea
                className={`${inputCls} min-h-[3rem]`}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>

            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="submit"
                disabled={!canSave}
                aria-keyshortcuts="Control+Enter"
                aria-describedby="save-why"
              >
                {outcome === 'answered' ? t('cati.start') : t('cati.save')}{' '}
                <kbd className="ml-1 text-xs opacity-80 [@media(hover:none)]:hidden pointer-coarse:hidden">
                  {t('cati.saveKey')}
                </kbd>
              </Button>
              {!interrupted ? (
                <button type="button" className={smallBtn} onClick={() => void skip()}>
                  {t('cati.skip')}
                </button>
              ) : null}
              <span id="save-why" className="empty:hidden text-sm text-slate-600">
                {!outcome
                  ? t('cati.why.outcome')
                  : callbackProblem === 'none'
                    ? t('cati.why.time')
                    : callbackProblem
                      ? t('cati.why.fixTime')
                      : exitMissing
                        ? t('cati.why.exit')
                        : outcome === 'answered' && !qid && !served.questionnaireId
                          ? t('cati.why.questionnaire')
                          : ''}
              </span>
            </div>

            <Fold
              key={`history-${served.attempt.id}`}
              id="calls-history"
              title={t('cati.history')}
              summary={`(${served.history.filter((h) => h.id !== served.attempt.id).length})`}
            >
              <CallList rows={served.history.filter((h) => h.id !== served.attempt.id)} />
            </Fold>
          </form>
        ) : null}
        {/* The keys, as a footnote: the screen opens with the case, not with a line of help.
            A touch screen has no keys: not shown there (a local rule until R8's common one). */}
        <p
          className="text-xs text-slate-600 [@media(hover:none)]:hidden pointer-coarse:hidden"
          data-testid="calls-keys"
        >
          {t('cati.shortcuts')}
        </p>
      </section>
    </div>
  );
}

/**
 * A part of the call form that, under 1024 px, goes to the end of the form folded behind one
 * line (its title and a summary) that opens it in place; from 1024 px, a titled part as before.
 * CSS alone decides, so turning a tablet keeps it as it was.
 */
function Fold({
  id,
  title,
  summary,
  children,
}: {
  id: string;
  title: string;
  summary: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <section aria-labelledby={id} className="min-w-0 text-sm max-lg:order-last">
      <h4 id={id} className="mb-1 font-semibold max-lg:hidden">
        {title}
      </h4>
      <h4 className="lg:hidden">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={`${id}-body`}
          onClick={() => setOpen(!open)}
          className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-md border border-slate-200 px-3 py-1.5 text-left hover:bg-slate-50"
        >
          <span
            aria-hidden="true"
            className={`flex-none text-xs text-navy ${open ? 'rotate-90' : ''}`}
          >
            ▸
          </span>
          <span className="flex-none font-semibold">{title}</span>
          <span className="min-w-0 truncate font-normal text-slate-600">{summary}</span>
        </button>
      </h4>
      <div id={`${id}-body`} className={open ? 'max-lg:mt-2' : 'max-lg:hidden'}>
        {children}
      </div>
    </section>
  );
}

/** What the queue would serve next, or why nothing; a preview that holds nothing (19). */
interface Peek {
  next: {
    kind: 'open' | 'pinned' | 'callback' | 'new' | 'retry';
    externalId: string;
    attempts: number;
    at: string | null;
  } | null;
  reason: string | null;
  nextAt: string | null;
}

function QueuePeek({ peek, now, hideReason }: { peek: Peek; now: number; hideReason: boolean }) {
  const { t } = useTranslation();
  const n = peek.next;
  if (!n && hideReason) return null;
  const when = (at: string) =>
    new Date(at).toDateString() === new Date(now).toDateString() ? timeOnly(at) : dateTime(at);
  const text = !n
    ? `${t(`cati.reason.${peek.reason ?? 'empty'}`, { defaultValue: t('cati.reason.empty') })}${
        peek.nextAt ? ` ${t('cati.nextCallback', { time: dateTime(peek.nextAt) })}` : ''
      }`
    : n.kind === 'new'
      ? t('cati.peek.new')
      : n.kind === 'retry'
        ? t('cati.peek.retry', { count: n.attempts })
        : n.kind === 'open'
          ? t('cati.peek.open', { id: n.externalId })
          : n.kind === 'pinned'
            ? t('cati.peek.pinned', { id: n.externalId })
            : n.at && Date.parse(n.at) < now
              ? t('cati.peek.callbackOverdue', { time: when(n.at) })
              : t('cati.peek.callback', { time: n.at ? when(n.at) : '' });
  return (
    <p
      className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm shadow-sm"
      data-testid="queue-peek"
      data-kind={n?.kind ?? 'none'}
    >
      <span className="font-semibold">{t('cati.peek.label')}</span> {text}
    </p>
  );
}

/** The caller's day so far: calls, contacts (and the contact rate), completes, time on the phone. */
function ShiftSummary({ shift, goal }: { shift: Shift; goal?: Goal }) {
  const { t } = useTranslation();
  const mins = Math.round(shift.talkMs / 60_000);
  const rate = shift.calls ? Math.round((shift.contacts / shift.calls) * 100) : null;
  const items = [
    ['calls', number(shift.calls)],
    [
      'contacts',
      rate === null ? number(shift.contacts) : `${number(shift.contacts)} (${number(rate)} %)`,
    ],
    ['completes', number(shift.completes)],
    ['talk', t('cati.shift.minutes', { count: mins, n: number(mins) })],
  ] as const;
  return (
    <section
      aria-labelledby="calls-shift"
      className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
      data-testid="shift-summary"
    >
      <h3 id="calls-shift" className="eyebrow mb-2">
        {t('cati.shift.title')}
      </h3>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {items.map(([k, v]) => (
          <div key={k}>
            <dt className="text-xs text-slate-600">{t(`cati.shift.${k}`)}</dt>
            <dd className="text-xl font-semibold tabular-nums text-navy">{v}</dd>
          </div>
        ))}
      </dl>
      {goal ? (
        <div className="mt-3 border-t border-slate-100 pt-3" data-testid="shift-goal">
          <GoalBadge goal={goal} own />
        </div>
      ) : null}
    </section>
  );
}

/**
 * The caller's callbacks and appointments, in three groups: due now, later today and coming
 * up. Each says when (in the caller's and the respondent's time), for whom, who booked it and
 * why, and can be called straight away when the queue rules allow it.
 */
function Callbacks({
  rows,
  now,
  canCall,
  onCall,
  onPin,
}: {
  rows: Callback[];
  now: number;
  canCall: boolean;
  onCall(c: Callback): void;
  onPin(c: Callback): void | Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const endOfDay = new Date(now);
  endOfDay.setHours(23, 59, 59, 999);
  const group = (c: Callback) => {
    const at = new Date(c.at).getTime();
    return at <= now ? 'overdue' : at <= endOfDay.getTime() ? 'today' : 'later';
  };
  const groups = (['overdue', 'today', 'later'] as const)
    .map((g) => ({ g, items: rows.filter((c) => group(c) === g) }))
    .filter((x) => x.items.length);
  const fmt = (at: Date, opts: Intl.DateTimeFormatOptions) =>
    at.toLocaleString(wordsLocale(i18n.language), opts);

  return (
    <section aria-labelledby="calls-callbacks" className="flex flex-col gap-3">
      <h3 id="calls-callbacks" className="text-base font-bold max-sm:sr-only">
        {t('cati.callbacks')}
      </h3>
      {!groups.length ? <p className="text-slate-600">{t('cati.noCallbacks')}</p> : null}
      <div className="flex flex-col gap-4" data-testid="callbacks">
        {groups.map(({ g, items }) => (
          <section key={g} aria-labelledby={`cb-${g}`} data-testid={`callbacks-${g}`}>
            <h4 id={`cb-${g}`} className="eyebrow mb-1.5">
              {t(`cati.callbacksGroup.${g}`)} · {items.length}
            </h4>
            <ul className="flex flex-col gap-2">
              {items.map((c) => {
                const at = new Date(c.at);
                const sameDay = at.toDateString() === new Date(now).toDateString();
                const when = fmt(
                  at,
                  sameDay ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' },
                );
                return (
                  <li
                    key={c.caseId}
                    data-case-id={c.caseId}
                    className={`flex flex-col gap-1 rounded-lg border bg-white p-3 shadow-sm ${
                      g === 'overdue' ? 'border-amber-300 bg-amber-50' : 'border-slate-200'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <b className="text-navy">{c.externalId}</b>
                      <span className="rounded-full bg-indigo-50 px-2 text-xs font-semibold text-indigo-ink-700">
                        {t(`cati.kind.${c.kind}`)}
                      </span>
                      <span className="rounded-full bg-slate-100 px-2 text-xs font-semibold text-slate-700">
                        {c.mine
                          ? t('cati.forMeTag')
                          : c.forUserName
                            ? t('cati.forOther', { name: c.forUserName })
                            : t('cati.forAnyoneTag')}
                      </span>
                      {c.pinned ? (
                        <span className="rounded-full bg-indigo-600 px-2 text-xs font-semibold text-on-fill">
                          {t('cati.pinnedTag')}
                        </span>
                      ) : null}
                      {g === 'overdue' ? (
                        <span className="text-xs font-semibold text-amber-ink-900">
                          ({t('cati.due')})
                        </span>
                      ) : null}
                    </div>
                    <p className="tabular-nums">
                      {t('cati.yourTime', { time: when })}
                      <span className="block text-xs text-slate-600">
                        {t('cati.theirTime', {
                          time: fmt(at, {
                            timeZone: c.timezone,
                            weekday: 'short',
                            hour: '2-digit',
                            minute: '2-digit',
                          }),
                          tz: c.timezone,
                        })}
                      </span>
                    </p>
                    {c.bookedBy || c.note ? (
                      <p className="text-xs text-slate-600">
                        {c.bookedBy ? t('cati.bookedBy', { name: c.bookedBy }) : null}
                        {c.note ? <span className="block italic">“{c.note}”</span> : null}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-on-fill hover:bg-indigo-500 disabled:bg-slate-200 disabled:text-slate-600"
                        disabled={!canCall || !c.callableNow}
                        aria-label={t('cati.callNowCase', { id: c.externalId })}
                        onClick={() => onCall(c)}
                      >
                        <PhoneIcon className="h-3.5 w-3.5" />
                        {t('cati.callNow')}
                      </button>
                      <button
                        type="button"
                        className={smallBtn}
                        aria-pressed={c.pinned}
                        aria-label={t(c.pinned ? 'cati.unpinCase' : 'cati.pinCase', {
                          id: c.externalId,
                        })}
                        onClick={() => void onPin(c)}
                      >
                        {t(c.pinned ? 'cati.unpin' : 'cati.pin')}
                      </button>
                      {!c.callableNow && c.reason ? (
                        <span className="text-xs text-slate-600">
                          {t(`cati.notCallable.${c.reason}`, { defaultValue: c.reason })}
                        </span>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </section>
  );
}

/** Past calls of a case (the case drawer and the calls workspace). */
export function CallList({ rows }: { rows: CallRow[] }) {
  const { t, i18n } = useTranslation();
  if (!rows.length) return <p className="text-slate-600">{t('cati.noHistory')}</p>;
  return (
    <ul className="flex flex-col gap-1" data-testid="call-history">
      {rows.map((r) => (
        <li key={r.id}>
          {t('cati.historyRow', {
            when: new Date(r.startedAt).toLocaleString(locale(i18n.language), {
              dateStyle: 'short',
              timeStyle: 'short',
            }),
            outcome: r.outcome ? t(`cati.outcomes.${r.outcome}`) : '—',
            who: r.interviewer ?? '—',
          })}
          {r.numberMasked ? (
            <>
              {' · '}
              <span className="font-mono text-slate-600">{r.numberMasked}</span>
            </>
          ) : null}
          {r.note ? <span className="block text-slate-600">“{r.note}”</span> : null}
        </li>
      ))}
    </ul>
  );
}
