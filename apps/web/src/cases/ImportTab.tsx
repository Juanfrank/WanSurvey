import './sampling-i18n.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useQuestionnaireScope, useScoped } from './scope.js';
import { api, upload } from '../api.js';
import { useNote } from '../i18n-messages.js';
import { controlCls, FoldedHelp, smallBtn } from '../ui/fields.js';
import { Button, Card, ErrorText, FileInput } from '../routes/ui.js';
import { dateTime } from '../format.js';
import { headerLooksPersonal } from '@wansurvey/schema/sampling';
import { must } from '@wansurvey/schema';
import { useSaveMutation } from '../queries.js';

type FieldType = 'text' | 'number' | 'date' | 'code';
type Column =
  | { kind: 'ignore' }
  | { kind: 'externalId' }
  | { kind: 'sample'; field: string; type: FieldType; pii: boolean }
  | { kind: 'contact'; type: 'phone' | 'email' | 'address'; label?: string }
  | { kind: 'priority' }
  | { kind: 'modePreference' };

interface Mapping {
  columns: Column[];
  existing: 'skip' | 'update';
  skipInvalid: boolean;
  defaultCountryCode?: string;
}

interface Uploaded {
  id: string;
  fileName: string;
  headers: string[];
  rows: number;
  preview: string[][];
  suggested: Mapping;
  duplicateOf: string | null;
}

interface Report {
  total: number;
  valid: number;
  invalid: number;
  empty: number;
  existing: number;
  toCreate: number;
  toUpdate: number;
  elsewhere?: { projectId: string; name: string; rows: number }[];
  cleaning?: {
    rules: { id: string; name: string; count: number }[];
    duplicates: { count: number; excluded: number; action: 'warn' | 'exclude' };
  };
  issues: {
    code: string;
    count: number;
    blocking: boolean;
    examples: { row: number; column: string; value: string }[];
  }[];
}

type Target =
  | 'ignore'
  | 'externalId'
  | 'sample'
  | 'phone'
  | 'email'
  | 'address'
  | 'priority'
  | 'modePreference';

const targetOf = (c: Column): Target => (c.kind === 'contact' ? c.type : c.kind);

const trimUnderscores = (s: string) => {
  let start = 0;
  let end = s.length;
  while (start < end && s[start] === '_') start++;
  while (end > start && s[end - 1] === '_') end--;
  return s.slice(start, end);
};

const fieldName = (h: string) => {
  const n = trimUnderscores(
    h
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_'),
  );
  return (/^[a-z]/.test(n) ? n : `f_${n}`).slice(0, 64);
};

