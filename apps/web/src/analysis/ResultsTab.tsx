import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { clipboard } from '../browser.js';
import { toCsv } from '../csv.js';
import { controlCls, smallBtn } from '../ui/fields.js';
import { useCan } from '../ui/useCan.js';
import { localiseError, useNote } from '../i18n-messages.js';
import {
  Button,
  Card,
  Drawer,
  ErrorText,
  FilterBar,
  MoreMenu,
  TableScroll,
  type ActiveFilter,
} from '../routes/ui.js';
import { fmtNum, fmtPct } from './charts.js';
import { ToplineItems, type ToplineItem } from './Topline.js';
import { calendarDay, dayPlain } from '../format.js';
import { must } from '@wansurvey/schema';
import { useModeChoices } from '../modes.js';
import { useSaveMutation } from '../queries.js';

export interface DataFilters {
  questionnaireId?: string;
  mode?: string;
  from?: string;
  to?: string;
  approvedOnly?: boolean;
  where?: string;
}

export const filterQuery = (f: DataFilters) =>
  new URLSearchParams(
    Object.entries(f)
      .filter(([, v]) => v !== undefined && v !== '' && v !== false)
      .map(([k, v]) => [k, String(v)]),
  ).toString();

interface Topline {
  questionnaire: { id: string; name: string };
  n: number;
  /** Of those, approved in review. */
  approved: number;
  items: ToplineItem[];
  variables: { name: string; label: string }[];
}

interface Crosstab {
  row: { name: string; label: string; categories: { code: number; label: string }[] };
  col: { name: string; label: string; categories: { code: number; label: string }[] };
  counts: number[][];
  colTotals: number[];
  rowTotals: number[];
  total: number;
  colPercents: (number | null)[][];
  rowPercents: (number | null)[][];
  totalPercents: (number | null)[][];
  chi2: { statistic: number; df: number; p: number; sparse: boolean } | null;
}

/** Bases under this many interviews are flagged (the same threshold as the API's LOW_BASE). */
const LOW_BASE = 30;
const PCT_KINDS = ['col', 'row', 'total'] as const;
/** A crosstab's row labels: kept at the left edge, with a shadow once the figures scroll. */
const STICKY_LABEL =
  'sticky left-0 z-10 max-w-[40vw] break-words bg-white group-data-[left]/scroll:shadow-[6px_0_6px_-4px_rgb(15_23_42/0.18)]';
type PctKind = (typeof PCT_KINDS)[number];

/**
 * How many of the interviews counted are not approved yet: a warning while the figures include
 * them, with a button to keep approved ones only. Nothing when all are approved.
 */
export function UnreviewedNotice({
  n,
  approved,
  onApprovedOnly,
}: {
  n: number;
  approved: number;
  onApprovedOnly?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const pending = n - approved;
  if (pending <= 0) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-3 rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-amber-ink-950"
      data-testid="unreviewed"
    >
      <p>
        <strong>
          {t('analysis.results.unreviewed', {
            count: pending,
            pct: fmtPct(i18n.language, pending / n),
          })}
        </strong>{' '}
        {t('analysis.results.unreviewedHelp')}
      </p>
      {onApprovedOnly ? (
        <button type="button" className={`${smallBtn} print:hidden`} onClick={onApprovedOnly}>
          {t('analysis.results.showApproved')}
        </button>
      ) : null}
    </div>
  );
}

/** The data questionnaires (versions) a filter can choose. */
const useDataQuestionnaires = (projectId: string) =>
  useQuery({
    queryKey: ['data-questionnaires', projectId],
    queryFn: () =>
      api<{ id: string; name: string; version: number }[]>(
        `/projects/${projectId}/data/questionnaires`,
      ),
  });

/**
 * The data filters that are on, as chips of a `FilterBar`. `patch` changes some of them from the
 * latest filters (a state updater), so "Clear filters", which removes every chip at once, keeps
 * every change.
 */
