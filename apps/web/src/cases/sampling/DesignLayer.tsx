import { useTranslation } from 'react-i18next';
import { controlCls, inputCls } from '../../ui/fields.js';
import { Choice, InfoTip, Layer, Num, VarSelect } from '../samplingControls.js';
import { type Plan, type Sampling, METHODS } from './types.js';
import { QuotasEditor } from './QuotasEditor.js';

export function DesignLayer({
  plan,
  d,
  locked,
  set,
  setDesign,
}: {
  plan: Plan;
  d: Sampling;
  locked: boolean;
  set: (patch: Partial<Plan>) => void;
  setDesign: (patch: Partial<Plan['design']>) => void;
}) {
  const { t } = useTranslation();
  const probability = plan.design.family === 'probability';
  const m = plan.design.method;
  return (
    <Layer
      title={t('cases.sampling.layer2')}
      help={t('cases.sampling.layer2Help')}
      testId="layer-2"
    >
      <Choice
        legend={t('cases.sampling.designFamily')}
        tip="family"
        value={plan.design.family}
        disabled={locked}
        columns={4}
        options={(['probability', 'nonprobability', 'special', 'census'] as const).map((f) => ({
          value: f,
          label: t(`cases.sampling.families.${f}`),
          ...(f === 'census' ? { tip: 'census' } : {}),
          hint: t(`cases.sampling.familyHints.${f}`),
        }))}
        onChange={(family) => setDesign({ family, method: METHODS[family][0] })}
      />
      {plan.design.family !== 'census' ? (
        <Choice
          legend={t(`cases.sampling.families.${plan.design.family}`)}
          value={m}
          disabled={locked}
          columns={3}
          options={METHODS[plan.design.family].map((x) => ({
            value: x,
            label: t(`cases.sampling.methods.${x}`),
            tip: x,
            hint: t(`cases.sampling.methodHints.${x}`),
          }))}
          onChange={(method) => setDesign({ method })}
        />
      ) : null}
      {probability ? (
        <div className="flex flex-wrap gap-4">
          {m === 'stratified' || m === 'multistage' ? (
            <VarSelect
              label={t('cases.sampling.strataVar')}
              tip="strataVar"
              value={plan.design.strataVar}
              fields={d.fields}
              disabled={locked}
              onChange={(strataVar) => setDesign({ strataVar })}
            />
          ) : null}
          {m === 'cluster' || m === 'multistage' ? (
            <VarSelect
              label={t('cases.sampling.clusterVar')}
              tip="clusterVar"
              value={plan.design.clusterVar}
              fields={d.fields}
              disabled={locked}
              onChange={(clusterVar) => setDesign({ clusterVar })}
            />
          ) : null}
          {(m === 'cluster' && plan.design.pps) || m === 'multistage' ? (
            <VarSelect
              label={t('cases.sampling.sizeVar')}
              tip="sizeVar"
              value={plan.design.sizeVar}
              fields={d.fields}
              disabled={locked}
              onChange={(sizeVar) => setDesign({ sizeVar })}
            />
          ) : null}
          {m === 'systematic' || (m === 'stratified' && plan.design.within === 'systematic') ? (
            <VarSelect
              label={t('cases.sampling.sortVar')}
              tip="sortVar"
              value={plan.design.sortVar}
              fields={d.fields}
              disabled={locked}
              onChange={(sortVar) => setDesign({ sortVar })}
            />
          ) : null}
          {m === 'stratified' ? (
            <>
              <div className="flex flex-col gap-1 text-sm">
                <span className="flex items-center">
                  <label htmlFor="sp-allocation" className="font-medium text-slate-700">
                    {t('cases.sampling.allocation')}
                  </label>
                  <InfoTip id="allocation" term={t('cases.sampling.allocation')} />
                </span>
                <select
                  id="sp-allocation"
                  className={`${controlCls} w-auto max-w-full`}
                  value={plan.design.allocation}
                  disabled={locked}
                  onChange={(e) =>
                    setDesign({ allocation: e.target.value as Plan['design']['allocation'] })
                  }
                >
                  {(['proportional', 'equal', 'manual'] as const).map((a) => (
                    <option key={a} value={a}>
                      {t(`cases.sampling.allocations.${a}`)}
                    </option>
                  ))}
                </select>
              </div>
              <div className="flex flex-col gap-1 text-sm">
                <span className="flex items-center">
                  <label htmlFor="sp-within" className="font-medium text-slate-700">
                    {t('cases.sampling.within')}
                  </label>
                  <InfoTip id="within" term={t('cases.sampling.within')} />
                </span>
                <select
                  id="sp-within"
                  className={`${controlCls} w-auto max-w-full`}
                  value={plan.design.within}
                  disabled={locked}
                  onChange={(e) => setDesign({ within: e.target.value as 'srs' | 'systematic' })}
                >
                  {(['srs', 'systematic'] as const).map((w) => (
                    <option key={w} value={w}>
                      {t(`cases.sampling.methods.${w}`)}
                    </option>
                  ))}
                </select>
              </div>
            </>
          ) : null}
          {m === 'cluster' || m === 'multistage' ? (
            <>
              <Num
                label={
                  m === 'multistage'
                    ? t('cases.sampling.clustersPerStratum')
                    : t('cases.sampling.clusters')
                }
                tip="clusters"
                value={plan.design.clusters}
                step="1"
                min={1}
                disabled={locked}
                onChange={(n) => setDesign({ clusters: Math.max(1, Math.round(n ?? 1)) })}
              />
              <Num
                label={t('cases.sampling.perCluster')}
                tip="perCluster"
                value={plan.design.perCluster}
                step="1"
                min={0}
                disabled={locked}
                onChange={(n) => setDesign({ perCluster: Math.max(0, Math.round(n ?? 0)) })}
              />
              {m === 'cluster' ? (
                <span className="flex items-center self-end">
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      checked={plan.design.pps}
                      disabled={locked}
                      onChange={(e) => setDesign({ pps: e.target.checked })}
                    />
                    {t('cases.sampling.pps')}
                  </label>
                  <InfoTip id="pps" term={t('cases.sampling.pps')} />
                </span>
              ) : null}
            </>
          ) : null}
        </div>
      ) : null}
      {probability && m === 'stratified' && plan.design.allocation === 'manual' ? (
        <div className="flex flex-wrap gap-3">
          {d.frame.byStratum.map((s) => (
            <Num
              key={s.stratum}
              label={t('cases.sampling.perStratumN', {
                stratum: s.stratum || '—',
                units: s.units,
              })}
              value={plan.design.perStratum[s.stratum] ?? 0}
              step="1"
              min={0}
              disabled={locked}
              onChange={(n) =>
                setDesign({
                  perStratum: {
                    ...plan.design.perStratum,
                    [s.stratum]: Math.max(0, Math.round(n ?? 0)),
                  },
                })
              }
            />
          ))}
        </div>
      ) : null}
      {!probability && plan.design.family !== 'census' ? (
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-medium text-slate-700">
            {t('cases.sampling.methodDescription')}
          </span>
          <textarea
            className={inputCls}
            rows={2}
            value={plan.design.description}
            disabled={locked}
            onChange={(e) => setDesign({ description: e.target.value })}
          />
        </label>
      ) : null}

      <QuotasEditor plan={plan} set={set} />
    </Layer>
  );
}
