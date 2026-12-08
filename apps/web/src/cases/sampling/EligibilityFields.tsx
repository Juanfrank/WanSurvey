import { useTranslation } from 'react-i18next';
import { inputCls } from '../../ui/fields.js';
import { InfoTip } from '../samplingControls.js';
import { type Plan } from './types.js';

export function EligibilityFields({
  plan,
  locked,
  set,
}: {
  plan: Plan;
  locked: boolean;
  set: (patch: Partial<Plan>) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="grid gap-4 border-t border-slate-200 pt-4 md:grid-cols-2">
      <div className="flex flex-col gap-1 text-sm">
        <span className="flex items-center">
          <label htmlFor="sp-eligibility" className="font-medium text-slate-700">
            {t('cases.sampling.eligibility')}
          </label>
          <InfoTip id="eligibility" term={t('cases.sampling.eligibility')} />
        </span>
        <input
          id="sp-eligibility"
          className={`${inputCls} font-mono`}
          value={plan.eligibility ?? ''}
          disabled={locked}
          placeholder="case.age >= 18"
          onChange={(e) => set({ eligibility: e.target.value || null })}
        />
        <span className="text-xs text-slate-600">{t('cases.sampling.eligibilityHelp')}</span>
      </div>
      <div className="flex flex-col gap-1 text-sm">
        <span className="flex items-center">
          <label htmlFor="sp-exclusions" className="font-medium text-slate-700">
            {t('cases.sampling.exclusions')}
          </label>
          <InfoTip id="exclusions" term={t('cases.sampling.exclusions')} />
        </span>
        <input
          id="sp-exclusions"
          className={`${inputCls} font-mono`}
          value={plan.exclusions ?? ''}
          disabled={locked}
          onChange={(e) => set({ exclusions: e.target.value || null })}
        />
        <span className="text-xs text-slate-600">{t('cases.sampling.exclusionsHelp')}</span>
      </div>
    </div>
  );
}
