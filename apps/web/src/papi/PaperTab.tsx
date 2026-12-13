import { useQuery } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, ApiError } from '../api.js';
import { controlCls, FoldedHelp, smallBtn } from '../ui/fields.js';
import { useCan } from '../ui/useCan.js';
import { number } from '../format.js';
import { localiseError, useNote } from '../i18n-messages.js';
import { startInterview } from '../interview/useInterview.js';
import { Dialog } from '../ui/Dialog.js';
import { Button, DataTable, type DataColumn } from '../routes/ui.js';
import { ScanForms } from './ScanForms.js';
import { useMedia } from '../routes/SideDrawer.js';
import type { MenuEntry } from '../routes/MoreMenu.js';
import { useSaveMutation } from '../queries.js';

interface Mismatch {
  id: string;
  externalId: string;
  variable: string;
  firstValue: unknown;
  secondValue: unknown;
  /** Who keyed each entry. */
  firstClerk: string | null;
  secondClerk: string | null;
}
interface Agreement {
  forms: number;
  formsWithDifferences: number;
  clerks: { name: string; forms: number; errors: number }[];
  variables: { variable: string; differences: number }[];
}
type Choice = { choice: 'first' | 'second' } | { choice: 'other'; value: unknown; note?: string };

/**
 * What the supervisor typed, as the question holds it: a number when the entries are numbers
 * (with a decimal point or comma), a list of codes when they are lists. `undefined` when it
 * cannot be one (empty, or not a number where a number is expected).
 */
export function typedValue(text: string, m: Pick<Mismatch, 'firstValue' | 'secondValue'>): unknown {
  const v = text.trim();
  if (!v) return undefined;
  const numeric = (x: string) => /^-?\d+([.,]\d+)?$/.test(x);
  const both = [m.firstValue, m.secondValue];
  if (both.some(Array.isArray))
    return v
      .split(/[\s;]+|,\s*/)
      .filter(Boolean)
      .map((x) => (numeric(x) ? Number(x.replace(',', '.')) : x));
  if (both.some((x) => typeof x === 'number'))
    return numeric(v) ? Number(v.replace(',', '.')) : undefined;
  return v;
}

const show = (v: unknown) =>
  v === null || v === undefined ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v);

/** Paper forms: keying by clerks, printing, and the double-entry differences (P1–P4). */
export function PaperTab({
  projectId,
  notice,
  questionnaireId,
}: {
  projectId: string;
  notice?: string;
  /** The questionnaire whose forms are keyed and printed; without it, the first published. */
  questionnaireId?: string;
}) {
  const canClerk = useCan('dataentry.key', projectId);
  const canConduct = useCan('interviews.conduct', projectId);
  const canKey = canClerk || canConduct;
  const canReview = useCan('interviews.review', projectId);
  // Scans are uploaded by clerks and by whoever runs the fieldwork.
  const canAll = useCan('cases.read_all', projectId);
  const canScan = canKey || canAll;
  return (
    <div className="flex flex-col gap-8 text-sm">
      {canKey ? (
        <KeyForm projectId={projectId} notice={notice} questionnaireId={questionnaireId} />
      ) : null}
      {canScan ? <ScanForms projectId={projectId} canComplete={canClerk} /> : null}
      {canReview ? <Mismatches projectId={projectId} /> : null}
      <PrintForms projectId={projectId} questionnaireId={questionnaireId} />
    </div>
  );
}

