import { useTranslation } from 'react-i18next';
import { type PlanCheck } from '@wansurvey/logic';
import { sevCls, sevIcon } from '../samplingControls.js';

export function ChecksList({ checks }: { checks: PlanCheck[] }) {
  const { t } = useTranslation();
  return (
    <div id="sp-checks" className="flex scroll-mt-20 flex-col gap-2 border-t border-slate-200 pt-4">
      <h3 className="font-semibold">{t('cases.sampling.checks')}</h3>
      <ul className="flex flex-col gap-1.5" data-testid="checks">
        {checks.map((c, i) => (
          <li
            key={i}
            className={`flex gap-2 rounded-md border px-3 py-1.5 text-sm ${sevCls[c.severity]}`}
            data-check={c.code}
            data-severity={c.severity}
          >
            <span aria-hidden className="font-bold">
              {sevIcon[c.severity]}
            </span>
            {t(`cases.sampling.check.${c.code}`, c.params ?? {})}
          </li>
        ))}
      </ul>
    </div>
  );
}
