import { useTranslation } from 'react-i18next';
import { InfoTip } from '../../cases/samplingControls.js';
import { Fold } from './Fold.js';
import type { Served } from './types.js';

/** The case's data, folded under 1024 px; each case served starts folded. */
export function CaseSample({ served }: { served: Served }) {
  const { t } = useTranslation();
  return (
    <Fold
      // Each case served starts folded.
      key={`sample-${served.attempt.id}`}
      id="calls-sample"
      title={t('cati.sample')}
      summary={Object.values(served.case.sample)
        .filter((v) => v !== null && v !== undefined && v !== '')
        .map((v) => (typeof v === 'object' ? JSON.stringify(v) : String(v)))
        .join(' · ')}
    >
      <p className="mb-1 flex items-center text-xs text-slate-600">
        {t('cases.detail.confidentialShort')}
        <InfoTip
          id="calls-confidential"
          term={t('cases.detail.confidentialShort')}
          text={t('cases.detail.confidential')}
          align="start"
        />
      </p>
      <dl className="flex flex-wrap gap-x-5 gap-y-1" data-testid="case-sample">
        {Object.entries(served.case.sample).map(([k, v]) => {
          const label = served.case.fieldLabels?.[k];
          return (
            <div key={k} className="flex gap-1.5">
              <dt className={label ? 'text-slate-600' : 'font-mono text-slate-600'}>
                {label ?? k}
              </dt>
              <dd className="font-medium">{v === null || v === undefined ? '—' : String(v)}</dd>
            </div>
          );
        })}
      </dl>
    </Fold>
  );
}