function KeyForm({
  projectId,
  notice,
  questionnaireId,
}: {
  projectId: string;
  notice?: string;
  questionnaireId?: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [id, setId] = useState('');
  const [message, setMessage] = useNote(notice === 'entry_done' ? { key: 'papi.key.done' } : null);
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const qs = useQuery({
    queryKey: ['questionnaires', projectId],
    queryFn: () =>
      api<{ id: string; name: string; publishedVersions: number }[]>(
        `/projects/${projectId}/questionnaires`,
      ),
  });
  const qid = qs.data?.find(
    (q) => q.publishedVersions > 0 && (!questionnaireId || q.id === questionnaireId),
  )?.id;

  const go = async () => {
    if (!id.trim() || !qid) return;
    setBusy(true);
    setMessage(null);
    try {
      const found = await api<{ caseId: string; pass: number; resume: string | null }>(
        `/projects/${projectId}/papi/lookup?externalId=${encodeURIComponent(id.trim())}`,
      );
      const interviewId =
        found.resume ??
        (
          await startInterview(projectId, {
            caseId: found.caseId,
            questionnaireId: qid,
            mode: 'PAPI',
          })
        ).interview.id;
      await navigate({
        to: '/projects/$projectId/interviews/$interviewId',
        params: { projectId, interviewId },
      });
    } catch (e) {
      // An id that is not in the project: said with the id typed, so a misread digit shows.
      setMessage(
        e instanceof ApiError && e.code === 'NOT_FOUND'
          ? { key: 'papi.key.noCase', vars: { id: id.trim() } }
          : { error: e },
      );
      setBusy(false);
      input.current?.select();
    }
  };

  return (
    <form
      className="flex flex-col gap-2"
      aria-labelledby="papi-key"
      onSubmit={(e) => {
        e.preventDefault();
        void go();
      }}
    >
      <h2 id="papi-key" className="text-base font-semibold">
        {t('papi.key.title')}
      </h2>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t('papi.key.caseId')}</span>
          <input
            ref={input}
            className={`${controlCls} w-64 font-mono text-base`}
            value={id}
            autoFocus
            autoComplete="off"
            onChange={(e) => setId(e.target.value)}
          />
        </label>
        <Button type="submit" disabled={busy || !id.trim() || !qid}>
          {t('papi.key.start')}
        </Button>
      </div>
      <p role="status" aria-live="polite" className="empty:hidden" data-testid="key-message">
        {message}
      </p>
    </form>
  );
}

function PrintForms({
  projectId,
  questionnaireId,
}: {
  projectId: string;
  questionnaireId?: string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [filter, setFilter] = useState('');
  const [limit, setLimit] = useState(20);
  return (
    <form
      className="flex flex-col gap-2"
      aria-labelledby="papi-print"
      onSubmit={(e) => {
        e.preventDefault();
        void navigate({
          to: '/projects/$projectId/papi/print',
          params: { projectId },
          search: {
            ...(filter.trim() ? { filter: filter.trim() } : {}),
            limit,
            ...(questionnaireId ? { q: questionnaireId } : {}),
          },
        });
      }}
    >
      <h2 id="papi-print" className="text-base font-semibold">
        {t('papi.print.title')}
      </h2>
      <FoldedHelp className="max-w-prose">{t('papi.print.help')}</FoldedHelp>
      <div className="flex flex-wrap items-end gap-3">
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t('papi.print.filter')}</span>
          <input
            className={`${controlCls} w-72 font-mono`}
            value={filter}
            placeholder="case.region == 1"
            onChange={(e) => setFilter(e.target.value)}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t('papi.print.limit')}</span>
          <input
            type="number"
            min={1}
            max={200}
            className={`${controlCls} w-24`}
            value={limit}
            onChange={(e) => setLimit(Math.max(1, Math.min(200, Number(e.target.value) || 1)))}
          />
        </label>
        <Button type="submit">{t('papi.print.open')}</Button>
        <a
          className={`${smallBtn} inline-flex h-9 items-center`}
          href={`/api/v1/projects/${projectId}/papi/scan-forms.pdf?${new URLSearchParams({
            ...(filter.trim() ? { filter: filter.trim() } : {}),
            limit: String(limit),
            ...(questionnaireId ? { questionnaireId } : {}),
          }).toString()}`}
          download
          data-testid="scan-forms-pdf"
        >
          {t('papi.scans.download')}
        </a>
      </div>
      <FoldedHelp className="max-w-prose">{t('papi.scans.downloadHelp')}</FoldedHelp>
    </form>
  );
}

