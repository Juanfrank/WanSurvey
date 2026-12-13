import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import type { Mode } from '@wansurvey/schema';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { controlCls, smallBtn } from '../ui/fields.js';
import { dispositionLabel, modeLabel, useNote } from '../i18n-messages.js';
import { CallList, type CallRow } from '../cati/CallsTab.js';
import { startInterview } from '../interview/useInterview.js';
import { Dialog } from '../ui/Dialog.js';
import { Button, DataTable, type DataColumn } from '../routes/ui.js';
import { dateTime, timeOnly } from '../format.js';
import { must } from '@wansurvey/schema';

interface QuestionnaireRow {
  id: string;
  name: string;
  publishedVersions: number;
  modes?: Mode[];
}

const MODES: Mode[] = ['CAPI', 'CATI'];

/** The case an interview is being started (or resumed) on. */
export interface StartTarget {
  caseId: string;
  externalId: string;
  resume: boolean;
}

/** The project's questionnaires an interviewer can start, and the modes each offers (Q1). */
function useStartChoices(projectId: string) {
  const list = useQuery({
    queryKey: ['questionnaires', projectId],
    queryFn: () => api<QuestionnaireRow[]>(`/projects/${projectId}/questionnaires`),
  });
  // Interviewers start face-to-face or phone interviews, in the questionnaire's modes (Q1).
  const modesOf = (q?: QuestionnaireRow) =>
    MODES.filter((m) => !q?.modes?.length || q.modes.includes(m));
  const usable = (list.data ?? []).filter((q) => q.publishedVersions > 0 && modesOf(q).length > 0);
  return { list, usable, modesOf };
}

/** Starts the interview on the server, then opens it. */
function useOpenInterview(projectId: string) {
  const navigate = useNavigate();
  return async (caseId: string, questionnaireId: string, mode: Mode) => {
    const p = await startInterview(projectId, { caseId, questionnaireId, mode });
    await navigate({
      to: '/projects/$projectId/interviews/$interviewId',
      params: { projectId, interviewId: p.interview.id },
    });
  };
}

/**
 * The choice of questionnaire and mode, then "Start interview": inline in the case panel, or
 * (`inDialog`) as a dialog whose buttons stay in its fixed footer, tied to the form by its id.
 */
