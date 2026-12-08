import { useTranslation } from 'react-i18next';
import { FoldedHelp, inputCls, smallBtn } from '../../ui/fields.js';
import { InfoTip, Num } from '../samplingControls.js';
import { type Plan } from './types.js';

export function QuotasEditor({ plan, set }: { plan: Plan; set: (patch: Partial<Plan>) => void }) {
  const { t } = useTranslation();
  const probability = plan.design.family === 'probability';
  const census = plan.design.family === 'census';
  return (
    <div className="flex flex-col gap-2 border-t border-slate-200 pt-4" data-testid="quotas">
      <h3 className="flex items-center font-semibold">
        {t('cases.sampling.quotas')}
        <InfoTip id="quotas" term={t('cases.sampling.quotas')} />
      </h3>
      <FoldedHelp>
        {probability || census
          ? t('cases.sampling.quotasHelpProb')
          : t('cases.sampling.quotasHelpNonProb')}
      </FoldedHelp>
      {plan.quotas.map((q, i) => (
        <div
          key={i}
          className="flex flex-wrap items-end gap-2 max-sm:flex-col max-sm:items-stretch"
        >
          <label className="flex flex-col gap-1 text-sm">
            <span>{t('cases.sampling.quotaName')}</span>
            <input
              className={`${inputCls} w-40`}
              value={q.name}
              onChange={(e) =>
                set({
                  quotas: plan.quotas.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)),
                })
              }
            />
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span>{t('cases.sampling.quotaWhen')}</span>
            <input
              className={`${inputCls} w-64 font-mono`}
              value={q.when}
              placeholder="case.sex == 2"
              onChange={(e) =>
                set({
                  quotas: plan.quotas.map((x, j) => (j === i ? { ...x, when: e.target.value } : x)),
                })
              }
            />
          </label>
          <Num
            label={t('cases.sampling.quotaTarget')}
            value={q.target}
            step="1"
            min={0}
            onChange={(n) =>
              set({
                quotas: plan.quotas.map((x, j) =>
                  j === i ? { ...x, target: Math.max(0, Math.round(n ?? 0)) } : x,
                ),
              })
            }
          />
          <button
            type="button"
            className={smallBtn}
            onClick={() => set({ quotas: plan.quotas.filter((_, j) => j !== i) })}
          >
            {t('cases.sampling.removeQuota', { name: q.name || i + 1 })}
          </button>
        </div>
      ))}
      <div>
        <button
          type="button"
          className={smallBtn}
          onClick={() =>
            set({
              quotas: [...plan.quotas, { name: `C${plan.quotas.length + 1}`, when: '', target: 0 }],
            })
          }
        >
          {t('cases.sampling.addQuota')}
        </button>
      </div>
    </div>
  );
}
