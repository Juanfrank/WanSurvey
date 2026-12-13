import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import {
  createInterview,
  own,
  respondentFromCase,
  type CompiledQuestionnaire,
  type InterviewSession,
} from '@wansurvey/logic';
import type { Question } from '@wansurvey/schema';
import { useEffect, useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { Dialog } from '../ui/Dialog.js';
import { inputCls, smallBtn } from '../ui/fields.js';
import { useCan } from '../ui/useCan.js';
import {
  dispositionLabel,
  localiseError,
  modeLabel,
  useNote,
  type Note,
} from '../i18n-messages.js';
import { useMe } from '../routes/AppLayout.js';
import { Button, PageHeader } from '../routes/ui.js';
import { FlagChips, minutes } from './ReviewTab.js';
import { dateTime, dateTimePlain } from '../format.js';
import { must } from '@wansurvey/schema';
import { useProject, useSaveMutation } from '../queries.js';
import { useConfirm } from '../ui/confirm.js';

type To = 'in_review' | 'approved' | 'returned' | 'rejected';

export interface ReviewComment {
  id: string;
  variable: string | null;
  body: string;
  author: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

interface Detail {
  interview: {
    id: string;
    externalId: string | null;
    interviewer: string | null;
    mode: string;
    language: string;
    status: string;
    disposition: string | null;
    startedAt: string;
    submittedAt: string | null;
    activeMs: number;
    flags: Record<string, unknown>;
    sampled: boolean;
    submissions: number;
    state: Record<string, unknown>;
    entryPass?: number;
    /** Differences with the second paper entry still to resolve (approval waits for them). */
    openDifferences?: number;
  };
  context: { case?: Record<string, unknown> };
  compiled: CompiledQuestionnaire;
  timings: Record<string, number>;
  notes: { key: string; text: string }[];
  warnings: { key: string; ruleId: string }[];
  paper: { date?: string | null; minutes?: number | null } | null;
  history: {
    variable: string;
    oldValue: unknown;
    newValue: unknown;
    at: string;
    source: string;
    reason: string | null;
    by: string | null;
  }[];
  comments: ReviewComment[];
  allowed: To[];
  /** Until when this person may take back their own approval (null: they may not). */
  undoUntil?: string | null;
  /** Rejecting sends the case back to the field (the project's review settings). */
  rejectReopensCase?: boolean;
  canCorrect: boolean;
  canComment: boolean;
}

export function shownValue(v: unknown, session: InterviewSession, key: string): string {
  if (v === null || v === undefined || v === '') return '—';
  const name = key.replace(/\[\d+\]/g, '').replace(/^.*\./s, '');
  if (typeof v === 'object' && '$special' in v)
    return session.specialLabel((v as { $special: 'DK' }).$special);
  if (typeof v === 'number' || typeof v === 'string') {
    const label = session.labelOf(name, v);
    return label ? `${v} · ${label}` : String(v);
  }
  if (Array.isArray(v) && v.every((x) => typeof x !== 'object'))
    return v.map((x) => session.labelOf(name, x as string) ?? String(x)).join(', ');
  return JSON.stringify(v);
}

/**
 * The review screen (R4): the interview read-only along the path it took, with time per
 * question, notes, confirmed warnings, every change and the comment threads; corrections and
 * the status changes the reviewer may make. Keys (shown on the buttons, from the language so
 * they read as the word: A approve, D "devolver" / R "return"); rejecting, which has no way back,
 * has none. After a decision, the next interview of the queue is one click away.
 */
export function ReviewPage() {
  const { projectId, interviewId } = useParams({
    from: '/app/projects/$projectId/review/$interviewId',
  });
  const { t } = useTranslation();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const detail = useQuery({
    queryKey: ['review', interviewId],
    queryFn: () => api<Detail>(`/review/interviews/${interviewId}`),
  });
  // The breadcrumb: the project (shared with the project page) and the tab the queue is in,
  // called Supervision where it also holds the metrics.
  const project = useProject(projectId);
  const metricsTeam = useCan('metrics.team', projectId);
  const metricsOwn = useCan('metrics.own', projectId);
  const [message, setMessage] = useNote();
  const [dialog, setDialog] = useState<To | null>(null);
  const moveFormId = useId();
  const [text, setText] = useState('');
  const [correcting, setCorrecting] = useState<string | null>(null);
  const [commenting, setCommenting] = useState<string | null | undefined>(undefined);
  const [onlyIssues, setOnlyIssues] = useState(false);
  const d = detail.data;

  const session = useMemo(() => {
    if (!d) return null;
    const s = createInterview(d.compiled, {
      mode: d.interview.mode as never,
      language: d.interview.language,
      seed: d.interview.id,
      now: () => new Date(d.interview.startedAt),
      context: { case: d.context.case ?? {}, respondent: respondentFromCase(d.context.case ?? {}) },
      state: d.interview.state,
    });
    s.drainEvents();
    return s;
  }, [d]);

  const refresh = () => qc.invalidateQueries({ queryKey: ['review', interviewId] });
  const keyOf: Partial<Record<To, string>> = {
    approved: t('review.screen.keyOf.approved'),
    returned: t('review.screen.keyOf.returned'),
  };
  // The next interview waiting in the queue, offered once this one is decided.
  const decided = !!d && !['submitted', 'in_review'].includes(d.interview.status);
  const queue = useQuery({
    queryKey: ['review-queue', projectId, 'next'],
    queryFn: () => api<{ rows: { id: string }[] }>(`/projects/${projectId}/review/queue?limit=2`),
    enabled: decided,
  });
  const nextId = queue.data?.rows.find((r) => r.id !== interviewId)?.id;
  // The undo of one's own approval, shown while the server allows it.
  const [undoShown, setUndoShown] = useState(false);
  const undoUntil = d?.undoUntil ? Date.parse(d.undoUntil) : 0;
  useEffect(() => {
    const left = undoUntil - Date.now();
    setUndoShown(left > 0);
    if (left <= 0) return;
    const timer = setTimeout(() => setUndoShown(false), left);
    return () => clearTimeout(timer);
  }, [undoUntil]);
  const move = useSaveMutation({
    mutationFn: ({ undo: _undo, ...v }: { to: To; comment?: string; undo?: boolean }) =>
      api(`/review/interviews/${interviewId}/transition`, { method: 'POST', body: v }),
    onSuccess: async (_r, v) => {
      setDialog(null);
      setText('');
      setMessage(
        v.undo
          ? { key: 'review.screen.undone' }
          : { key: 'review.screen.done', vars: { status: { key: `interview.status.${v.to}` } } },
      );
      await qc.invalidateQueries({ queryKey: ['review-queue', projectId] });
      await refresh();
    },
    setNote: setMessage,
  });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!d || dialog || correcting || commenting !== undefined) return;
      if ((e.target as HTMLElement).closest('input, textarea, select')) return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (key === keyOf.approved && d.allowed.includes('approved')) {
        e.preventDefault();
        move.mutate({ to: 'approved' });
      } else if (key === keyOf.returned && d.allowed.includes('returned')) {
        e.preventDefault();
        setDialog('returned');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (detail.error) return <p role="alert">{localiseError(t, detail.error)}</p>;
  if (!d || !session) return <p aria-busy="true">…</p>;
  const path = session.path().filter((e) => e.kind === 'question');
  const answers = session.getAnswers();
  const byKey = (k: string | null) => d.comments.filter((c) => c.variable === k);
  const historyOf = (k: string) => d.history.filter((h) => h.variable === k);
  // A question with something to look at: a confirmed warning, a note, a comment or a change.
  const hasIssue = (k: string) =>
    d.warnings.some((w) => w.key === k) ||
    d.notes.some((n) => n.key === k) ||
    byKey(k).length > 0 ||
    historyOf(k).length > 1 ||
    historyOf(k).some((h) => h.reason === 'correction');
  const issues = path.filter((e) => hasIssue(e.key)).length;
  const shown = onlyIssues ? path.filter((e) => hasIssue(e.key)) : path;
  /** An approved interview is reopened (back to review), not reviewed. */
  const reopening = d.interview.status === 'approved';

  return (
    <div className="flex flex-col gap-4 text-sm" data-testid="review-screen">
      {/* The breadcrumb is the title, on the top row beside the account. */}
      <PageHeader
        parents={[
          <Link
            key="projects"
            to="/projects"
            activeOptions={{ exact: true }}
            className="hover:underline"
          >
            {t('designer.projects')}
          </Link>,
          <Link
            key="project"
            to="/projects/$projectId"
            params={{ projectId }}
            activeOptions={{ exact: true }}
            className="hover:underline"
          >
            {project.data?.name ?? '…'}
          </Link>,
          <Link
            key="review"
            to="/projects/$projectId"
            params={{ projectId }}
            search={{ tab: 'review' }}
            className="hover:underline"
          >
            {metricsTeam || metricsOwn ? t('cases.tabs.supervision') : t('cases.tabs.review')}
          </Link>,
        ]}
        title={t('review.screen.title', {
          id: d.interview.externalId ?? d.interview.id.slice(0, 8),
        })}
      />
      <header className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-slate-200 bg-white px-4 py-2 shadow-sm">
        <span>{d.interview.interviewer ?? '—'}</span>
        <span>{modeLabel(t, d.interview.mode)}</span>
        <span data-testid="review-status" data-status={d.interview.status}>
          {t('review.screen.status', {
            status: t(`interview.status.${d.interview.status}`, {
              defaultValue: d.interview.status,
            }),
          })}
          {d.interview.disposition ? ` · ${dispositionLabel(t, d.interview.disposition)}` : ''}
        </span>
        <span className="tabular-nums">
          {t('review.screen.length', { time: minutes(d.interview.activeMs) })}
        </span>
        {d.interview.submissions > 1 ? (
          <span>{t('review.queue.round', { n: d.interview.submissions })}</span>
        ) : null}
        <FlagChips flags={d.interview.flags} />
        {d.paper?.date || d.paper?.minutes ? (
          <span>
            {t('review.screen.paper', {
              date: d.paper.date ?? '—',
              minutes: d.paper.minutes ?? '—',
            })}
          </span>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {d.allowed.length ? (
            // Keyboard hints only where there is a keyboard (R8).
            <span className="text-xs text-slate-600" data-kbd-hint="">
              {t('review.screen.keys')}
            </span>
          ) : null}
          {d.allowed.map((to) => (
            <Button
              key={to}
              type="button"
              variant={to === 'approved' ? 'primary' : 'secondary'}
              size="sm"
              disabled={move.isPending}
              aria-keyshortcuts={keyOf[to]?.toUpperCase()}
              onClick={async () => {
                if (to === 'returned' || to === 'rejected') return setDialog(to);
                // Reopening an approved interview (only whoever runs the project is offered it).
                if (reopening && !(await confirm({ message: t('review.screen.reopenConfirm') })))
                  return;
                move.mutate({ to });
              }}
            >
              {t(`review.screen.actions.${reopening && to === 'in_review' ? 'reopen' : to}`)}
              {keyOf[to] ? (
                <kbd
                  aria-hidden="true"
                  className="ml-1.5 text-xs opacity-80 [@media(hover:none)]:hidden pointer-coarse:hidden"
                >
                  {keyOf[to].toUpperCase()}
                </kbd>
              ) : null}
            </Button>
          ))}
        </div>
      </header>
      <AudioPlayer projectId={projectId} interviewId={interviewId} />
      <div className="flex flex-wrap items-center gap-3">
        <p role="status" aria-live="polite" className="empty:hidden" data-testid="review-message">
          {message}
        </p>
        {undoShown && d.interview.status === 'approved' ? (
          <button
            type="button"
            className={smallBtn}
            disabled={move.isPending}
            data-testid="review-undo"
            onClick={() => move.mutate({ to: 'in_review', undo: true })}
          >
            {t('review.screen.undo')}
          </button>
        ) : null}
        {decided && nextId ? (
          <Link
            to="/projects/$projectId/review/$interviewId"
            params={{ projectId, interviewId: nextId }}
            className="touch-link text-sm font-semibold text-indigo-ink-700 underline"
            data-testid="review-next"
          >
            {t('review.screen.next')}
          </Link>
        ) : decided && queue.data ? (
          <span className="text-sm text-slate-600" data-testid="review-queue-empty">
            {t('review.screen.queueEmpty')}
          </span>
        ) : null}
      </div>
      {d.interview.openDifferences ? (
        <p
          className="rounded-md border-l-4 border-amber-400 bg-amber-50 px-3 py-2"
          data-testid="entries-differ"
        >
          {t('review.screen.entriesDiffer', { count: d.interview.openDifferences })}
        </p>
      ) : null}

      <section
        aria-labelledby="review-path"
        className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
      >
        <div className="mb-2 flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <h2 id="review-path" className="text-base font-semibold">
            {t('review.screen.path')}
          </h2>
          <span className="text-xs text-slate-600" data-testid="issue-count">
            {t('review.screen.issues', { count: issues })}
          </span>
          {issues ? (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={onlyIssues}
                onChange={(e) => setOnlyIssues(e.target.checked)}
              />
              {t('review.screen.onlyIssues')}
            </label>
          ) : null}
        </div>
        <ol className="flex flex-col divide-y divide-slate-100">
          {shown.map((e) => {
            const v = answers[e.key];
            const changes = historyOf(e.key);
            // A reviewer's corrections, always in sight: the original value must not disappear
            // behind the corrected one, even when it is the only change.
            const corrections = changes.filter((h) => h.reason === 'correction');
            const notes = d.notes.filter((n) => n.key === e.key);
            const warns = d.warnings.filter((w) => w.key === e.key);
            const comments = byKey(e.key);
            const ms = d.timings[e.key];
            return (
              <li key={e.key} className="flex flex-col gap-1 py-2" data-qkey={e.key}>
                <div className="flex flex-wrap items-baseline gap-x-3">
                  <span className="font-mono text-xs text-slate-600">{e.key}</span>
                  <span className="flex-1">{session.text(e.key)}</span>
                  {warns.length ? (
                    <span
                      className="rounded bg-amber-100 px-1.5 py-0.5 text-xs font-medium text-amber-ink-900"
                      data-testid="question-warning"
                    >
                      {t('review.screen.warningBadge', { count: warns.length })}
                    </span>
                  ) : null}
                  {ms !== undefined ? (
                    <span className="tabular-nums text-xs text-slate-600">
                      {t('review.screen.time', { s: Math.round(ms / 100) / 10 })}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium" data-testid="answer">
                    {v === undefined || v === null ? (
                      <span className="text-slate-600">{t('review.screen.noAnswer')}</span>
                    ) : (
                      shownValue(v, session, e.key)
                    )}
                  </span>
                  {changes.length > 1 ? (
                    <details className="text-xs">
                      <summary className="cursor-pointer text-slate-600 pointer-coarse:py-3.5">
                        {t('review.screen.changes', { count: changes.length })}
                      </summary>
                      <ul>
                        {changes.map((h, i) => (
                          <li key={i}>
                            {shownValue(h.oldValue, session, e.key)} →{' '}
                            {shownValue(h.newValue, session, e.key)} ·{' '}
                            {h.by ?? t(`interview.source.${h.source}`, { defaultValue: h.source })}
                            {h.reason
                              ? ` (${t(`interview.reason.${h.reason}`, { defaultValue: h.reason })})`
                              : ''}{' '}
                            · {dateTimePlain(h.at)}
                          </li>
                        ))}
                      </ul>
                    </details>
                  ) : null}
                  {d.canComment ? (
                    <button type="button" className={smallBtn} onClick={() => setCommenting(e.key)}>
                      {t('review.screen.comment')}
                      <span className="sr-only"> {e.key}</span>
                    </button>
                  ) : null}
                  {d.canCorrect ? (
                    <button type="button" className={smallBtn} onClick={() => setCorrecting(e.key)}>
                      {t('review.screen.correct')}
                      <span className="sr-only"> {e.key}</span>
                    </button>
                  ) : null}
                </div>
                {corrections.map((h, i) => (
                  <p
                    key={`c${i}`}
                    className="text-xs text-slate-700"
                    data-testid="answer-correction"
                  >
                    {t('review.screen.correction', {
                      from: shownValue(h.oldValue, session, e.key),
                      to: shownValue(h.newValue, session, e.key),
                      by: h.by ?? t(`interview.source.${h.source}`, { defaultValue: h.source }),
                      date: dateTimePlain(h.at),
                    })}
                  </p>
                ))}
                {notes.map((n, i) => (
                  <p key={`n${i}`} className="text-xs text-slate-700">
                    {t('review.screen.note', { text: n.text })}
                  </p>
                ))}
                {warns.map((w, i) => (
                  <p key={`w${i}`} className="text-xs text-amber-ink-900">
                    {t('review.screen.warning', { rule: w.ruleId })}
                  </p>
                ))}
                <CommentList comments={comments} onChange={refresh} />
              </li>
            );
          })}
        </ol>
      </section>

      <section aria-labelledby="review-comments" className="flex flex-col gap-2">
        <h2 id="review-comments" className="text-base font-semibold">
          {t('review.screen.comments')}
        </h2>
        <CommentList comments={byKey(null)} onChange={refresh} />
        {d.canComment ? (
          <div>
            <button type="button" className={smallBtn} onClick={() => setCommenting(null)}>
              {t('review.screen.addComment')}
            </button>
          </div>
        ) : null}
      </section>

      {dialog ? (
        <Dialog
          title={
            dialog === 'returned' ? t('review.screen.returnTitle') : t('review.screen.rejectTitle')
          }
          onClose={() => setDialog(null)}
          footer={
            <>
              <Button type="button" variant="secondary" onClick={() => setDialog(null)}>
                {t('common.cancel')}
              </Button>
              {dialog === 'rejected' ? (
                // Final, so drawn as destructive, and only with a reason (as returning).
                <button
                  type="submit"
                  form={moveFormId}
                  className="rounded-md border border-red-700 bg-red-700 px-4 py-2 text-sm font-semibold text-on-fill hover:border-red-800 hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-50"
                  disabled={move.isPending || !text.trim()}
                >
                  {t('review.screen.rejectButton')}
                </button>
              ) : (
                <Button type="submit" form={moveFormId} disabled={move.isPending || !text.trim()}>
                  {t('common.confirm')}
                </Button>
              )}
            </>
          }
        >
          <form
            id={moveFormId}
            className="flex flex-col gap-3 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              if (!text.trim()) return;
              move.mutate({ to: dialog, comment: text.trim() });
            }}
          >
            <p>
              {dialog === 'returned'
                ? t('review.screen.returnHelp')
                : t('review.screen.rejectHelp')}
            </p>
            {dialog === 'rejected' ? (
              <p className="font-medium text-red-ink-800" data-testid="reject-final">
                {t(
                  d.rejectReopensCase
                    ? 'review.screen.rejectFinalReopens'
                    : 'review.screen.rejectFinal',
                )}
              </p>
            ) : null}
            <label className="flex flex-col gap-1">
              <span className="font-medium">{t('review.screen.commentText')}</span>
              <textarea
                className={`${inputCls} min-h-[5rem]`}
                value={text}
                required
                onChange={(e) => setText(e.target.value)}
              />
            </label>
          </form>
        </Dialog>
      ) : null}
      {commenting !== undefined ? (
        <CommentDialog
          interviewId={interviewId}
          variable={commenting}
          onClose={() => setCommenting(undefined)}
          onDone={async () => {
            setCommenting(undefined);
            await refresh();
          }}
        />
      ) : null}
      {correcting ? (
        <CorrectDialog
          interviewId={interviewId}
          session={session}
          compiled={d.compiled}
          variable={correcting}
          onClose={() => setCorrecting(null)}
          onDone={async (msg) => {
            setCorrecting(null);
            setMessage(msg);
            await refresh();
          }}
        />
      ) : null}
    </div>
  );
}

/** Comments with who and when, each one markable as dealt with. */
export function CommentList({
  comments,
  onChange,
}: {
  comments: ReviewComment[];
  onChange?: () => unknown;
}) {
  const { t } = useTranslation();
  if (!comments.length) return null;
  return (
    <ul className="flex flex-col gap-1" data-testid="comments">
      {comments.map((c) => (
        <li
          key={c.id}
          className={`rounded-md border-l-4 px-2 py-1 text-sm ${c.resolvedAt ? 'border-slate-300 bg-slate-50 text-slate-600' : 'border-amber-400 bg-amber-50'}`}
        >
          <span className="font-medium">{c.author ?? '—'}</span>{' '}
          <span className="text-xs text-slate-600">{dateTime(c.createdAt)}</span>
          {c.resolvedAt ? (
            <span className="ml-1 text-xs">({t('review.screen.resolved')})</span>
          ) : null}
          <p className="whitespace-pre-line">{c.body}</p>
          {onChange ? (
            <button
              type="button"
              className="touch-link text-xs text-indigo-ink-700 underline"
              onClick={() =>
                void api(`/review/comments/${c.id}/resolve`, { method: 'POST' }).then(onChange)
              }
            >
              {c.resolvedAt ? t('common.reopen') : t('review.screen.resolve')}
            </button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

export function CommentDialog({
  interviewId,
  variable,
  onClose,
  onDone,
}: {
  interviewId: string;
  variable: string | null;
  onClose(): void;
  onDone(): unknown;
}) {
  const { t } = useTranslation();
  const [body, setBody] = useState('');
  const [error, setError] = useNote();
  const formId = useId();
  return (
    <Dialog
      title={
        variable ? `${t('review.screen.comment')} · ${variable}` : t('review.screen.addComment')
      }
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={!body.trim()}>
            {t('review.screen.send')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          api(`/review/interviews/${interviewId}/comments`, {
            method: 'POST',
            body: { variable, body: body.trim() },
            idempotent: true,
          }).then(onDone, (err: unknown) => setError({ error: err }));
        }}
      >
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t('review.screen.commentText')}</span>
          <textarea
            className={`${inputCls} min-h-[5rem]`}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
        </label>
        <p role="alert" className="empty:hidden text-red-ink-800">
          {error}
        </p>
      </form>
    </Dialog>
  );
}

function CorrectDialog({
  interviewId,
  session,
  compiled,
  variable,
  onClose,
  onDone,
}: {
  interviewId: string;
  session: InterviewSession;
  compiled: CompiledQuestionnaire;
  variable: string;
  onClose(): void;
  onDone(message: Note): unknown;
}) {
  const { t } = useTranslation();
  const name = variable.replace(/\[\d+\]/g, '').replace(/^.*\./s, '');
  const info = own(compiled.vars, name);
  const q = info
    ? (must(compiled.nodes[info.node], `the node of question ${name}`).def as Question)
    : null;
  const options =
    q && (q.type === 'single' || q.type === 'multi') ? session.optionsFor(variable).options : [];
  const current = session.getAnswer(variable);
  const [value, setValue] = useState(
    current === null ? '' : Array.isArray(current) ? current.join(',') : String(current),
  );
  const [reason, setReason] = useState('');
  const [error, setError] = useNote();
  const formId = useId();
  const parse = (): unknown => {
    if (!q) return value;
    if (q.type === 'numeric') return value === '' ? null : Number(value);
    if (q.type === 'single') return value === '' ? null : Number(value);
    if (q.type === 'multi')
      return value
        .split(/[,\s]+/)
        .filter(Boolean)
        .map(Number);
    return value;
  };
  return (
    <Dialog
      title={t('review.screen.correctTitle', { key: variable })}
      onClose={onClose}
      footer={
        <>
          <Button type="button" variant="secondary" onClick={onClose}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={reason.trim().length < 3}>
            {t('review.screen.correct')}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3 text-sm"
        onSubmit={(e) => {
          e.preventDefault();
          api<{ cleared: string[]; restored: string[] }>(
            `/review/interviews/${interviewId}/correct`,
            {
              method: 'POST',
              body: { variable, value: parse(), reason: reason.trim() },
            },
          ).then(
            (r) =>
              onDone({
                key: 'review.screen.corrected',
                vars: {
                  cleared: {
                    parts: [
                      r.cleared.length
                        ? { key: 'review.screen.cleared', vars: { keys: r.cleared.join(', ') } }
                        : null,
                      r.restored.length
                        ? { key: 'review.screen.restored', vars: { keys: r.restored.join(', ') } }
                        : null,
                    ],
                  },
                },
              }),
            (err: unknown) => setError({ error: err }),
          );
        }}
      >
        <p className="text-slate-700">{session.text(variable)}</p>
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t('review.screen.value')}</span>
          {q?.type === 'single' ? (
            <select className={inputCls} value={value} onChange={(e) => setValue(e.target.value)}>
              <option value="">—</option>
              {options.map((o) => (
                <option key={String(o.code)} value={String(o.code)}>
                  {o.code} · {o.label}
                </option>
              ))}
            </select>
          ) : (
            <input
              className={inputCls}
              type={q?.type === 'numeric' ? 'number' : 'text'}
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t('review.screen.reason')}</span>
          <textarea
            className={`${inputCls} min-h-[3rem]`}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </label>
        <p role="alert" className="empty:hidden text-red-ink-800">
          {error}
        </p>
      </form>
    </Dialog>
  );
}

interface Segment {
  segment: number;
  durationMs: number;
}

/**
 * The recording of an interview, for those who may listen (`audio.listen`): the segments play
 * one after another from the server, which streams them and logs each listening.
 */
function AudioPlayer({ projectId, interviewId }: { projectId: string; interviewId: string }) {
  const { t } = useTranslation();
  const me = useMe();
  const may = !!me.data?.permissions.includes('audio.listen');
  const q = useQuery({
    queryKey: ['interview-audio', interviewId],
    queryFn: () => api<Segment[]>(`/projects/${projectId}/interviews/${interviewId}/audio`),
    enabled: may,
  });
  const [i, setI] = useState(0);
  const segments = q.data ?? [];
  // The part playing; none when the list came back shorter than the part reached.
  const current = segments[i];
  if (!may || !current) return null;
  const seconds = Math.round(segments.reduce((n, s) => n + s.durationMs, 0) / 1000);
  return (
    <section
      aria-label={t('review.audio.title')}
      className="flex flex-wrap items-center gap-3 rounded-md border border-slate-200 bg-white p-3"
      data-testid="audio-player"
    >
      <span className="font-medium">{t('review.audio.title')}</span>
      <span className="text-sm text-slate-600">
        {t('review.audio.length', { parts: segments.length, seconds })}
      </span>
      <audio
        key={current.segment}
        controls
        autoPlay={i > 0}
        preload="none"
        src={`/api/v1/projects/${projectId}/interviews/${interviewId}/audio/${current.segment}`}
        onEnded={() => setI((n) => (n + 1 < segments.length ? n + 1 : n))}
      />
      <span className="text-sm tabular-nums">
        {t('review.audio.part', { n: i + 1, of: segments.length })}
      </span>
    </section>
  );
}