function Mismatches({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const list = useQuery({
    queryKey: ['papi-mismatches', projectId],
    queryFn: () => api<Mismatch[]>(`/projects/${projectId}/papi/mismatches`),
  });
  const agreement = useQuery({
    queryKey: ['papi-agreement', projectId],
    queryFn: () => api<Agreement>(`/projects/${projectId}/papi/agreement`),
  });
  // What to say, not the text, so it follows the interface language.
  const [message, setMessage] = useState<
    { variable: string; id: string; finished: boolean } | { error: unknown } | null
  >(null);
  // The difference whose right value is being typed (both entries wrong).
  const [typing, setTyping] = useState<string | null>(null);
  const narrow = useMedia('(max-width: 1023px)');
  const resolve = useSaveMutation({
    mutationFn: (v: { m: Mismatch } & Choice) => {
      const { m, ...body } = v;
      return api<{ caseFinished: boolean }>(
        `/projects/${projectId}/papi/mismatches/${m.id}/resolve`,
        { method: 'POST', body },
      );
    },
    onSuccess: async (r, v) => {
      setMessage({ variable: v.m.variable, id: v.m.externalId, finished: r.caseFinished });
      setTyping(null);
    },
    invalidate: [
      ['papi-mismatches', projectId],
      ['papi-agreement', projectId],
    ],
    setNote: setMessage,
  });
  const a = agreement.data;
  const typingRow = list.data?.find((m) => m.id === typing);
  /** An entry's value and, under it, who keyed it. */
  const entry = (value: unknown, clerk: string | null) => (
    <>
      <span className="font-mono">{show(value)}</span>
      {clerk ? (
        <span className="block text-xs text-slate-600">
          {t('papi.mismatches.by', { name: clerk })}
        </span>
      ) : null}
    </>
  );
  const choiceLabel = {
    first: 'papi.mismatches.keepFirst',
    second: 'papi.mismatches.useSecond',
    other: 'papi.mismatches.other',
  } as const;
  const choose = (m: Mismatch, c: keyof typeof choiceLabel) => {
    if (c !== 'other') resolve.mutate({ m, choice: c });
    else {
      setMessage(null);
      setTyping(m.id);
    }
  };
  const choice = (m: Mismatch, c: keyof typeof choiceLabel) => (
    <button
      type="button"
      className={smallBtn}
      disabled={resolve.isPending}
      onClick={() => choose(m, c)}
    >
      {t(choiceLabel[c])}
      <span className="sr-only">
        {' '}
        {m.externalId} {m.variable}
      </span>
    </button>
  );
  const mismatchColumns: DataColumn<Mismatch>[] = [
    { id: 'case', header: t('papi.mismatches.case'), sticky: 'start', cell: (m) => m.externalId },
    {
      id: 'question',
      header: t('papi.mismatches.question'),
      card: 'status',
      cell: (m) => <span className="font-mono">{m.variable}</span>,
      title: (m) => m.variable,
    },
    {
      id: 'first',
      header: t('papi.mismatches.first'),
      maxWidth: '14rem',
      title: (m) =>
        [show(m.firstValue), m.firstClerk ? t('papi.mismatches.by', { name: m.firstClerk }) : '']
          .filter(Boolean)
          .join(' · '),
      cell: (m) => entry(m.firstValue, m.firstClerk),
    },
    {
      id: 'second',
      header: t('papi.mismatches.second'),
      maxWidth: '14rem',
      title: (m) =>
        [show(m.secondValue), m.secondClerk ? t('papi.mismatches.by', { name: m.secondClerk }) : '']
          .filter(Boolean)
          .join(' · '),
      cell: (m) => entry(m.secondValue, m.secondClerk),
    },
  ];
  return (
    <section aria-labelledby="papi-mismatches" className="flex flex-col gap-2">
      <h2 id="papi-mismatches" className="text-base font-semibold">
        {t('papi.mismatches.title')}
      </h2>
      {a && a.forms > 0 ? (
        <div className="flex flex-col gap-1 text-slate-700" data-testid="entry-agreement">
          <p>
            {t('papi.mismatches.agreement', {
              count: a.forms,
              differ: a.formsWithDifferences,
              agree: `${number((100 * (a.forms - a.formsWithDifferences)) / a.forms, 1)} %`,
            })}
          </p>
          {a.clerks.length ? (
            <p>
              {t('papi.mismatches.byClerk')}{' '}
              {a.clerks
                .map((c) =>
                  t('papi.mismatches.clerkErrors', {
                    name: c.name,
                    errors: c.errors,
                    count: c.forms,
                  }),
                )
                .join(' · ')}
            </p>
          ) : null}
          {a.variables.length ? (
            <p>
              {t('papi.mismatches.byVariable')}{' '}
              {a.variables.map((v) => `${v.variable} (${v.differences})`).join(' · ')}
            </p>
          ) : null}
        </div>
      ) : null}
      <p role="status" aria-live="polite" className="empty:hidden" data-testid="mismatch-message">
        {!message
          ? null
          : 'error' in message
            ? localiseError(t, message.error)
            : message.finished
              ? `${t('papi.mismatches.resolved', message)} ${t('papi.mismatches.finished', message)}`
              : t('papi.mismatches.resolved', message)}
      </p>
      {list.data?.length ? (
        <DataTable
          data-testid="mismatches"
          // Not the section's name (two landmarks with one name): with how many there are.
          label={`${t('papi.mismatches.title')} (${list.data.length})`}
          rows={list.data}
          rowKey={(m) => m.id}
          rowLabel={(m) => `${m.externalId} · ${m.variable}`}
          rowProps={(m) => ({ 'data-mismatch': `${m.externalId}:${m.variable}` })}
          columns={mismatchColumns}
          // From 1024 px the three choices side by side; narrower (a tablet's fixed actions
          // column, a phone's card) only the first in view and the other two in the row's «⋯»,
          // so the actions do not cover the second value, the one to compare (R2).
          primaryAction={(m) =>
            narrow ? (
              choice(m, 'first')
            ) : (
              <div className="flex flex-nowrap gap-2">
                {choice(m, 'first')}
                {choice(m, 'second')}
                {choice(m, 'other')}
              </div>
            )
          }
          moreActions={(m): MenuEntry[] =>
            narrow
              ? (['second', 'other'] as const).map((c) => ({
                  type: 'item',
                  id: c,
                  label: t(choiceLabel[c]),
                  disabled: resolve.isPending,
                  onSelect: () => choose(m, c),
                }))
              : []
          }
        />
      ) : (
        <p className="text-slate-600">{t('papi.mismatches.none')}</p>
      )}
      {/* The third value is typed in a dialog of the screen's, not in the row (R5). */}
      {typingRow ? (
        <OtherValue
          m={typingRow}
          error={message && 'error' in message ? localiseError(t, message.error) : ''}
          busy={resolve.isPending}
          onCancel={() => setTyping(null)}
          onSave={(value, note) =>
            resolve.mutate({ m: typingRow, choice: 'other', value, ...(note ? { note } : {}) })
          }
        />
      ) : null}
    </section>
  );
}

/** Both entries wrong: the value read on the paper form, and why, kept in the audit log. */
function OtherValue({
  m,
  busy,
  onSave,
  onCancel,
  error,
}: {
  m: Mismatch;
  busy: boolean;
  onSave(value: unknown, note: string): void;
  onCancel(): void;
  /** Why saving failed: said in the dialog, as the page behind it is inert. */
  error: string;
}) {
  const { t } = useTranslation();
  const formId = useId();
  const [value, setValue] = useState('');
  const [note, setNote] = useState('');
  const parsed = typedValue(value, m);
  // Shown once something is typed that the question cannot hold.
  const wrong = !!value.trim() && parsed === undefined;
  const title = t('papi.mismatches.otherTitle', { variable: m.variable, id: m.externalId });
  return (
    <Dialog
      title={title}
      onClose={onCancel}
      footer={
        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="secondary" onClick={onCancel}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" form={formId} disabled={busy || parsed === undefined}>
            {t('common.save')}
          </Button>
        </div>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3 text-sm"
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          if (parsed !== undefined) onSave(parsed, note.trim());
        }}
      >
        <p className="text-slate-700">
          {t('papi.mismatches.first')}: <span className="font-mono">{show(m.firstValue)}</span> ·{' '}
          {t('papi.mismatches.second')}: <span className="font-mono">{show(m.secondValue)}</span>
        </p>
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t('papi.mismatches.otherValue')}</span>
          <input
            className={`${controlCls} w-40 max-w-full font-mono`}
            value={value}
            autoFocus
            aria-invalid={wrong ? true : undefined}
            aria-describedby={wrong ? `other-${m.id}-error` : undefined}
            onChange={(e) => setValue(e.target.value)}
          />
          {wrong ? (
            <span id={`other-${m.id}-error`} className="text-xs text-red-ink-800">
              {t('papi.mismatches.notNumber')}
            </span>
          ) : null}
        </label>
        <label className="flex flex-col gap-1">
          <span className="font-medium">{t('papi.mismatches.note')}</span>
          <input
            className={`${controlCls} w-full`}
            value={note}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
          />
        </label>
        <p role="status" aria-live="polite" className="text-red-ink-800 empty:hidden">
          {error}
        </p>
      </form>
    </Dialog>
  );
}
