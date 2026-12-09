import { useTranslation } from 'react-i18next';
import { type planSizes } from '@wansurvey/logic';
import { controlCls, FoldedHelp } from '../../ui/fields.js';
import { InfoTip, Num } from '../samplingControls.js';
import { type Plan } from './types.js';
import { useSamplingFormat } from './format.js';

export function SizeSection({
  plan,
  locked,
  sizes,
  setSize,
}: {
  plan: Plan;
  locked: boolean;
  sizes: ReturnType<typeof planSizes>;
  setSize: (patch: Partial<Plan['size']>) => void;
}) {
  const { t } = useTranslation();
  const { fmt } = useSamplingFormat();
  const census = plan.design.family === 'census';
  return (
    <div className="flex flex-col gap-3">
      <h3 className="flex items-center font-semibold">
        {t('cases.sampling.size')}
        <InfoTip id="sizes" term={t('cases.sampling.size')} />
      </h3>
      {census ? (
        <FoldedHelp className="text-sm">{t('cases.sampling.censusSize')}</FoldedHelp>
      ) : null}
      {/* Two panels on wide screens: what precision is wanted, and what is lost on the way. */}
      <div className="grid gap-4 lg:grid-cols-2">
        <fieldset
          className={census ? 'hidden' : 'min-w-0 rounded-lg border border-slate-200 bg-white p-4'}
        >
          <legend className="px-1 text-sm font-semibold text-slate-700">
            {t('cases.sampling.precision')}
          </legend>
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1 text-sm sm:col-span-2">
              <span className="flex items-center">
                <label htmlFor="sp-objective" className="font-medium text-slate-700">
                  {t('cases.sampling.objective')}
                </label>
                <InfoTip id="objective" term={t('cases.sampling.objective')} />
              </span>
              <select
                id="sp-objective"
                className={`${controlCls} w-full`}
                value={plan.size.objective}
                disabled={locked}
                onChange={(e) =>
                  setSize({ objective: e.target.value as Plan['size']['objective'] })
                }
              >
                {(['proportion', 'mean', 'difference', 'fixed'] as const).map((o) => (
                  <option key={o} value={o}>
                    {t(`cases.sampling.objectives.${o}`)}
                  </option>
                ))}
              </select>
            </div>
            {plan.size.objective === 'fixed' ? (
              <Num
                label={t('cases.sampling.fixedN')}
                tip="fixedN"
                value={plan.size.fixedN}
                step="1"
                min={1}
                disabled={locked}
                onChange={(n) => setSize({ fixedN: Math.max(1, Math.round(n ?? 1)) })}
              />
            ) : (
              <Num
                label={t('cases.sampling.confidence')}
                tip="confidence"
                value={plan.size.confidence}
                percent
                disabled={locked}
                onChange={(n) => n && setSize({ confidence: Math.min(0.999, Math.max(0.5, n)) })}
              />
            )}
            {plan.size.objective === 'proportion' ? (
              <>
                <Num
                  label={t('cases.sampling.margin')}
                  tip="margin"
                  value={plan.size.margin}
                  percent
                  disabled={locked}
                  onChange={(n) => n && setSize({ margin: n })}
                />
                <Num
                  label={t('cases.sampling.p')}
                  tip="p"
                  value={plan.size.p}
                  percent
                  disabled={locked}
                  onChange={(n) => n && setSize({ p: Math.min(0.99, Math.max(0.01, n)) })}
                />
              </>
            ) : null}
            {plan.size.objective === 'mean' ? (
              <>
                <Num
                  label={t('cases.sampling.marginMean')}
                  tip="marginMean"
                  value={plan.size.margin}
                  disabled={locked}
                  onChange={(n) => n && setSize({ margin: n })}
                />
                <Num
                  label={t('cases.sampling.sd')}
                  tip="sd"
                  value={plan.size.sd}
                  disabled={locked}
                  onChange={(n) => n && setSize({ sd: n })}
                />
              </>
            ) : null}
            {plan.size.objective === 'difference' ? (
              <>
                <Num
                  label={t('cases.sampling.p1')}
                  tip="p1"
                  value={plan.size.p1}
                  percent
                  disabled={locked}
                  onChange={(n) => n && setSize({ p1: Math.min(0.99, Math.max(0.01, n)) })}
                />
                <Num
                  label={t('cases.sampling.p2')}
                  tip="p2"
                  value={plan.size.p2}
                  percent
                  disabled={locked}
                  onChange={(n) => n && setSize({ p2: Math.min(0.99, Math.max(0.01, n)) })}
                />
                <Num
                  label={t('cases.sampling.power')}
                  tip="power"
                  value={plan.size.power}
                  percent
                  disabled={locked}
                  onChange={(n) => n && setSize({ power: Math.min(0.99, Math.max(0.5, n)) })}
                />
              </>
            ) : null}
            {plan.size.objective !== 'fixed' ? (
              <Num
                label={t('cases.sampling.deff')}
                tip="deff"
                value={plan.size.deff}
                disabled={locked}
                onChange={(n) => n && setSize({ deff: Math.max(1, n) })}
              />
            ) : null}
          </div>
        </fieldset>
        <fieldset className="min-w-0 rounded-lg border border-slate-200 bg-white p-4">
          <legend className="px-1 text-sm font-semibold text-slate-700">
            {t('cases.sampling.losses')}
          </legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {census ? null : (
              <Num
                label={t('cases.sampling.eligibilityRate')}
                tip="eligibilityRate"
                value={plan.size.eligibility}
                percent
                disabled={locked}
                onChange={(n) => n && setSize({ eligibility: Math.min(1, Math.max(0.01, n)) })}
              />
            )}
            <Num
              label={t('cases.sampling.responseRate')}
              tip="responseRate"
              value={plan.size.response}
              percent
              disabled={locked}
              onChange={(n) => n && setSize({ response: Math.min(1, Math.max(0.01, n)) })}
            />
            {census ? null : (
              <Num
                label={t('cases.sampling.reserveRate')}
                tip="reserveRate"
                value={plan.size.reserve}
                percent
                disabled={locked}
                onChange={(n) => setSize({ reserve: Math.max(0, n ?? 0) })}
              />
            )}
          </div>
        </fieldset>
      </div>
      <dl className="grid gap-3 sm:grid-cols-3" data-testid="sizes">
        {(
          [
            ['required', sizes.required],
            ['toSelect', sizes.selected],
            ['toField', sizes.cases],
          ] as const
        ).map(([k, v]) => (
          <div key={k} className="rounded-lg border border-slate-200 bg-white p-3">
            <dt className="text-xs text-slate-600">{t(`cases.sampling.${k}`)}</dt>
            <dd className="text-2xl font-semibold tabular-nums" data-size={k}>
              {fmt(v)}
            </dd>
          </div>
        ))}
      </dl>
      {/* What the three numbers are is behind the (i) of the size's title. */}
      <p className="flex items-center text-xs text-slate-600">
        {sizes.fpcApplied && sizes.population
          ? t('cases.sampling.fpc', { n: fmt(sizes.population) })
          : t('cases.sampling.noFpc')}
        <InfoTip id="fpc" term="FPC" />
      </p>
    </div>
  );
}