export function useDataFilterChips(
  projectId: string,
  value: DataFilters,
  patch: (p: DataFilters) => void,
): ActiveFilter[] {
  const { t } = useTranslation();
  const qs = useDataQuestionnaires(projectId);
  const day = calendarDay;
  const q = qs.data?.find((x) => x.id === value.questionnaireId);
  // The first questionnaire is the one shown when none is chosen: choosing it narrows nothing.
  const narrowed = !!value.questionnaireId && value.questionnaireId !== qs.data?.[0]?.id;
  const [whereVar, whereCodes] = (value.where ?? ':').split(':');
  const chip = (id: string, label: string, shown: string, off: DataFilters): ActiveFilter => ({
    id,
    label,
    value: shown,
    onRemove: () => patch(off),
  });
  return [
    ...(narrowed
      ? [
          chip(
            'questionnaire',
            t('analysis.results.questionnaire'),
            q ? `${q.name} (v${q.version})` : '…',
            {
              questionnaireId: undefined,
              where: '',
            },
          ),
        ]
      : []),
    ...(value.mode
      ? [
          chip(
            'mode',
            t('analysis.metrics.mode'),
            t(`analysis.modes.${value.mode}`, { defaultValue: value.mode }),
            { mode: '' },
          ),
        ]
      : []),
    ...(value.from
      ? [chip('from', t('analysis.metrics.from'), day(value.from), { from: '' })]
      : []),
    ...(value.to ? [chip('to', t('analysis.metrics.to'), day(value.to), { to: '' })] : []),
    ...(whereVar && whereCodes
      ? [chip('where', t('analysis.results.where'), `${whereVar} = ${whereCodes}`, { where: '' })]
      : []),
    ...(value.approvedOnly
      ? [
          chip('approved', t('analysis.results.review'), t('analysis.results.onlyApproved'), {
            approvedOnly: false,
          }),
        ]
      : []),
  ];
}

/**
 * The data filters shared by the results, the summary and exports: in the results they sit in
 * a `FilterBar`'s panel, in the export form as they are.
 */
