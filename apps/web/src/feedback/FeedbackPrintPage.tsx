import { useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { QrCode } from '../papi/QrCode.js';
import { Button, PageHeader, TableScroll } from '../routes/ui.js';
import { Face } from './Faces.js';
import { pickText } from '@wansurvey/schema';
import type { FeedbackItem } from '@wansurvey/schema/feedback';
import type { TFunction } from 'i18next';
import { withQuery, type FeedbackPoint } from './FeedbackParts.js';

const LAYOUTS = [4, 6, 8] as const;

/**
 * Feedback slips to print (F1): several small cards per sheet, with cutting lines. Each has the
 * question, the faces with a circle to fill, lines for a comment, and a QR code to answer on a
 * phone. Marked slips are keyed in the office with one click per slip.
 */
export function FeedbackPrintPage() {
  const { projectId, pointId } = useParams({
    from: '/app/projects/$projectId/feedback/$pointId/print',
  });
  const { t, i18n } = useTranslation();
  const [perPage, setPerPage] = useState<(typeof LAYOUTS)[number]>(6);
  // Questions with a link parameter can be fixed for a print run (e.g. one branch).
  const [fixed, setFixed] = useState<Record<string, string>>({});
  const list = useQuery({
    queryKey: ['feedback', projectId],
    queryFn: () => api<FeedbackPoint[]>(`/projects/${projectId}/feedback`),
  });
  const project = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => api<{ name: string }>(`/projects/${projectId}`),
  });
  const p = list.data?.find((x) => x.id === pointId);
  const labels = p ? (t(`feedback.labels${p.faces}`, { returnObjects: true }) as string[]) : [];
  const question = p ? (pickText(p.question, i18n.language) ?? '') : '';
  const rows = perPage / 2;
  const lang = i18n.language;
  const text = (x: Record<string, string>) => pickText(x, lang) ?? '';
  const items = p?.items ?? [];
  const asked = items.filter((it) => !(it.param && fixed[it.param]));
  const url = p ? withQuery(p.url, fixed) : '';
  const small = perPage === 8;
  return (
    <div className="flex flex-col gap-6" data-testid="feedback-print">
      {/* The app's breadcrumb (on a phone "‹ project" and the title, R3); the Likert's name
          under it, not squeezed into the account's row. */}
      <PageHeader
        noPrint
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
            search={{ tab: 'questionnaires' }}
            activeOptions={{ exact: true }}
            className="hover:underline"
          >
            {project.data?.name ?? '…'}
          </Link>,
        ]}
        title={t('feedback.print')}
      />
      {p ? (
        <p className="no-print -mt-3 text-sm text-slate-700 max-sm:mt-0" data-testid="slips-point">
          {p.name}
        </p>
      ) : null}
      {/* The controls in one bar, each label beside its control. */}
      <div
        className="no-print flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-sm shadow-card"
        data-testid="slips-controls"
      >
        <label className="flex items-center gap-2">
          <span className="font-medium">{t('feedback.perPage')}</span>
          <select
            className="rounded-md border border-slate-300 bg-white px-2 py-1"
            value={perPage}
            onChange={(e) => setPerPage(Number(e.target.value) as (typeof LAYOUTS)[number])}
          >
            {LAYOUTS.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        {items
          .flatMap((it) =>
            it.param && (it.type === 'single' || it.type === 'yesno')
              ? [{ ...it, param: it.param }]
              : [],
          )
          .map((it) => (
            // On a phone the label on top and the list under it, at full width.
            <label
              key={it.id}
              className="flex w-full min-w-0 flex-col items-stretch gap-1 sm:w-auto sm:flex-row sm:items-center sm:gap-2"
            >
              <span className="font-medium">
                {t('feedback.presetOnSlips')}: {text(it.text)}
              </span>
              <select
                className="rounded-md border border-slate-300 bg-white px-2 py-1"
                value={fixed[it.param] ?? ''}
                onChange={(e) => setFixed({ ...fixed, [it.param]: e.target.value })}
              >
                <option value="">{t('feedback.presetNone')}</option>
                {(it.type === 'yesno'
                  ? [
                      { code: 1, label: { [lang]: t('feedback.yes') } },
                      { code: 2, label: { [lang]: t('feedback.no') } },
                    ]
                  : (it.options ?? [])
                ).map((o) => (
                  <option key={o.code} value={String(o.code)}>
                    {text(o.label)}
                  </option>
                ))}
              </select>
            </label>
          ))}
        <Button
          type="button"
          size="sm"
          className="ml-auto"
          onClick={() => window.print()}
          disabled={!p}
        >
          {t('feedback.printNow')}
        </Button>
      </div>
      {p ? (
        // The sheet at its size on paper (an A4's printable width), as PrintPage does with a
        // form: on a narrow screen it scrolls sideways in its own box instead of folding the
        // slips into narrow columns that cut words in two (R1). Printed, `.paper-form` lets it
        // be laid out whole, at the page's width as before. Words are not broken anywhere in it.
        <TableScroll label={t('feedback.slipsSheet')} className="paper-form min-w-0">
          <div
            className="mx-auto grid w-[190mm] grid-cols-2 bg-white text-slate-900 print:w-full print:max-w-none [&_*]:[overflow-wrap:break-word]"
            style={{ gridTemplateRows: `repeat(${rows}, minmax(0, 1fr))` }}
            data-testid="slips-sheet"
          >
            {Array.from({ length: perPage }, (_, i) => (
              <article
                key={i}
                className="relative flex break-inside-avoid flex-col gap-2 overflow-hidden border border-dashed border-slate-400 p-4 font-serif"
                style={{ height: `${277 / rows}mm` }}
                data-slip={i + 1}
              >
                {/* The QR code sits in the corner, so the questions below always fit the slip. */}
                <span className="absolute right-3 top-3 flex flex-col items-center gap-0.5">
                  <QrCode value={url} label={url} size={small ? 52 : 60} />
                  <span className="text-[8px] italic">{t('feedback.slipScan')}</span>
                </span>
                <p className="pr-20 text-xs uppercase tracking-wide text-slate-600">{p.name}</p>
                <p className="pr-20 font-semibold leading-snug">{question}</p>
                <p className="text-[11px] italic">{t('feedback.slipFill')}</p>
                <div className="flex justify-around pr-20">
                  {Array.from({ length: p.faces }, (_, k) => k + 1).map((s) => (
                    <span key={s} className="flex flex-col items-center gap-1">
                      <Face
                        score={s}
                        faces={p.faces}
                        size={perPage === 8 ? 30 : 38}
                        filled={false}
                      />
                      <span
                        role="img"
                        aria-label={labels[s - 1]}
                        className="inline-block size-4 rounded-full border-[1.5px] border-slate-900"
                      />
                      <span className="text-[10px]">{labels[s - 1]}</span>
                    </span>
                  ))}
                </div>
                {Object.entries(fixed).some(([, v]) => v) ? (
                  <p className="text-[10px] text-slate-700" data-fixed>
                    {items
                      .flatMap((it) => {
                        const value = it.param ? fixed[it.param] : undefined;
                        return value ? [{ it, value }] : [];
                      })
                      .map(({ it, value }) => {
                        const code = Number(value);
                        const o =
                          it.type === 'yesno'
                            ? code === 1
                              ? t('feedback.yes')
                              : t('feedback.no')
                            : text(it.options?.find((x) => x.code === code)?.label ?? {});
                        return `${text(it.text)} ${o}`;
                      })
                      .join(' · ')}
                  </p>
                ) : null}
                {asked.map((it, k) => (
                  <SlipItem key={it.id} n={k + 2} item={it} text={text} t={t} small={small} />
                ))}
              </article>
            ))}
          </div>
        </TableScroll>
      ) : (
        <p aria-busy="true">…</p>
      )}
    </div>
  );
}