function StartForm({
  projectId,
  target,
  onCancel,
  inDialog,
}: {
  projectId: string;
  target: StartTarget;
  onCancel(): void;
  inDialog?: boolean;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const { usable, modesOf } = useStartChoices(projectId);
  const open = useOpenInterview(projectId);
  const [qid, setQid] = useState('');
  const [picked, setMode] = useState<Mode>('CAPI');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useNote();
  const chosen = qid || usable[0]?.id || '';
  const offered = modesOf(usable.find((q) => q.id === chosen));
  const mode = offered.includes(picked) ? picked : (offered[0] ?? 'CAPI');

  const go = async () => {
    setBusy(true);
    setError(null);
    try {
      await open(target.caseId, chosen, mode);
    } catch (e) {
      setError({ error: e });
      setBusy(false);
    }
  };

  const buttons = (
    <>
      <Button type="submit" form={formId} busy={busy} disabled={!chosen}>
        {target.resume ? t('interview.resumeCase') : t('interview.start')}
      </Button>
      <button type="button" className={smallBtn} onClick={onCancel}>
        {t('interview.close')}
      </button>
    </>
  );
  const form = (
    <form
      id={formId}
      className={
        inDialog
          ? 'flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end'
          : 'flex flex-wrap items-end gap-3 rounded-md border border-indigo-200 bg-indigo-50 p-3'
      }
      aria-label={t('interview.startTitle', { id: target.externalId })}
      onSubmit={(e) => {
        e.preventDefault();
        void go();
      }}
    >
      {usable.length > 1 ? (
        <label className="flex min-w-0 flex-col gap-1">
          <span className="font-medium">{t('interview.questionnaire')}</span>
          <select
            className={`${controlCls} w-auto max-w-full`}
            value={chosen}
            onChange={(e) => setQid(e.target.value)}
          >
            {usable.map((q) => (
              <option key={q.id} value={q.id}>
                {q.name}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {!target.resume ? (
        <label className="flex min-w-0 flex-col gap-1">
          <span className="font-medium">{t('interview.mode')}</span>
          <select
            className={`${controlCls} w-auto max-w-full`}
            value={mode}
            onChange={(e) => setMode(e.target.value as Mode)}
          >
            {offered.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      {inDialog ? null : buttons}
    </form>
  );
  const status = (
    <p role="status" aria-live="polite" className="text-red-ink-800 empty:hidden">
      {error}
    </p>
  );
  if (!inDialog)
    return (
      <>
        {form}
        {status}
      </>
    );
  return (
    <Dialog
      title={t('interview.startTitle', { id: target.externalId })}
      onClose={onCancel}
      footer={<div className="flex flex-wrap items-center justify-end gap-2">{buttons}</div>}
    >
      <div className="flex flex-col gap-2 text-sm">
        {form}
        {status}
      </div>
    </Dialog>
  );
}

/**
 * The dialog asking for the questionnaire and the mode before an interview starts from a work
 * list. It belongs to the screen, not to the row: the row is drawn again (table or card) when
 * the width crosses 600 px, and the dialog must stay open (R5).
 */
export function StartInterviewDialog({
  projectId,
  target,
  onClose,
}: {
  projectId: string;
  target: StartTarget;
  onClose(): void;
}) {
  return <StartForm projectId={projectId} target={target} onCancel={onClose} inDialog />;
}

/**
 * A work list's row button to start (or resume) an interview: with nothing to choose (one
 * questionnaire, and one mode or a resume) it starts at once; otherwise it asks the screen to
 * open `StartInterviewDialog` (`onChoose`). A failure to start goes to `onError`.
 */
export function StartInterviewButton({
  projectId,
  target,
  label,
  ariaLabel,
  onChoose,
  onError,
}: {
  projectId: string;
  target: StartTarget;
  label: string;
  ariaLabel: string;
  onChoose(target: StartTarget): void;
  onError(error: unknown): void;
}) {
  const navigate = useNavigate();
  const { list, usable, modesOf } = useStartChoices(projectId);
  const open = useOpenInterview(projectId);
  const [busy, setBusy] = useState(false);
  if (list.isSuccess && !usable.length) return null;
  const offered = modesOf(usable[0]);
  const direct = usable.length === 1 && (target.resume || offered.length === 1);
  const go = async () => {
    setBusy(true);
    try {
      await open(
        target.caseId,
        must(usable[0], 'a questionnaire to start').id,
        offered[0] ?? 'CAPI',
      );
    } catch (e) {
      onError(e);
      setBusy(false);
    }
  };
  return (
    <Button
      type="button"
      size="sm"
      className="whitespace-nowrap"
      aria-label={ariaLabel}
      busy={busy}
      disabled={!list.isSuccess}
      onClick={() =>
        !direct
          ? onChoose(target)
          : !target.resume && offered[0] === 'CATI'
            ? // A phone case goes through the call screen, as from the case panel.
              void navigate({
                to: '/projects/$projectId',
                params: { projectId },
                search: { tab: 'calls', call: target.caseId },
              })
            : void go()
      }
    >
      {label}
    </Button>
  );
}

/**
 * Start (or resume) an interview from the case panel: the person confirms the questionnaire and
 * the mode, then the interview opens.
 */
export function StartInterview({
  projectId,
  caseId,
  externalId,
  resume,
}: {
  projectId: string;
  caseId: string;
  externalId: string;
  resume: boolean;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const { list, usable, modesOf } = useStartChoices(projectId);

  if (list.isSuccess && !usable.length)
    return <p className="text-slate-600">{t('interview.noQuestionnaire')}</p>;
  return (
    <div className="flex flex-col gap-2" data-testid="start-interview">
      {!open ? (
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={!list.isSuccess} onClick={() => setOpen(true)}>
            {resume ? t('interview.resumeCase') : t('interview.start')}
          </Button>
          {/* A phone case goes through the call screen: number, outcome, then the interview. */}
          {!resume && usable.some((q) => modesOf(q).includes('CATI')) ? (
            <Button
              type="button"
              variant="secondary"
              onClick={() =>
                void navigate({
                  to: '/projects/$projectId',
                  params: { projectId },
                  search: { tab: 'calls', call: caseId },
                })
              }
            >
              {t('interview.callCase')}
            </Button>
          ) : null}
        </div>
      ) : (
        <StartForm
          projectId={projectId}
          target={{ caseId, externalId, resume }}
          onCancel={() => setOpen(false)}
        />
      )}
    </div>
  );
}

interface HistoryRow {
  id: string;
  status: string;
  mode: string;
  disposition: string | null;
  version: number;
  interviewer: string | null;
  startedAt: string;
  endedAt: string | null;
  events: {
    variable: string;
    oldValue: unknown;
    newValue: unknown;
    at: string;
    source: string;
    reason: string | null;
    by: string | null;
  }[];
}

/** One answer change, keyed by its place in the interview's list. */
type Change = HistoryRow['events'][number] & { key: string };

const show = (v: unknown) =>
  v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v);

/** The case's interviews with every answer change: old and new value, who, when and why. */
export function InterviewHistory({ projectId, caseId }: { projectId: string; caseId: string }) {
  const { t } = useTranslation();
  const rows = useQuery({
    queryKey: ['case-interviews', caseId],
    queryFn: () => api<HistoryRow[]>(`/projects/${projectId}/cases/${caseId}/interviews`),
  });
  const toColumn: DataColumn<Change> = {
    id: 'to',
    header: t('interview.to'),
    maxWidth: '14rem',
    title: (e) =>
      e.reason
        ? `${show(e.newValue)} (${t(`interview.reason.${e.reason}`, { defaultValue: e.reason })})`
        : show(e.newValue),
    cell: (e) => (
      <>
        {show(e.newValue)}
        {e.reason ? (
          <span className="ml-1 text-slate-600">
            ({t(`interview.reason.${e.reason}`, { defaultValue: e.reason })})
          </span>
        ) : null}
      </>
    ),
  };
  const historyColumns: DataColumn<Change>[] = [
    {
      id: 'variable',
      header: t('interview.variable'),
      sticky: 'start',
      cell: (e) => <span className="font-mono">{e.variable}</span>,
      title: (e) => e.variable,
    },
    { id: 'from', header: t('interview.from'), maxWidth: '14rem', cell: (e) => show(e.oldValue) },
    toColumn,
    { id: 'when', header: t('interview.when'), cell: (e) => timeOnly(e.at) },
    { id: 'who', header: t('interview.who'), priority: 2, cell: (e) => e.by ?? e.source },
  ];
  return (
    <section aria-labelledby="cd-interviews" data-testid="interviews">
      <h3 id="cd-interviews" className="mb-1 font-semibold">
        {t('interview.history')}
      </h3>
      {!rows.data?.length ? (
        <p className="text-slate-600">{t('interview.noHistory')}</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.data.map((r) => (
            <li key={r.id} className="rounded-md border border-slate-200 p-2" data-interview={r.id}>
              <p>
                <span className="font-medium">
                  {t(`interview.status.${r.status}`, { defaultValue: r.status })}
                </span>
                {r.disposition ? ` · ${dispositionLabel(t, r.disposition)}` : ''} ·{' '}
                {t('interview.historyRow', {
                  mode: r.mode,
                  version: r.version,
                  interviewer: r.interviewer ?? '—',
                })}
              </p>
              {r.events.length ? (
                <details>
                  <summary className="cursor-pointer text-sm">
                    {t('interview.change')} ({r.events.length})
                  </summary>
                  <DataTable
                    data-testid="answer-history"
                    className="mt-1"
                    label={`${t('interview.change')} · ${modeLabel(t, r.mode)} · ${timeOnly(r.startedAt)}`}
                    rows={r.events.map((e, i) => ({ ...e, key: String(i) }))}
                    rowKey={(e) => e.key}
                    rowLabel={(e) => `${e.variable} · ${timeOnly(e.at)}`}
                    rowProps={(e) => (e.reason ? { 'data-reason': e.reason } : {})}
                    columns={historyColumns}
                    // On a phone: "old → new (why)", then when and who, under the variable.
                    card={(e) => (
                      <>
                        <p className="break-words">
                          {show(e.oldValue)} <span aria-hidden="true">→</span>
                          <span className="sr-only">{t('interview.to')}</span> {toColumn.cell(e)}
                        </p>
                        <p className="text-xs text-slate-600">
                          {timeOnly(e.at)} · {e.by ?? e.source}
                        </p>
                      </>
                    )}
                  />
                </details>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** The case's phone calls, newest first. */
export function CallHistory({ projectId, caseId }: { projectId: string; caseId: string }) {
  const { t } = useTranslation();
  const rows = useQuery({
    queryKey: ['case-calls', caseId],
    queryFn: () => api<CallRow[]>(`/projects/${projectId}/cases/${caseId}/calls`),
  });
  if (!rows.data?.length) return null;
  return (
    <section aria-labelledby="cd-calls" data-testid="case-calls">
      <h3 id="cd-calls" className="mb-1 font-semibold">
        {t('cati.drawer.title')}
      </h3>
      <CallList rows={rows.data} />
    </section>
  );
}

/** A face-to-face visit that ended without an interview, as the case's details give it. */
export interface VisitRow {
  id: string;
  at: string;
  outcome: string;
  disposition: string | null;
  appointmentAt: string | null;
  note: string | null;
  interviewer: string | null;
}

/**
 * The case's visits without an interview (1.3), newest first: when, what happened, who went, the
 * appointment agreed and the interviewer's note; with how many the project allows.
 */
export function VisitHistory({ visits, max }: { visits: VisitRow[]; max?: number }) {
  const { t } = useTranslation();
  if (!visits.length) return null;
  return (
    <section aria-labelledby="cd-visits" data-testid="case-visits">
      <h3 id="cd-visits" className="mb-1 font-semibold">
        {max
          ? t('cases.detail.visitsOf', { count: visits.length, max })
          : t('cases.detail.visits', { count: visits.length })}
      </h3>
      <ul className="flex flex-col gap-1">
        {visits.map((v) => (
          <li key={v.id}>
            {t('cases.detail.visitRow', {
              when: dateTime(v.at),
              outcome: t(`device.visit.outcomes.${v.outcome}`, { defaultValue: v.outcome }),
              who: v.interviewer ?? '—',
            })}
            {v.appointmentAt
              ? ` · ${t('device.visit.appointmentAt', { date: dateTime(v.appointmentAt) })}`
              : ''}
            {v.note ? <span className="block text-slate-600">“{v.note}”</span> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
