import { useTranslation } from 'react-i18next';
import { DISPOSITIONS } from '@wansurvey/schema';
import { controlCls, FoldedHelp } from '../../ui/fields.js';
import { dispositionLabel } from '../../i18n-messages.js';
import { InfoTip } from '../samplingControls.js';
import { type Plan } from './types.js';

export function SubstitutionEditor({
  plan,
  set,
}: {
  plan: Plan;
  set: (patch: Partial<Plan>) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-2 border-t border-slate-200 pt-4" data-testid="substitution">
      <h3 className="flex items-center font-semibold">
        {t('cases.sampling.substitution')}
        <InfoTip id="substitution" term={t('cases.sampling.substitution')} />
      </h3>
      <FoldedHelp>{t('cases.sampling.substitutionHelp')}</FoldedHelp>
      <label className="flex items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={plan.substitution.allowed}
          onChange={(e) =>
            set({ substitution: { ...plan.substitution, allowed: e.target.checked } })
          }
        />
        {t('cases.sampling.allowSubstitution')}
      </label>
      {plan.substitution.allowed ? (
        <div className="flex flex-wrap gap-4">
          <div className="flex flex-col gap-1 text-sm">
            <span className="flex items-center">
              <label htmlFor="sp-rule" className="font-medium text-slate-700">
                {t('cases.sampling.rule')}
              </label>
              <InfoTip id="rule" term={t('cases.sampling.rule')} />
            </span>
            <select
              id="sp-rule"
              className={`${controlCls} w-auto max-w-full`}
              value={plan.substitution.rule}
              onChange={(e) =>
                set({
                  substitution: {
                    ...plan.substitution,
                    rule: e.target.value as 'sameStratum' | 'nextReserve',
                  },
                })
              }
            >
              {(['sameStratum', 'nextReserve'] as const).map((r) => (
                <option key={r} value={r}>
                  {t(`cases.sampling.rules.${r}`)}
                </option>
              ))}
            </select>
          </div>
          <fieldset className="min-w-0 text-sm">
            <legend className="mb-1 font-medium text-slate-700">
              {t('cases.sampling.reasons')}
              <InfoTip id="reasons" term={t('cases.sampling.reasons')} />
            </legend>
            <div className="flex flex-wrap gap-3">
              {Object.keys(DISPOSITIONS)
                .filter((k) => DISPOSITIONS[k as keyof typeof DISPOSITIONS].group !== 'interview')
                .filter((k) => DISPOSITIONS[k as keyof typeof DISPOSITIONS].final)
                .map((k) => (
                  <label key={k} className="flex items-center gap-1.5">
                    <input
                      type="checkbox"
                      checked={plan.substitution.reasons.includes(k)}
                      onChange={(e) =>
                        set({
                          substitution: {
                            ...plan.substitution,
                            reasons: e.target.checked
                              ? [...plan.substitution.reasons, k]
                              : plan.substitution.reasons.filter((x) => x !== k),
                          },
                        })
                      }
                    />
                    {dispositionLabel(t, k)}
                  </label>
                ))}
            </div>
          </fieldset>
        </div>
      ) : null}
    </div>
  );
}