/** A follow-up question on a slip: circles to fill, small boxes, or lines to write on. */
function SlipItem({
  n,
  item,
  text,
  t,
  small,
}: {
  n: number;
  item: FeedbackItem;
  text(x: Record<string, string>): string;
  t: TFunction;
  small: boolean;
}) {
  const options =
    item.type === 'yesno'
      ? [
          { code: 1, label: t('feedback.yes') },
          { code: 2, label: t('feedback.no') },
        ]
      : (item.options ?? []).map((o) => ({ code: o.code, label: text(o.label) }));
  return (
    <div className="flex flex-col gap-1 text-[11px]" data-slip-item={item.id}>
      <p className="leading-snug">
        <span className="font-mono text-[9px] text-slate-600">{n}.</span> {text(item.text)}
      </p>
      {item.type === 'text' ? (
        <>
          <span className="block h-3 border-b border-slate-700" />
          {item.long && !small ? <span className="block h-3 border-b border-slate-700" /> : null}
        </>
      ) : item.type === 'number' ? (
        <span className="flex gap-0.5">
          {Array.from({ length: 4 }, (_, i) => (
            <span key={i} className="inline-block size-4 border border-slate-900" />
          ))}
        </span>
      ) : (
        <span className="flex flex-wrap gap-x-3 gap-y-1">
          {options.map((o) => (
            <span key={o.code} className="flex items-center gap-1">
              <span
                className={`inline-block size-3 border-[1.5px] border-slate-900 ${item.type === 'multi' ? '' : 'rounded-full'}`}
              />
              {o.label}
            </span>
          ))}
        </span>
      )}
    </div>
  );
}
