import { useTranslation } from 'react-i18next';
import { type Sampling } from './types.js';
import { useSamplingFormat } from './format.js';

export function FrameSummary({ d }: { d: Sampling }) {
  const { t } = useTranslation();
  const { fmt } = useSamplingFormat();
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm" data-testid="frame-summary">
        {t('cases.sampling.frameSummary', d.frame)}
      </p>
      {d.frame.byStratum.length ? (
        <div className="overflow-x-auto">
          <table className="w-auto text-sm">
            <caption className="mb-1 text-left font-medium">
              {t('cases.sampling.strataTable')}
            </caption>
            <thead>
              <tr className="text-left text-xs text-slate-600">
                <th scope="col" className="pr-6">
                  {t('cases.sampling.stratum')}
                </th>
                <th scope="col" className="text-right">
                  {t('cases.sampling.units')}
                </th>
              </tr>
            </thead>
            <tbody>
              {d.frame.byStratum.map((s) => (
                <tr key={s.stratum}>
                  <td className="pr-6">{s.stratum || '—'}</td>
                  <td className="text-right tabular-nums">{fmt(s.units)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </div>
  );
}