export function DataFilterFields({
  projectId,
  value,
  onChange,
  variables,
}: {
  projectId: string;
  value: DataFilters;
  onChange: (f: DataFilters) => void;
  variables?: { name: string; label: string }[];
}) {
  const { t } = useTranslation();
  const qs = useDataQuestionnaires(projectId);
  const modeChoices = useModeChoices(projectId, value.mode);
  const [whereVar, whereCodes] = (value.where ?? ':').split(':');
  const questionnaires = qs.data ?? [];
  const firstQuestionnaire = questionnaires[0];
  return (
    // Under 600 px one field per line, each the whole width (R6): the filters' sheet and the
    // export drawer of a phone.
    <fieldset className="flex flex-wrap items-end gap-3 max-[599px]:flex-col max-[599px]:items-stretch max-[599px]:[&_select]:w-full max-[599px]:[&_input[type=date]]:w-full">
      <legend className="sr-only">{t('analysis.results.filters')}</legend>
      {firstQuestionnaire && questionnaires.length > 1 ? (
        <label className="flex flex-col gap-1">
          {t('analysis.results.questionnaire')}
          <select
            className={controlCls}
            value={value.questionnaireId ?? firstQuestionnaire.id}
            onChange={(e) => onChange({ ...value, questionnaireId: e.target.value, where: '' })}
          >
            {questionnaires.map((q) => (
              <option key={q.id} value={q.id}>
                {q.name} (v{q.version})
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label className="flex flex-col gap-1">
        {t('analysis.metrics.mode')}
        <select
          className={controlCls}
          value={value.mode ?? ''}
          onChange={(e) => onChange({ ...value, mode: e.target.value })}
        >
          <option value="">{t('analysis.metrics.anyMode')}</option>
          {modeChoices.map((m) => (
            <option key={m} value={m}>
              {t(`analysis.modes.${m}`)}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1">
        {t('analysis.metrics.from')}
        <input
          type="date"
          className={controlCls}
          value={value.from ?? ''}
          onChange={(e) => onChange({ ...value, from: e.target.value })}
        />
      </label>
      <label className="flex flex-col gap-1">
        {t('analysis.metrics.to')}
        <input
          type="date"
          className={controlCls}
          value={value.to ?? ''}
          onChange={(e) => onChange({ ...value, to: e.target.value })}
        />
      </label>
      {variables?.length ? (
        <div className="flex items-end gap-1">
          <label className="flex min-w-0 flex-col gap-1 max-[599px]:flex-1">
            {t('analysis.results.where')}
            <select
              className={controlCls}
              value={whereVar}
              onChange={(e) =>
                onChange({ ...value, where: e.target.value ? `${e.target.value}:` : '' })
              }
            >
              <option value="">{t('analysis.results.whereAny')}</option>
              {variables.map((v) => (
                <option key={v.name} value={v.name}>
                  {v.name}
                </option>
              ))}
            </select>
          </label>
          {whereVar ? (
            <input
              aria-label={`${whereVar} =`}
              placeholder="1,2"
              className={`${controlCls} w-20`}
              value={whereCodes}
              onChange={(e) => onChange({ ...value, where: `${whereVar}:${e.target.value}` })}
            />
          ) : null}
        </div>
      ) : null}
      <label className="flex items-center gap-2 pb-2">
        <input
          type="checkbox"
          checked={!!value.approvedOnly}
          onChange={(e) => onChange({ ...value, approvedOnly: e.target.checked })}
        />
        {t('analysis.results.approvedOnly')}
      </label>
    </fieldset>
  );
}

/** Topline and crosstabs with filters (S1, S2), the summary and links for clients. */
export function ResultsTab({ projectId }: { projectId: string }) {
  const { t, i18n } = useTranslation();
  const canShare = useCan('projects.update', projectId);
  const [filters, setFilters] = useState<DataFilters>({});
  // The "only where" filter applies once it has codes.
  const applied = { ...filters, where: /:.+/.test(filters.where ?? '') ? filters.where : '' };
  const qs = filterQuery(applied);
  const top = useQuery({
    queryKey: ['topline', projectId, qs],
    queryFn: () => api<Topline>(`/projects/${projectId}/topline?${qs}`),
  });
  const [row, setRow] = useState('');
  const [col, setCol] = useState('');
  const xt = useQuery({
    queryKey: ['crosstab', projectId, qs, row, col],
    queryFn: () =>
      api<Crosstab>(`/projects/${projectId}/crosstab?${qs}${qs ? '&' : ''}row=${row}&col=${col}`),
    enabled: !!row && !!col && row !== col,
  });
  const vars = top.data?.variables ?? [];
  const chips = useDataFilterChips(projectId, filters, (p) => setFilters((f) => ({ ...f, ...p })));
  // With several questionnaires, the count says whose it is: the one shown when none is chosen
  // (the one with the latest interview) is not always the one people expect.
  const questionnaires = useDataQuestionnaires(projectId).data ?? [];
  const shownQ =
    questionnaires.length > 1
      ? (questionnaires.find((q) => q.id === filters.questionnaireId) ?? questionnaires[0])
      : undefined;
  // The links for clients open in a side panel.
  const [sharing, setSharing] = useState(false);

  return (
    <div className="flex flex-col gap-4 text-sm" data-testid="results">
      {/* Under 1024 px the title on top and the bar under it, at full width; side by side
          beyond. */}
      <div className="flex flex-col items-start gap-2 lg:flex-row lg:flex-wrap lg:items-center lg:gap-x-4">
        <h2 className="text-lg font-semibold">{t('analysis.results.title')}</h2>
        <FilterBar
          className="w-full min-w-0 lg:w-auto lg:flex-1"
          active={chips}
          count={
            top.data ? (
              <span className="min-w-0 max-w-full font-medium break-words" data-testid="n">
                {t('analysis.results.n', { count: top.data.n })}
                {shownQ ? (
                  <span data-testid="n-questionnaire">
                    {' '}
                    {t('analysis.results.ofQuestionnaire', {
                      name: shownQ.name,
                      version: shownQ.version,
                    })}
                  </span>
                ) : null}
                {filters.approvedOnly ? ` · ${t('analysis.results.onlyApproved')}` : ''}
              </span>
            ) : undefined
          }
          actions={
            <>
              <Link
                to="/projects/$projectId/summary"
                params={{ projectId }}
                search={Object.fromEntries(new URLSearchParams(qs))}
                className="rounded-md border border-slate-300 bg-white px-3 py-1.5 font-medium hover:bg-slate-50"
              >
                {t('analysis.results.openSummary')}
              </Link>
              {canShare ? (
                <MoreMenu
                  label={t('analysis.results.moreTools')}
                  className="py-1.5"
                  entries={[
                    {
                      type: 'item',
                      id: 'share',
                      label: t('analysis.results.share.title'),
                      onSelect: () => setSharing(true),
                    },
                  ]}
                >
                  <span aria-hidden="true">⋯</span> {t('ui.more')}
                </MoreMenu>
              ) : null}
            </>
          }
        >
          <DataFilterFields
            projectId={projectId}
            value={filters}
            onChange={setFilters}
            variables={vars}
          />
        </FilterBar>
      </div>
      <ErrorText>{top.error ? localiseError(t, top.error) : null}</ErrorText>
      {top.data ? (
        <>
          {!filters.approvedOnly ? (
            <UnreviewedNotice
              n={top.data.n}
              approved={top.data.approved}
              onApprovedOnly={() => setFilters({ ...filters, approvedOnly: true })}
            />
          ) : null}
          {top.data.n ? (
            // On a wide screen the crosstab is a column beside the questions; narrower (a
            // 1280 px laptop) it takes the full width above them, so its cells keep one line.
            <div className="grid gap-6 2xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
              <Card className="flex min-w-0 flex-col gap-3 self-start 2xl:sticky 2xl:top-4 2xl:order-2">
                <h3 className="font-medium">{t('analysis.results.crosstab')}</h3>
                <div className="grid gap-3 sm:grid-cols-2 2xl:grid-cols-1">
                  {(
                    [
                      ['rows', row, setRow],
                      ['cols', col, setCol],
                    ] as const
                  ).map(([k, v, set]) => (
                    <label key={k} className="flex min-w-0 flex-col gap-1">
                      {t(`analysis.results.${k}`)}
                      <select
                        className={`${controlCls} w-full max-w-full min-w-0`}
                        value={v}
                        onChange={(e) => set(e.target.value)}
                      >
                        <option value="">{t('analysis.results.pick')}</option>
                        {vars.map((x) => (
                          <option key={x.name} value={x.name}>
                            {x.name} · {x.label.slice(0, 50)}
                          </option>
                        ))}
                      </select>
                    </label>
                  ))}
                </div>
                {xt.data ? <CrosstabTable x={xt.data} lang={i18n.language} /> : null}
              </Card>
              <Card className="min-w-0">
                <ToplineItems items={top.data.items} />
              </Card>
            </div>
          ) : (
            <p className="text-slate-600">{t('analysis.results.noData')}</p>
          )}
        </>
      ) : null}
      {sharing ? (
        <Drawer title={t('analysis.results.share.title')} onClose={() => setSharing(false)}>
          <ShareLinks projectId={projectId} />
        </Drawer>
      ) : null}
    </div>
  );
}

/** A crosstab with the percentages chosen, its bases, small bases flagged and a chi-square test. */
export function CrosstabTable({ x, lang }: { x: Crosstab; lang: string }) {
  const { t } = useTranslation();
  const [kind, setKind] = useState<PctKind>('col');
  const group = useId();
  const pcts = kind === 'col' ? x.colPercents : kind === 'row' ? x.rowPercents : x.totalPercents;
  const low = (n: number) => n > 0 && n < LOW_BASE;
  const rowTotal = (i: number) => must(x.rowTotals[i], `the total of crosstab row ${i}`);
  const rowCounts = (i: number) => must(x.counts[i], `the counts of crosstab row ${i}`);
  const rowPcts = (i: number) => must(pcts[i], `the percentages of crosstab row ${i}`);
  const baseOf = (i: number, j: number) =>
    kind === 'col'
      ? must(x.colTotals[j], `the base of crosstab column ${j}`)
      : kind === 'row'
        ? rowTotal(i)
        : x.total;
  const anyLow = (kind === 'col' ? x.colTotals : kind === 'row' ? x.rowTotals : [x.total]).some(
    low,
  );
  const star = (n: number) => (low(n) ? <span aria-hidden="true">*</span> : null);
  /**
   * The table as rows: the counts with their totals and bases, then the percentages chosen
   * (with one decimal: text for the CSV, numbers for Excel).
   */
  const sheet = (pct: (v: number) => string | number): (string | number | null)[][] => {
    const cols = x.col.categories.map((c) => c.label);
    return [
      [`${x.row.name} / ${x.col.name}`, ...cols, t('analysis.results.total')],
      ...x.row.categories.map((r, i) => [r.label, ...rowCounts(i), rowTotal(i)]),
      [t('analysis.results.baseRow'), ...x.colTotals, x.total],
      [],
      [`% ${t(`analysis.results.pctKinds.${kind}`)}`, ...cols],
      ...x.row.categories.map((r, i) => [
        r.label,
        ...rowPcts(i).map((v) => (v === null ? null : pct(v))),
      ]),
    ];
  };
  const save = (data: BlobPart, type: string, ext: string) => {
    const url = URL.createObjectURL(new Blob([data], { type }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `crosstab_${x.row.name}_${x.col.name}.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    // Revoked once the browser has started the download.
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  const download = () => {
    // Quoted, and formulas neutralised (csv.ts), as every CSV the app makes.
    const rows = sheet((v) => v.toFixed(1));
    save('﻿' + toCsv(rows, '\r\n'), 'text/csv;charset=utf-8', 'csv');
  };
  const [xlsxBusy, setXlsxBusy] = useState(false);
  const [xlsxError, setXlsxError] = useNote();
  /**
   * The same table in Excel, figures as numbers (text cells are never run as formulas there);
   * the writer is loaded only when asked.
   */
  const downloadXlsx = async () => {
    setXlsxBusy(true);
    setXlsxError(null);
    try {
      const { writeXlsx } = await import('hucre/xlsx');
      const bytes = await writeXlsx({
        sheets: [
          {
            name: t('analysis.results.crosstabSheet').slice(0, 31),
            rows: sheet((v) => Math.round(v * 10) / 10),
            columns: [{ width: 28 }, ...x.col.categories.map(() => ({ width: 14 })), { width: 12 }],
          },
        ],
      });
      save(
        new Uint8Array(bytes),
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'xlsx',
      );
    } catch (e) {
      setXlsxError({ error: e });
    } finally {
      setXlsxBusy(false);
    }
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <fieldset className="flex flex-wrap items-center gap-3">
          <legend className="float-left mr-1">{t('analysis.results.pctKind')}</legend>
          {PCT_KINDS.map((k) => (
            <label key={k} className="flex items-center gap-1.5">
              <input type="radio" name={group} checked={kind === k} onChange={() => setKind(k)} />
              {t(`analysis.results.pctKinds.${k}`)}
            </label>
          ))}
        </fieldset>
        <span className="flex flex-wrap gap-2">
          <button type="button" className={smallBtn} onClick={download}>
            {t('analysis.results.downloadCsv')}
          </button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            busy={xlsxBusy}
            onClick={() => void downloadXlsx()}
          >
            {t('analysis.results.downloadXlsx')}
          </Button>
        </span>
      </div>
      <ErrorText>{xlsxError}</ErrorText>
      {/* The row labels stay at the left while the figures scroll (with a shadow). */}
      <TableScroll label={`${x.row.name} × ${x.col.name}`} stickyEdges={{ start: true }}>
        <table className="min-w-full text-sm" data-testid="crosstab">
          <caption className="mb-1 text-left text-slate-600">
            {x.row.name} × {x.col.name}. {t(`analysis.results.pctNote.${kind}`)}
          </caption>
          <thead>
            <tr className="border-b border-slate-200">
              <td className={STICKY_LABEL} />
              {x.col.categories.map((c) => (
                <th key={c.code} scope="col" className="px-2 py-1 text-right font-medium">
                  {c.label}
                </th>
              ))}
              <th scope="col" className="px-2 py-1 text-right font-medium">
                {t('analysis.results.total')}
              </th>
            </tr>
          </thead>
          <tbody>
            {x.row.categories.map((r, i) => (
              <tr key={r.code} className="border-b border-slate-100">
                <th scope="row" className={`${STICKY_LABEL} py-1 pr-2 text-left font-normal`}>
                  {r.label}
                </th>
                {x.col.categories.map((c, j) => {
                  const v = rowPcts(i)[j] ?? null;
                  return (
                    <td
                      key={c.code}
                      className={`whitespace-nowrap px-2 py-1 text-right tabular-nums ${low(baseOf(i, j)) ? 'text-slate-500' : ''}`}
                    >
                      {fmtPct(lang, v === null ? null : v / 100)}
                      {star(baseOf(i, j))}{' '}
                      <span className="text-slate-500">[{rowCounts(i)[j]}]</span>
                    </td>
                  );
                })}
                <td className="whitespace-nowrap px-2 py-1 text-right tabular-nums">
                  {x.rowTotals[i]}
                  {kind === 'row' ? star(rowTotal(i)) : null}
                </td>
              </tr>
            ))}
            <tr>
              <th scope="row" className={`${STICKY_LABEL} py-1 pr-2 text-left font-medium`}>
                {t('analysis.results.baseRow')}
              </th>
              {x.colTotals.map((n, j) => (
                <td key={j} className="px-2 py-1 text-right font-medium tabular-nums">
                  {n}
                  {kind === 'col' ? star(n) : null}
                </td>
              ))}
              <td className="px-2 py-1 text-right font-medium tabular-nums">{x.total}</td>
            </tr>
          </tbody>
        </table>
      </TableScroll>
      {anyLow ? (
        <p className="text-slate-600" data-testid="low-base">
          {t('analysis.results.lowBase', { n: LOW_BASE })}
        </p>
      ) : null}
      {x.chi2 ? (
        <p className="text-slate-700" data-testid="chi2">
          {t('analysis.results.chi2', {
            stat: fmtNum(lang, x.chi2.statistic, 2),
            df: x.chi2.df,
            p: x.chi2.p < 0.001 ? `< ${fmtNum(lang, 0.001, 3)}` : fmtNum(lang, x.chi2.p, 3),
          })}{' '}
          <strong>
            {x.chi2.p < 0.05
              ? t('analysis.results.significant')
              : t('analysis.results.notSignificant')}
          </strong>
          {x.chi2.sparse ? ` ${t('analysis.results.chi2Sparse')}` : null}
        </p>
      ) : null}
    </div>
  );
}

interface ShareLink {
  id: string;
  createdAt: string;
  expiresAt: string | null;
  revokedAt: string | null;
  /** The client sees approved interviews only. */
  approvedOnly?: boolean;
  url: string | null;
}

function ShareLinks({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [days, setDays] = useState('30');
  // A client gets reviewed figures unless the manager chooses otherwise.
  const [approvedOnly, setApprovedOnly] = useState(true);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useNote();
  const links = useQuery({
    queryKey: ['share-links', projectId],
    queryFn: () => api<ShareLink[]>(`/projects/${projectId}/share-links`),
  });
  const refresh = () => qc.invalidateQueries({ queryKey: ['share-links', projectId] });
  const create = useSaveMutation({
    mutationFn: () =>
      api(`/projects/${projectId}/share-links`, {
        method: 'POST',
        body: { days: Math.min(90, Math.max(1, Number(days) || 30)), approvedOnly },
        idempotent: true,
      }),
    onSuccess: refresh,
    setNote: setError,
  });
  const revoke = useSaveMutation({
    mutationFn: (id: string) =>
      api(`/projects/${projectId}/share-links/${id}/revoke`, { method: 'POST' }),
    onMutate: () => setError(null),
    invalidate: [['share-links', projectId]],
    setNote: setError,
  });
  const date = dayPlain;
  return (
    <div className="flex flex-col gap-3 text-sm">
      <p className="text-slate-600">{t('analysis.results.share.help')}</p>
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1">
          {t('analysis.results.share.days')}
          <input
            type="number"
            min={1}
            max={90}
            className={`${controlCls} w-24`}
            value={days}
            onChange={(e) => setDays(e.target.value)}
          />
        </label>
        <label className="flex items-center gap-2 pb-2">
          <input
            type="checkbox"
            checked={approvedOnly}
            onChange={(e) => setApprovedOnly(e.target.checked)}
          />
          {t('analysis.results.share.approvedOnly')}
        </label>
        <Button type="button" onClick={() => create.mutate()} disabled={create.isPending}>
          {t('analysis.results.share.create')}
        </Button>
      </div>
      <ErrorText>{error}</ErrorText>
      {links.data?.length ? (
        <ul className="divide-y divide-slate-100" data-testid="share-links">
          {links.data.map((l) => (
            <li key={l.id} className="flex flex-wrap items-center gap-2 py-2">
              {l.url ? (
                <>
                  <input
                    readOnly
                    aria-label={t('analysis.results.share.url')}
                    className={`${controlCls} min-w-0 flex-1 font-mono text-xs`}
                    value={l.url}
                  />
                  <button
                    type="button"
                    className={smallBtn}
                    onClick={async () => {
                      if (l.url) await clipboard()?.writeText(l.url);
                      setCopied(l.id);
                    }}
                  >
                    {copied === l.id
                      ? t('analysis.results.share.copied')
                      : t('analysis.results.share.copy')}
                  </button>
                  <span className="text-slate-600">
                    {l.approvedOnly
                      ? t('analysis.results.share.onlyApproved')
                      : t('analysis.results.share.all')}
                    {' · '}
                    {l.expiresAt
                      ? t('analysis.results.share.expires', { date: date(l.expiresAt) })
                      : t('analysis.results.share.forever')}
                  </span>
                  <button type="button" className={smallBtn} onClick={() => revoke.mutate(l.id)}>
                    {t('analysis.results.share.revoke')}
                  </button>
                </>
              ) : (
                <span className="text-slate-500">
                  {date(l.createdAt)} · {t('analysis.results.share.revoked')}
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-slate-600">{t('analysis.results.share.none')}</p>
      )}
    </div>
  );
}
