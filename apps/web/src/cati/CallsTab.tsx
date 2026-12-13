import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { ScriptBox } from '@wansurvey/renderer';
import {
  CALL_OUTCOMES,
  isFinalOutcome,
  needsCallbackTime,
  zonedToUtc,
  withinHours,
  type CallOutcome,
} from '@wansurvey/schema';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, apiFull } from '../api.js';
import { dateTime } from '../format.js';
import { useCan } from '../ui/useCan.js';
import { useNote } from '../i18n-messages.js';
import { InfoTip } from '../cases/samplingControls.js';
import { deviceId, keepOnDevice, type InterviewPayload } from '../interview/useInterview.js';
import { useMe } from '../routes/AppLayout.js';
import { currentGoal } from '../routes/HomePage.js';
import { PhoneIcon } from '../routes/icons.js';
import { CallbackReminders } from '../routes/Notifications.js';
import { SideDrawer, useDrawer } from '../routes/SideDrawer.js';
import { controlCls, inputCls } from '../ui/fields.js';
import { allDay, keyIndex, startOfDay } from './calls-logic.js';
import { useGoals, useSaveMutation } from '../queries.js';
import { CallbackPicker } from './calls/CallbackPicker.js';
import { Callbacks } from './calls/Callbacks.js';
import { CallList } from './calls/CallList.js';
import { CaseHeader } from './calls/CaseHeader.js';
import { CaseSample } from './calls/CaseSample.js';
import { Fold } from './calls/Fold.js';
import { INTERRUPTED, isTyping, localAt } from './calls/helpers.js';
import { InterruptedNotice } from './calls/InterruptedNotice.js';
import { OutcomePicker } from './calls/OutcomePicker.js';
import { PhonePicker } from './calls/PhonePicker.js';
import { opensText, QueuePeek } from './calls/QueuePeek.js';
import { SaveRow } from './calls/SaveRow.js';
import { ShiftSummary } from './calls/ShiftSummary.js';
import type { Callback, Peek, Served, Shift } from './calls/types.js';

/** The calling hours an empty queue sends ("09:00-20:00"), or null. */
const hoursOf = (h: string | null) => {
  const [from, to] = h?.split('-') ?? [];
  return from && to ? { from, to } : null;
};

// The history list and its row type are also read from the case drawer.
export { CallList };
export type { CallRow } from './calls/types.js';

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
  const { t } = useTranslation();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [served, setServed] = useState<Served | null>(null);
  const [idle, setIdle] = useState<{
    reason: string;
    nextAt: string | null;
    opensAt: string | null;
    hours: { from: string; to: string } | null;
  } | null>(null);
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

  /**
   * An outcome that closes the case (wrong number, out of service, refusal, do not contact) has
   * no undo: the first save only arms it, saying so, and a second one (the button or Ctrl+Enter
   * again) saves. Choosing another outcome disarms it. Two key presses keep the console quick.
   */
  const [armed, setArmed] = useState(false);
  const reset = () => {
    setPhone(0);
    setArmed(false);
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
            opensAt: r.headers.get('x-calling-opens'),
            hours: hoursOf(r.headers.get('x-calling-hours')),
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
    if (o !== outcome) setArmed(false);
    setOutcome(o);
    setOutcomeAt((at) => at || Date.now());
    if (needsCallbackTime(o) && !callback) setCallback(localAt(tz, { minutes: 60 }));
  };

  const save = useCallback(async () => {
    if (!served || !outcome || !canSave) return;
    if (isFinalOutcome(outcome) && !armed) {
      setArmed(true);
      return;
    }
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
    armed,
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
            {idle.reason === 'outside_hours' ? (
              <span data-testid="calling-opens">{opensText(t, idle.opensAt, idle.hours)} </span>
            ) : null}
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
            <CaseHeader
              served={served}
              now={now}
              tz={tz}
              servedAt={servedAt}
              outcomeAt={outcomeAt}
            />

            <PhonePicker phones={served.phones} phone={phone} setPhone={setPhone} />

            {/* Under 1024 px the number, Call and the script come first; the case's data and
                the earlier calls go to the end, folded behind a line each. */}
            <CaseSample served={served} />

            {interrupted ? (
              <InterruptedNotice
                projectId={projectId}
                interviewId={interruptedInterviewId}
                earlyExit={served.earlyExit}
                exitReason={exitReason}
                setExitReason={setExitReason}
              />
            ) : served.scripts?.intro.length ? (
              <ScriptBox scripts={served.scripts.intro} />
            ) : null}

            <OutcomePicker
              choices={choices}
              outcome={outcome}
              choose={choose}
              outcomeRef={outcomeRef}
            />

            {outcome && served.scripts?.outcomes[outcome]?.length ? (
              <ScriptBox scripts={served.scripts.outcomes[outcome]} />
            ) : null}

            {outcome === 'do_not_contact' ? (
              <p className="rounded-md border border-amber-200 bg-amber-50 p-3 text-sm" role="note">
                {t('cati.doNotContactHint')}
              </p>
            ) : null}

            {outcome && needsCallbackTime(outcome) ? (
              <CallbackPicker
                tz={tz}
                now={now}
                hours={hours}
                anyHour={anyHour}
                callback={callback}
                setCallback={setCallback}
                callbackDate={callbackDate}
                callbackProblem={callbackProblem}
                callbackFor={callbackFor}
                setCallbackFor={setCallbackFor}
              />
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

            <SaveRow
              outcome={outcome}
              armed={armed}
              canSave={canSave}
              interrupted={interrupted}
              skip={skip}
              callbackProblem={callbackProblem}
              exitMissing={exitMissing}
              needsQuestionnaire={!qid && !served.questionnaireId}
            />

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
        {/* The keys, behind an (i): the screen opens with the case, not with a line of help.
            A touch screen has no keys: not shown there (a local rule until R8's common one). */}
        <p
          className="text-xs text-slate-600 [@media(hover:none)]:hidden pointer-coarse:hidden"
          data-testid="calls-keys"
        >
          {t('cati.keysLabel')}
          <InfoTip
            id="cati-keys"
            term={t('cati.keysLabel')}
            text={t('cati.shortcuts')}
            align="start"
          />
        </p>
      </section>
    </div>
  );
}
