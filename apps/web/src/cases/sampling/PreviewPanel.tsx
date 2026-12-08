import { useTranslation } from 'react-i18next';
import { type Preview } from './types.js';
import { useSamplingFormat } from './format.js';

export function PreviewPanel({ preview, seed }: { preview: Preview; seed: string | null }) {
  const { t } = useTranslation();
  const { pct } = useSamplingFormat();
  return (
    <div className="flex flex-col gap-2 rounded-lg bg-slate-50 p-3 text-sm" data-testid="preview">
      <h3 className="font-semibold">{t('cases.sampling.previewTitle', { seed: seed ?? '' })}</h3>
      <p>
        {t('cases.sampling.selectedCount', { count: preview.selected })} ·{' '}
        {t('cases.sampling.reservesCount', { count: preview.reserves })}
      </p>
      {preview.prob ? (
        <p>
          {t('cases.sampling.probRange', {
            min: pct(preview.prob.min),
            max: pct(preview.prob.max),
            wmin: pct(1 / preview.prob.max),
            wmax: pct(1 / preview.prob.min),
          })}
        </p>
      ) : (
        <p>{t('cases.sampling.noProb')}</p>
      )}
      {preview.strata.length > 1 ? (
        <div className="overflow-x-auto">
          <table className="w-auto">
            <thead>
              <tr className="text-left text-xs text-slate-600">
                <th scope="col" className="pr-6">
                  {t('cases.sampling.stratum')}
                </th>
                <th scope="col" className="pr-6 text-right">
                  N
                </th>
                <th scope="col" className="pr-6 text-right">
                  n
                </th>
                <th scope="col" className="text-right">
                  {t('cases.sampling.reserveRate')}
                </th>
              </tr>
            </thead>
            <tbody>
              {preview.strata.map((s) => (
                <tr key={s.stratum}>
                  <td className="pr-6">{s.stratum || '—'}</td>
                  <td className="pr-6 text-right tabular-nums">{s.population}</td>
                  <td className="pr-6 text-right tabular-nums">{s.selected}</td>
                  <td className="text-right tabular-nums">{s.reserve}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {preview.warnings.map((w) => {
        const [code, a, b, c] = w.split(':');
        return (
          <p key={w} className="text-amber-ink-900">
            ! {t(`cases.sampling.warning.${code}`, { a, b, c })}
          </p>
        );
      })}
    </div>
  );
}
