import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { api } from '../api.js';
import { InfoTip } from '../cases/samplingControls.js';
import { fmtNum, fmtPct } from './charts.js';

/** The rates of the AAPOR Standard Definitions, in the order the report lists them. */
const RATES = [
  'rr1',
  'rr2',
  'rr3',
  'rr4',
  'rr5',
  'rr6',
  'coop1',
  'coop2',
  'coop3',
  'coop4',
  'ref1',
  'ref2',
  'ref3',
  'con1',
  'con2',
  'con3',
] as const;
type Rate = (typeof RATES)[number];

interface Outcomes {
  cases: number;
  open: number;
  counts: Record<'I' | 'P' | 'R' | 'NC' | 'O' | 'U' | 'NE', number>;
  rates: Record<Rate, number | null>;
  eligibility: { e: number | null; method: 'declared' | 'resolved_proportion' };
  waves: { id: string; name: string; cases: number; rates: Record<Rate, number | null> }[];
}

/**
 * The project's AAPOR outcome rates (RR1–RR6, COOP1–4, REF1–3, CON1–3) with the eligibility
 * rate e used and how it was set, per web outreach when there are any, and the table of final
 * dispositions to download. For whoever sees the team's metrics.
 */
export function OutcomeRatesSection({ projectId }: { projectId: string }) {
  const { t, i18n } = useTranslation();
  const data = useQuery({
    queryKey: ['outcomes', projectId],
    queryFn: () => api<Outcomes>(`/projects/${projectId}/metrics/outcomes`),
  });
  const o = data.data;
  const pct = (v: number | null) => fmtPct(i18n.language, v, 1);
  const th = 'px-2 py-1 text-left font-medium';
  const td = 'px-2 py-1 text-right tabular-nums';
  return (
    <section
      aria-labelledby="outcomes-title"
      className="flex flex-col gap-3"
      data-testid="outcomes"
    >
      <div className="flex items-center gap-1">
        <h2 id="outcomes-title" className="text-lg font-semibold">
          {t('analysis.outcomes.title')}
        </h2>
        <InfoTip
          id="outcomes-help"
          term={t('analysis.outcomes.title')}
          text={t('analysis.outcomes.help')}
          align="start"
        />
      </div>
      {!o ? (
        <p className="text-slate-600">{data.isLoading ? '…' : t('analysis.outcomes.none')}</p>
      ) : (
        <>
          <p className="text-slate-700">
            {t('analysis.outcomes.cases', {
              count: o.cases,
              open: t('analysis.outcomes.open', { count: o.open }),
            })}{' '}
            {o.eligibility.e === null
              ? t('analysis.outcomes.eUnknown')
              : t(`analysis.outcomes.e.${o.eligibility.method}`, {
                  e: fmtNum(i18n.language, o.eligibility.e, 3),
                })}
          </p>
          <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
            <table className="min-w-full text-sm">
              <caption className="sr-only">{t('analysis.outcomes.title')}</caption>
              <thead className="bg-slate-50">
                <tr>
                  <th scope="col" className={th}>
                    {t('analysis.outcomes.rate')}
                  </th>
                  <th scope="col" className={`${th} text-right`}>
                    {t('analysis.outcomes.project')}
                  </th>
                  {o.waves.map((w) => (
                    <th key={w.id} scope="col" className={`${th} text-right`}>
                      {w.name}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {RATES.map((r) => (
                  <tr key={r} className="border-t border-slate-100" data-testid={`outcome-${r}`}>
                    <th scope="row" className={th}>
                      {r.toUpperCase()}
                      <span className="block text-xs font-normal text-slate-600">
                        {t(`analysis.outcomes.names.${r}`)}
                      </span>
                    </th>
                    <td className={td}>{pct(o.rates[r])}</td>
                    {o.waves.map((w) => (
                      <td key={w.id} className={td}>
                        {pct(w.rates[r])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-sm text-slate-600">{t('analysis.outcomes.openLink')}</p>
          <a
            className="touch-link self-start text-sm text-indigo-ink-700 underline"
            href={`/api/v1/projects/${projectId}/metrics/dispositions.csv`}
          >
            {t('analysis.outcomes.download')}
          </a>
        </>
      )}
    </section>
  );
}