/** Upload → map columns → validation report → commit. */
export function ImportTab({
  projectId,
  onDone,
  target = 'cases',
  sourceLabel,
  inPanel = false,
  onBusy,
  footer,
}: {
  projectId: string;
  onDone(): void;
  /** frame: the rows become units of the sampling frame (S1), not cases. */
  target?: 'cases' | 'frame';
  sourceLabel?: string;
  /** In a side panel (Drawer) that is titled already: steps as plain sections, not cards. */
  inPanel?: boolean;
  /** Told whether a file is uploaded and not loaded yet (closing would lose the mapping). */
  onBusy?(busy: boolean): void;
  /**
   * The panel's footer: the step's buttons (upload, test the import, load, done) go there,
   * in view however long the step is, instead of at the end of the step.
   */
  footer?: HTMLElement | null;
}) {
  const formId = useId();
  /** A step's buttons: in the panel's footer when there is one, else where they are. */
  const actions = (node: ReactNode) => (footer ? createPortal(node, footer) : node);
  const { t } = useTranslation();
  const qc = useQueryClient();
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploaded, setUploaded] = useState<Uploaded | null>(null);
  const [mapping, setMapping] = useState<Mapping | null>(null);
  const [report, setReport] = useState<Report | null>(null);
  const [summary, setSummary] = useState<Record<string, number> | null>(null);
  const [error, setError] = useNote();
  const busy = !!uploaded && !summary;
  useEffect(() => onBusy?.(busy), [busy, onBusy]);
  const questionnaire = useQuestionnaireScope();
  const scoped = useScoped();
  const history = useQuery({
    queryKey: ['imports', projectId, questionnaire],
    queryFn: () =>
      api<{ id: string; fileName: string; rows: number; status: string; createdAt: string }[]>(
        scoped(`/projects/${projectId}/imports`),
      ),
  });

  const send = useSaveMutation({
    mutationFn: (file: File) => {
      const form = new FormData();
      form.append('file', file);
      if (questionnaire) form.append('questionnaireId', questionnaire);
      if (target === 'frame') {
        form.append('target', 'frame');
        if (sourceLabel?.trim()) form.append('sourceLabel', sourceLabel.trim());
      }
      return upload<Uploaded>(`/projects/${projectId}/imports`, form);
    },
    onSuccess: (u) => {
      void qc.invalidateQueries({ queryKey: ['imports', projectId] });
      setUploaded(u);
      setMapping(u.suggested);
      setReport(null);
      setSummary(null);
      setError(null);
    },
    setNote: setError,
  });
  const validate = useSaveMutation({
    mutationFn: (m: Mapping) =>
      api<Report>(
        `/projects/${projectId}/imports/${must(uploaded, 'an uploaded file').id}/mapping`,
        {
          method: 'PUT',
          body: m,
        },
      ),
    onSuccess: (r) => {
      setReport(r);
      setError(null);
    },
    setNote: setError,
  });
  const commit = useSaveMutation({
    mutationFn: async () => {
      const { id } = must(uploaded, 'an uploaded file');
      // The skip-invalid choice is part of the stored mapping.
      await api(`/projects/${projectId}/imports/${id}/mapping`, {
        method: 'PUT',
        body: mapping,
      });
      return api<Record<string, number>>(`/projects/${projectId}/imports/${id}/commit`, {
        method: 'POST',
      });
    },
    onSuccess: async (s) => {
      setSummary(s);
      setError(null);
    },
    invalidate: [
      ['cases', projectId],
      ['imports', projectId],
      ['sample-fields', projectId],
      ['assignees', projectId],
      ['sampling', projectId],
    ],
    setNote: setError,
  });

  const setColumn = (i: number, c: Column) => {
    if (!mapping) return;
    const columns = mapping.columns.map((x, j) => {
      if (j === i) return c;
      // Only one id column.
      if (c.kind === 'externalId' && x.kind === 'externalId') return { kind: 'ignore' as const };
      return x;
    });
    setMapping({ ...mapping, columns });
    setReport(null);
  };
  const reset = () => {
    setUploaded(null);
    setMapping(null);
    setReport(null);
    setSummary(null);
    setError(null);
    if (fileRef.current) fileRef.current.value = '';
  };

  const Box = inPanel ? PanelBox : Card;
  return (
    <div className={`flex flex-col ${inPanel ? 'gap-4' : 'gap-6'}`}>
      <Box className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">
          {inPanel ? t('cases.import.stepUpload') : t('cases.import.title')}
        </h2>
        {/* What loading does: into the frame, the units are not cases yet. */}
        <p className="text-sm text-slate-700">
          {target === 'frame' ? t('cases.import.introFrame') : t('cases.import.intro')}
        </p>
        {!uploaded ? (
          <form
            id={formId}
            className="flex flex-wrap items-end gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              const f = fileRef.current?.files?.[0];
              if (f) send.mutate(f);
            }}
          >
            <FileInput
              label={t('cases.import.file')}
              accept=".csv,.xlsx,.txt,.tsv"
              inputRef={fileRef}
            />
            {actions(
              <Button type="submit" form={formId} disabled={send.isPending}>
                {send.isPending ? t('cases.import.reading') : t('cases.import.upload')}
              </Button>,
            )}
          </form>
        ) : (
          <p className="text-sm">
            {t('cases.import.rowsRead', { count: uploaded.rows, file: uploaded.fileName })}{' '}
            <button type="button" className={smallBtn} onClick={reset}>
              {t('cases.import.another')}
            </button>
          </p>
        )}
        {uploaded?.duplicateOf ? (
          <p className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-ink-900">
            {t('cases.import.duplicate')}
          </p>
        ) : null}
        <ErrorText>{error}</ErrorText>
      </Box>

      {uploaded && mapping && !summary ? (
        <Box className="flex flex-col gap-4">
          <h2 className="text-lg font-semibold">{t('cases.import.stepMap')}</h2>
          <div data-testid="pii-help">
            <FoldedHelp className="text-sm">{t('cases.import.piiHelp')}</FoldedHelp>
          </div>
          {/* A table on a wide panel; below 640 px one card per column of the file (R6): its
              name and "Personal", the examples, then what it becomes at the full width. */}
          <div className="overflow-x-auto max-sm:overflow-visible">
            <table
              className="w-full text-sm max-sm:block sm:min-w-[36rem]"
              data-testid="mapping-table"
            >
              <thead className="text-left text-xs text-slate-600 max-sm:sr-only">
                <tr>
                  <th scope="col" className="py-1 pr-2">
                    {t('cases.import.column')}
                  </th>
                  <th scope="col" className="pr-2">
                    {t('cases.import.examples')}
                  </th>
                  <th scope="col" className="pr-2">
                    {t('cases.import.target')}
                  </th>
                  {/* The type sits under the field's name, so the table fits the side panel. */}
                  <th scope="col" className="pr-2">
                    {t('cases.import.field')} · {t('cases.import.type')}
                  </th>
                  <th scope="col">{t('cases.import.pii')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 max-sm:flex max-sm:flex-col max-sm:gap-2 max-sm:divide-y-0">
                {uploaded.headers.map((h, i) => {
                  const c = must(mapping.columns[i], `the mapping of column ${i}`);
                  const target = targetOf(c);
                  return (
                    <tr
                      key={i}
                      data-column={h}
                      className="max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:items-center max-sm:gap-x-3 max-sm:gap-y-1.5 max-sm:rounded-lg max-sm:border max-sm:border-slate-200 max-sm:p-3"
                    >
                      <th
                        scope="row"
                        className="py-1.5 pr-2 text-left font-medium max-sm:p-0 max-sm:[overflow-wrap:anywhere]"
                      >
                        {h}
                      </th>
                      <td className="max-w-[10rem] truncate pr-2 text-slate-600 max-sm:order-3 max-sm:col-span-2 max-sm:max-w-none max-sm:p-0 max-sm:empty:hidden">
                        {uploaded.preview
                          .slice(0, 3)
                          .map((r) => r[i])
                          .filter(Boolean)
                          .join(' · ')}
                      </td>
                      <td className="pr-2 max-sm:order-4 max-sm:col-span-2 max-sm:p-0">
                        <select
                          className={`${controlCls} w-auto max-w-full max-sm:w-full`}
                          aria-label={`${t('cases.import.target')}: ${h}`}
                          value={target}
                          onChange={(e) => {
                            const v = e.target.value as Target;
                            setColumn(
                              i,
                              v === 'sample'
                                ? {
                                    kind: 'sample',
                                    field: fieldName(h),
                                    type: 'text',
                                    // Ticked beforehand when the header looks like a name, a
                                    // number or an address; the box below unticks it.
                                    pii: headerLooksPersonal(h),
                                  }
                                : v === 'phone' || v === 'email' || v === 'address'
                                  ? { kind: 'contact', type: v, label: h }
                                  : { kind: v },
                            );
                          }}
                        >
                          {(
                            [
                              'ignore',
                              'externalId',
                              'sample',
                              'phone',
                              'email',
                              'address',
                              'priority',
                              'modePreference',
                            ] as const
                          ).map((x) => (
                            <option key={x} value={x}>
                              {t(`cases.import.targets.${x}`)}
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-1 pr-2 max-sm:order-5 max-sm:col-span-2 max-sm:p-0 max-sm:empty:hidden">
                        {c.kind === 'sample' ? (
                          <div className="flex w-36 flex-col gap-1 max-sm:w-full max-sm:flex-row">
                            <input
                              type="text"
                              className={`${controlCls} font-mono max-sm:flex-1`}
                              aria-label={`${t('cases.import.field')}: ${h}`}
                              value={c.field}
                              onChange={(e) => setColumn(i, { ...c, field: e.target.value })}
                            />
                            <select
                              className={controlCls}
                              aria-label={`${t('cases.import.type')}: ${h}`}
                              value={c.type}
                              onChange={(e) =>
                                setColumn(i, { ...c, type: e.target.value as FieldType })
                              }
                            >
                              {(['text', 'number', 'date', 'code'] as const).map((x) => (
                                <option key={x} value={x}>
                                  {t(`cases.import.types.${x}`)}
                                </option>
                              ))}
                            </select>
                          </div>
                        ) : null}
                      </td>
                      <td className="max-sm:order-2 max-sm:empty:hidden">
                        {c.kind === 'sample' ? (
                          <label className="inline-flex items-center gap-1.5">
                            <input
                              type="checkbox"
                              aria-label={`${t('cases.import.pii')}: ${h}`}
                              checked={c.pii}
                              onChange={(e) => setColumn(i, { ...c, pii: e.target.checked })}
                            />
                            {/* The column's heading is hidden on a phone: its word goes here. */}
                            <span aria-hidden className="text-xs text-slate-600 sm:hidden">
                              {t('cases.import.pii')}
                            </span>
                          </label>
                        ) : null}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap gap-6">
            <fieldset className="flex min-w-0 flex-col gap-1 text-sm">
              <legend className="mb-1 font-medium">{t('cases.import.existing')}</legend>
              {(['skip', 'update'] as const).map((x) => (
                <label key={x} className="flex items-center gap-1.5">
                  <input
                    type="radio"
                    name="existing"
                    checked={mapping.existing === x}
                    onChange={() => {
                      setMapping({ ...mapping, existing: x });
                      setReport(null);
                    }}
                  />
                  {t(x === 'skip' ? 'cases.import.existingSkip' : 'cases.import.existingUpdate')}
                </label>
              ))}
            </fieldset>
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">{t('cases.import.country')}</span>
              <input
                type="text"
                inputMode="numeric"
                className={`${controlCls} w-20`}
                aria-describedby="cc-help"
                value={mapping.defaultCountryCode ?? ''}
                onChange={(e) => {
                  const v = e.target.value.replace(/\D/g, '').slice(0, 4);
                  setMapping({ ...mapping, defaultCountryCode: v || undefined });
                  setReport(null);
                }}
              />
              <span id="cc-help" className="text-xs text-slate-600">
                {t('cases.import.countryHelp')}
              </span>
            </label>
          </div>
          {/* In the footer only while it is the step's next thing to do (no report yet). */}
          {!footer || !report
            ? actions(
                <div>
                  <Button
                    type="button"
                    disabled={validate.isPending}
                    onClick={() => validate.mutate(mapping)}
                  >
                    {t('cases.import.validate')}
                  </Button>
                </div>,
              )
            : null}
        </Box>
      ) : null}

      {report && mapping && uploaded && !summary ? (
        <Box className="flex flex-col gap-4">
          <h2 className="text-lg font-semibold">{t('cases.import.report.title')}</h2>
          <dl className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4" data-testid="import-report">
            {(
              [
                ['valid', report.valid],
                ['invalid', report.invalid],
                ['create', report.toCreate],
                ['update', report.toUpdate],
              ] as const
            ).map(([k, n]) => (
              <div key={k} className="rounded-md border border-slate-200 p-2" data-stat={k}>
                <dt className="text-xs text-slate-600">
                  {t(
                    target === 'frame' && (k === 'create' || k === 'update')
                      ? `cases.import.report.${k}Frame`
                      : `cases.import.report.${k}`,
                  )}
                </dt>
                <dd
                  className={`text-xl font-semibold ${k === 'invalid' && n ? 'text-red-ink-800' : ''}`}
                >
                  {n}
                </dd>
              </div>
            ))}
          </dl>
          {report.issues.length ? (
            <div className="overflow-x-auto">
              <table className="w-full text-sm" data-testid="import-issues">
                <thead className="text-left text-xs text-slate-600">
                  <tr>
                    <th scope="col" className="py-1 pr-3">
                      {t('cases.import.report.issue')}
                    </th>
                    <th scope="col" className="pr-3">
                      {t('cases.import.report.count')}
                    </th>
                    <th scope="col">{t('cases.import.report.example')}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {report.issues.map((i) => (
                    <tr key={i.code} data-issue={i.code}>
                      <td className={`py-1.5 pr-3 ${i.blocking ? 'text-red-ink-800' : ''}`}>
                        {t(`cases.import.issue.${i.code}`)}
                      </td>
                      <td className="pr-3 tabular-nums">{i.count}</td>
                      <td className="text-slate-600 [overflow-wrap:anywhere]">
                        {i.code === 'duplicate_elsewhere_hidden'
                          ? i.examples.map((e) => e.row).join(' · ')
                          : i.code === 'duplicate_elsewhere'
                            ? i.examples.map((e) => `${e.row}: ${e.column}`).join(' · ')
                            : i.examples.map((e) => `${e.row}: ${e.value || '∅'}`).join(' · ')}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="text-sm">{t('cases.import.report.noIssues')}</p>
          )}
          {report.cleaning ? (
            <div className="text-sm text-slate-700" data-testid="import-cleaning">
              <p className="font-medium">{t('cases.import.cleaning.title')}</p>
              <ul className="list-disc pl-5">
                {report.cleaning.rules.map((r) => (
                  <li key={r.id}>
                    {t('cases.import.cleaning.rule', { name: r.name, count: r.count })}
                  </li>
                ))}
                {report.cleaning.duplicates.count ? (
                  <li>
                    {t(`cases.import.cleaning.duplicates_${report.cleaning.duplicates.action}`, {
                      count: report.cleaning.duplicates.count,
                    })}
                  </li>
                ) : null}
              </ul>
            </div>
          ) : null}
          {report.elsewhere?.length ? (
            <p className="text-sm text-slate-700" data-testid="import-elsewhere">
              {t('cases.import.elsewhere', {
                list: report.elsewhere
                  .map((p) => t('cases.import.elsewhereRows', { name: p.name, count: p.rows }))
                  .join(', '),
              })}
            </p>
          ) : null}
          {report.invalid ? (
            <a
              className="touch-link text-sm text-indigo-ink-700 underline"
              href={`/api/v1/projects/${projectId}/imports/${uploaded.id}/report.csv`}
            >
              {t('cases.import.report.download')}
            </a>
          ) : null}
          {report.invalid ? (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={mapping.skipInvalid}
                onChange={(e) => setMapping({ ...mapping, skipInvalid: e.target.checked })}
              />
              {t('cases.import.skipInvalid', { count: report.invalid })}
            </label>
          ) : null}
          {report.invalid && !mapping.skipInvalid ? (
            <p className="text-sm text-slate-700">{t('cases.import.mustFix')}</p>
          ) : null}
          {target === 'frame' ? (
            <p className="text-sm text-slate-700" data-testid="load-frame-help">
              {t('cases.sampling.loadFrameHelp')}
            </p>
          ) : null}
          {actions(
            <div>
              <Button
                type="button"
                disabled={
                  commit.isPending ||
                  (report.invalid > 0 && !mapping.skipInvalid) ||
                  report.toCreate + report.toUpdate === 0
                }
                onClick={() => commit.mutate()}
              >
                {target === 'frame'
                  ? t('cases.sampling.loadFrame', { count: report.toCreate + report.toUpdate })
                  : report.toUpdate
                    ? t('cases.import.commitUpdate', {
                        create: report.toCreate,
                        update: report.toUpdate,
                      })
                    : t('cases.import.commit', { count: report.toCreate })}
              </Button>
            </div>,
          )}
        </Box>
      ) : null}

      {summary ? (
        <Box className="flex flex-col gap-3">
          <h2 className="text-lg font-semibold">{t('cases.import.stepDone')}</h2>
          <p role="status" className="text-sm" data-testid="import-done">
            {target === 'frame'
              ? t('cases.sampling.frameLoaded', summary) +
                (summary.added !== undefined
                  ? ` ${t('cases.sampling.addedCases', { count: summary.added })}`
                  : '')
              : t('cases.import.done', summary) +
                (summary.crossChecked
                  ? ` ${t('cases.import.crossChecked', { count: summary.crossChecked })}`
                  : '')}
          </p>
          {/* Loaded into the frame only: the step that makes the cases comes next. */}
          {target === 'frame' && summary.added === undefined ? (
            <p className="text-sm text-slate-700" data-testid="import-next">
              {t('cases.sampling.frameNext')}
            </p>
          ) : null}
          {actions(
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" onClick={reset}>
                {t('cases.import.another')}
              </Button>
              <Button type="button" onClick={onDone}>
                {target === 'frame' ? t('cases.sampling.toDesign') : t('cases.import.viewCases')}
              </Button>
            </div>,
          )}
        </Box>
      ) : null}

      <Box>
        <h2 className="mb-2 font-semibold">{t('cases.import.history')}</h2>
        {history.data?.length ? (
          <ul className="divide-y divide-slate-100 text-sm">
            {history.data.map((h) => (
              <li key={h.id} className="flex flex-wrap gap-x-3 py-1.5">
                <span className="font-medium">{h.fileName}</span>
                <span>{h.rows}</span>
                <span>{t(`cases.import.statusLabel.${h.status}`, { defaultValue: h.status })}</span>
                <time className="text-slate-600">{dateTime(h.createdAt)}</time>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-slate-600">{t('cases.import.noHistory')}</p>
        )}
      </Box>
    </div>
  );
}

/** A step of the import inside a side panel: separated by a rule instead of a card. */
function PanelBox({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <section className={`border-t border-slate-200 pt-4 first:border-t-0 first:pt-0 ${className}`}>
      {children}
    </section>
  );
}
