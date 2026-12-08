import './sampling-i18n.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { planChecks, planSizes, type PlanCheck } from '@wansurvey/logic';
import { DISPOSITIONS, must } from '@wansurvey/schema';
import {
  NONPROBABILITY_METHODS,
  PROBABILITY_METHODS,
  SPECIAL_METHODS,
  type SamplingPlanInput,
} from '@wansurvey/schema/sampling';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuestionnaireScope, useScoped } from './scope.js';
import { api } from '../api.js';
import { controlCls, FoldedHelp, inputCls, smallBtn } from '../ui/fields.js';
import { dispositionLabel, useNote } from '../i18n-messages.js';
import { dateTime, locale } from '../format.js';
import { Button, Drawer, ErrorText } from '../routes/ui.js';
import { ImportTab } from './ImportTab.js';
import { CrossChecks } from './CrossChecks.js';
import { useSampleFields } from './hooks.js';
import {
  Choice,
  InfoTip,
  Layer,
  Num,
  sevCls,
  sevIcon,
  VarSelect,
  YesNo,
} from './samplingControls.js';
import { BatchForm, FieldForm, ReleaseForm } from './samplingForms.js';
import { useConfirm } from '../ui/confirm.js';
import { useSaveMutation } from '../queries.js';

type Plan = SamplingPlanInput;
type Family = Plan['design']['family'];
type Method = Plan['design']['method'];

export interface Sampling {
  plan: Plan;
  status: 'draft' | 'selected';
  seed: string | null;
  selectedAt: string | null;
  result: unknown;
  checks: PlanCheck[];
  frame: {
    units: number;
    eligible: number;
    excluded: number;
    strata: number;
    smallestStratum: number | null;
    clusters: number;
    byStratum: { stratum: string; units: number }[];
    sources: { label: string; units: number }[];
    /** Units left out by the cross-case checks. */
    crossChecked?: number;
  };
  cases: Record<string, number>;
  reservesLeft: number;
  unitsLeft: number;
  fields: string[];
}

interface Preview {
  errors: PlanCheck[];
  selected: number;
  reserves: number;
  strata: { stratum: string; population: number; selected: number; reserve: number }[];
  warnings: string[];
  prob: { min: number; max: number } | null;
}

const METHODS: Record<Family, readonly [Method, ...Method[]]> = {
  probability: PROBABILITY_METHODS,
  nonprobability: NONPROBABILITY_METHODS,
  special: SPECIAL_METHODS,
  census: ['census'],
};

/**
 * The sampling selector (S1): layer 1 the source of the units (and the frame), layer 2 the
 * selection design (and control quotas), layer 3 the size, eligibility, checks and preview;
 * then the selection makes the cases, with reserves and substitutes by rule.
 */
export function SamplingTab({ projectId }: { projectId: string }) {
  const { t, i18n } = useTranslation();
  const confirm = useConfirm();
  const qc = useQueryClient();
  const scoped = useScoped();
  const questionnaire = useQuestionnaireScope();
  const sampleFields = useSampleFields(projectId);
  const data = useQuery({
    queryKey: ['sampling', projectId, questionnaire],
    queryFn: () => api<Sampling>(scoped(`/projects/${projectId}/sampling`)),
  });
  const [plan, setPlan] = useState<Plan | null>(null);
  const [message, setMessage] = useNote();
  const [error, setError] = useNote();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [importing, setImporting] = useState(false);
  // Where the import puts its buttons: the drawer's footer, in view at every step (R5).
  const [importFooter, setImportFooter] = useState<HTMLDivElement | null>(null);
  // An upload being mapped or checked: closing the panel asks first, since it would be lost.
  const [importBusy, setImportBusy] = useState(false);
  const closeImport = async () => {
    if (
      importBusy &&
      !(await confirm({ message: t('cases.sampling.importDiscard'), danger: true }))
    )
      return;
    setImportBusy(false);
    setImporting(false);
  };
  const [sourceLabel, setSourceLabel] = useState('');
  useEffect(() => {
    if (data.data && !plan) setPlan(data.data.plan);
  }, [data.data, plan]);

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ['sampling', projectId] });
    await qc.invalidateQueries({ queryKey: ['cases', projectId] });
  };
  const save = useSaveMutation({
    mutationFn: (p: Plan) =>
      api(scoped(`/projects/${projectId}/sampling`), { method: 'PUT', body: p }),
    onSuccess: async () => {
      setMessage({ key: 'cases.sampling.saved' });
      setError(null);
      await refresh();
    },
    setNote: setError,
  });
  const runPreview = useSaveMutation({
    mutationFn: async (p: Plan) => {
      await api(scoped(`/projects/${projectId}/sampling`), { method: 'PUT', body: p });
      return api<Preview>(scoped(`/projects/${projectId}/sampling/preview`), { method: 'POST' });
    },
    onSuccess: async (r) => {
      setPreview(r);
      setError(null);
      await refresh();
    },
    setNote: setError,
  });
  const select = useSaveMutation({
    mutationFn: async (p: Plan) => {
      await api(scoped(`/projects/${projectId}/sampling`), { method: 'PUT', body: p });
      return api<{ created: number }>(scoped(`/projects/${projectId}/sampling/select`), {
        method: 'POST',
      });
    },
    onSuccess: async () => {
      setPreview(null);
      setError(null);
      await refresh();
    },
    setNote: setError,
  });
  const clear = useSaveMutation({
    mutationFn: () => api(scoped(`/projects/${projectId}/sampling/frame`), { method: 'DELETE' }),
    onSuccess: refresh,
    setNote: setError,
  });

  const d = data.data;
  if (!d || !plan) return <p aria-busy="true">…</p>;
  const locked = d.status === 'selected';
  const set = (patch: Partial<Plan>) => setPlan({ ...plan, ...patch });
  const setSource = (patch: Partial<Plan['source']>) =>
    set({ source: { ...plan.source, ...patch } });
  const setDesign = (patch: Partial<Plan['design']>) =>
    set({ design: { ...plan.design, ...patch } });
  const setSize = (patch: Partial<Plan['size']>) => set({ size: { ...plan.size, ...patch } });
  const sizes = planSizes(plan, d.frame.eligible || undefined);
  const checks = planChecks(plan, d.frame);
  const probability = plan.design.family === 'probability';
  const census = plan.design.family === 'census';
  const usesFrame = plan.source.kind !== 'field' && plan.source.frameAvailable;
  const pct = (v: number) =>
    new Intl.NumberFormat(locale(i18n.language), { maximumSignificantDigits: 3 }).format(v);
  const fmt = (v: number) => new Intl.NumberFormat(locale(i18n.language)).format(v);
  const m = plan.design.method;

  return (
    <div className="flex flex-col gap-6" data-testid="sampling">
      <FoldedHelp className="text-sm">{t('cases.sampling.intro')}</FoldedHelp>
      <StepIndex checks={checks} />

      {/* Layer 1 */}
      <Layer
        title={t('cases.sampling.layer1')}
        help={t('cases.sampling.layer1Help')}
        testId="layer-1"
      >
        <Choice
          legend={t('cases.sampling.sourceKind')}
          tip="source"
          value={plan.source.kind}
          disabled={locked}
          options={(['frame', 'registry', 'field', 'combined'] as const).map((k) => ({
            value: k,
            label: t(`cases.sampling.sources.${k}`),
            hint: t(`cases.sampling.sourceHints.${k}`),
          }))}
          onChange={(kind) =>
            setSource({
              kind,
              ...(kind === 'field' ? { frameAvailable: false } : { frameAvailable: true }),
            })
          }
        />
        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-1 text-sm">
            <span className="flex items-center">
              <label htmlFor="sp-unit" className="font-medium text-slate-700">
                {t('cases.sampling.unit')}
              </label>
              <InfoTip id="unit" term={t('cases.sampling.unit')} />
            </span>
            <input
              id="sp-unit"
              className={inputCls}
              value={plan.source.unit}
              placeholder={t('cases.sampling.unitPlaceholder')}
              disabled={locked}
              onChange={(e) => setSource({ unit: e.target.value })}
            />
          </div>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-medium text-slate-700">{t('cases.sampling.description')}</span>
            <textarea
              className={inputCls}
              rows={2}
              value={plan.source.description}
              disabled={locked}
              onChange={(e) => setSource({ description: e.target.value })}
            />
          </label>
        </div>
        <div className="grid gap-4 rounded-lg bg-slate-50 p-3 md:grid-cols-2">
          <div className="flex flex-col gap-2">
            <YesNo
              label={t('cases.sampling.populationKnown')}
              tip="populationKnown"
              value={plan.source.populationKnown}
              disabled={locked}
              onChange={(populationKnown) => setSource({ populationKnown })}
            />
            {plan.source.populationKnown ? (
              <Num
                label={t('cases.sampling.populationSize')}
                tip="populationKnown"
                value={plan.source.populationSize}
                step="1"
                min={1}
                disabled={locked}
                onChange={(n) => setSource({ populationSize: n ? Math.round(n) : null })}
              />
            ) : null}
          </div>
          <YesNo
            label={t('cases.sampling.frameAvailable')}
            tip="frameAvailable"
            value={plan.source.frameAvailable}
            disabled={locked || plan.source.kind === 'field'}
            onChange={(frameAvailable) => setSource({ frameAvailable })}
          />
          <FoldedHelp className="md:col-span-2">{t('cases.sampling.decision1')}</FoldedHelp>
        </div>
        {usesFrame ? (
          <div className="flex flex-col gap-3" data-testid="frame">
            <h3 className="font-semibold">
              {t('cases.sampling.frame')} ·{' '}
              <span data-testid="frame-units">
                {t('cases.sampling.frameUnits', { count: d.frame.units })}
              </span>
            </h3>
            {d.frame.sources.length ? (
              <ul className="text-sm text-slate-700">
                {d.frame.sources.map((s) => (
                  <li key={s.label}>
                    {s.label || t('cases.sampling.unnamedSource')}:{' '}
                    {t('cases.sampling.frameUnits', { count: s.units })}
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" aria-haspopup="dialog" onClick={() => setImporting(true)}>
                {locked ? t('cases.sampling.addAfter') : t('cases.import.title')}
              </Button>
              {locked ? (
                <InfoTip
                  id="add-after"
                  term={t('cases.sampling.addAfter')}
                  text={t('cases.sampling.addAfterHelp')}
                  align="start"
                />
              ) : null}
              {d.frame.units && !locked ? (
                <button
                  type="button"
                  className={smallBtn}
                  onClick={async () =>
                    (await confirm({ message: t('cases.sampling.confirmClear'), danger: true })) &&
                    clear.mutate()
                  }
                >
                  {t('cases.sampling.clearFrame')}
                </button>
              ) : null}
            </div>
            {importing ? (
              <Drawer
                wide
                title={locked ? t('cases.sampling.addAfter') : t('cases.import.title')}
                onClose={closeImport}
                footer={<div ref={setImportFooter} className="flex flex-wrap justify-end gap-2" />}
              >
                <div className="flex flex-col gap-4">
                  <label className="flex max-w-md flex-col gap-1 text-sm">
                    <span className="font-medium text-slate-700">
                      {t('cases.sampling.sourceLabel')}
                    </span>
                    <input
                      className={inputCls}
                      value={sourceLabel}
                      placeholder={t('cases.sampling.sourceLabelPlaceholder')}
                      onChange={(e) => setSourceLabel(e.target.value)}
                    />
                  </label>
                  <ImportTab
                    inPanel
                    footer={importFooter}
                    projectId={projectId}
                    target="frame"
                    sourceLabel={sourceLabel}
                    onBusy={setImportBusy}
                    onDone={() => {
                      setImportBusy(false);
                      setImporting(false);
                    }}
                  />
                </div>
              </Drawer>
            ) : null}
          </div>
        ) : null}
      </Layer>

      {/* Layer 2 */}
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
                      quotas: plan.quotas.map((x, j) =>
                        j === i ? { ...x, name: e.target.value } : x,
                      ),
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
                      quotas: plan.quotas.map((x, j) =>
                        j === i ? { ...x, when: e.target.value } : x,
                      ),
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
                  quotas: [
                    ...plan.quotas,
                    { name: `C${plan.quotas.length + 1}`, when: '', target: 0 },
                  ],
                })
              }
            >
              {t('cases.sampling.addQuota')}
            </button>
          </div>
        </div>
      </Layer>

      {/* Layer 3 */}
      <Layer
        title={t('cases.sampling.layer3')}
        help={t('cases.sampling.layer3Help')}
        testId="layer-3"
      >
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
              className={
                census ? 'hidden' : 'min-w-0 rounded-lg border border-slate-200 bg-white p-4'
              }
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
                    onChange={(n) =>
                      n && setSize({ confidence: Math.min(0.999, Math.max(0.5, n)) })
                    }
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
        {/* Applies to units loaded or selected from now on, so it stays editable. */}
        <CrossChecks
          value={plan.crossChecks}
          fields={[...new Set([...d.fields, ...(sampleFields.data ?? []).map((f) => f.name)])]}
          onChange={(crossChecks) => set({ crossChecks })}
        />
        {d.frame.crossChecked ? (
          <p className="text-sm" data-testid="cross-checked">
            {t('cases.sampling.cross.excluded', { count: d.frame.crossChecked })}
          </p>
        ) : null}
        {usesFrame ? (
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
        ) : null}

        <div
          className="flex flex-col gap-2 border-t border-slate-200 pt-4"
          data-testid="substitution"
        >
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
                    .filter(
                      (k) => DISPOSITIONS[k as keyof typeof DISPOSITIONS].group !== 'interview',
                    )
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

        <div
          id="sp-checks"
          className="flex scroll-mt-20 flex-col gap-2 border-t border-slate-200 pt-4"
        >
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

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={() => save.mutate(plan)}
            disabled={save.isPending}
          >
            {t('cases.sampling.save')}
          </Button>
          {!locked && usesFrame ? (
            <Button
              type="button"
              variant="secondary"
              onClick={() => runPreview.mutate(plan)}
              disabled={runPreview.isPending}
            >
              {t('cases.sampling.preview')}
            </Button>
          ) : null}
          {!locked && usesFrame ? (
            <Button
              type="button"
              disabled={select.isPending || checks.some((c) => c.severity === 'error')}
              onClick={async () =>
                (await confirm({ message: t('cases.sampling.confirmSelect') })) &&
                select.mutate(plan)
              }
            >
              {t('cases.sampling.select')}
            </Button>
          ) : null}
          <p role="status" className="text-sm text-emerald-ink-800">
            {message}
          </p>
        </div>
        <ErrorText>{error}</ErrorText>

        {preview ? (
          <div
            className="flex flex-col gap-2 rounded-lg bg-slate-50 p-3 text-sm"
            data-testid="preview"
          >
            <h3 className="font-semibold">
              {t('cases.sampling.previewTitle', { seed: d.seed ?? '' })}
            </h3>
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
        ) : null}
      </Layer>

      {/* Cases */}
      <Layer title={t('cases.sampling.layer4')} help="" testId="layer-4">
        {locked && d.selectedAt ? (
          <p className="text-sm" data-testid="selected-on">
            {t('cases.sampling.selectedOn', { date: dateTime(d.selectedAt), seed: d.seed ?? '' })}
          </p>
        ) : null}
        <div>
          <h3 className="mb-1 text-sm font-medium">{t('cases.sampling.rolesTitle')}</h3>
          <ul className="flex flex-wrap gap-3 text-sm" data-testid="roles">
            {Object.entries(d.cases).map(([role, n]) => (
              <li key={role} className="rounded-md bg-slate-100 px-2 py-0.5" data-role={role}>
                {t(`cases.sampling.roles.${role}`, { defaultValue: role })}: <strong>{n}</strong>
              </li>
            ))}
          </ul>
        </div>
        {locked ? <ReleaseForm projectId={projectId} data={d} onDone={refresh} /> : null}
        {locked &&
        probability &&
        ['srs', 'systematic', 'stratified'].includes(plan.design.method) ? (
          <BatchForm projectId={projectId} data={d} onDone={refresh} />
        ) : null}
        {!usesFrame || (plan.design.family !== 'probability' && plan.source.kind === 'field') ? (
          <FieldForm projectId={projectId} onDone={refresh} />
        ) : null}
      </Layer>
    </div>
  );
}

const STEPS = ['layer1', 'layer2', 'layer3', 'layer4'] as const;

/**
 * A sticky index of the layers, with the state of the checks always in view (H29): what
 * blocks the selection is visible without scrolling to the end of the page. Always one line
 * (R10): the four steps on a wide screen; below 1024 px "Step 2 of 4 · Design ▾", which opens
 * the list to jump to another step. Sticky in the flow, so it keeps its own height and the
 * layers' `scroll-mt` keeps a jumped-to title out from under it.
 */
function StepIndex({ checks }: { checks: PlanCheck[] }) {
  const { t } = useTranslation();
  const errors = checks.filter((c) => c.severity === 'error').length;
  const warnings = checks.filter((c) => c.severity === 'warning').length;
  const tone = errors ? sevCls.error : warnings ? sevCls.warning : sevCls.info;
  const nav = useRef<HTMLElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const listId = useId();
  const [open, setOpen] = useState(false);
  // The step being read: the last layer whose top has passed under the index.
  const [current, setCurrent] = useState(0);
  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      // A jump to a step leaves its title `scroll-mt-20` (80 px) from the top: still "passed".
      const below = Math.max((nav.current?.getBoundingClientRect().bottom ?? 0) + 16, 96);
      // At the end of the page a short last layer never reaches the top: the last one in view.
      const end =
        window.scrollY > 0 &&
        window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
      let at = 0;
      STEPS.forEach((_, i) => {
        const layer = document.getElementById(`layer-${i + 1}`);
        const top = layer?.getBoundingClientRect().top;
        if (top !== undefined && top <= (end ? window.innerHeight - 48 : below)) at = i;
      });
      setCurrent(at);
    };
    const later = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener('scroll', later, { passive: true, capture: true });
    window.addEventListener('resize', later);
    // Layers grow and shrink without a scroll (help unfolded, a row added): measured again.
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(later);
    resized?.observe(document.body);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener('scroll', later, { capture: true });
      window.removeEventListener('resize', later);
      resized?.disconnect();
    };
  }, []);
  // The open list closes with Escape or a press outside it (not when the window turns).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onDown = (e: PointerEvent) => {
      if (!menu.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('pointerdown', onDown);
    };
  }, [open]);
  const sev = errors ? 'error' : warnings ? 'warning' : 'info';
  const summary =
    (errors
      ? t('cases.sampling.summary.errors', { count: errors })
      : t('cases.sampling.summary.ok')) +
    (warnings ? ` · ${t('cases.sampling.summary.warnings', { count: warnings })}` : '');
  return (
    <nav
      ref={nav}
      aria-label={t('cases.sampling.index')}
      className="sticky top-0 z-20 -mx-1 flex min-w-0 items-center gap-2 rounded-lg border border-slate-200 bg-white/95 px-2 py-1 text-sm shadow-sm backdrop-blur"
      data-testid="sampling-index"
    >
      <ol className="hidden min-w-0 flex-wrap gap-y-1 lg:flex">
        {STEPS.map((k, i) => (
          <li key={k}>
            <a
              href={`#layer-${i + 1}`}
              className="inline-block whitespace-nowrap rounded-md px-1 py-1 font-medium text-indigo-ink-700 hover:bg-indigo-50"
            >
              {t(`cases.sampling.${k}`)}
            </a>
          </li>
        ))}
      </ol>
      <div ref={menu} className="relative min-w-0 lg:hidden">
        <button
          type="button"
          className="inline-flex min-h-10 max-w-full items-center gap-1 rounded-md px-1.5 font-medium text-indigo-ink-700 hover:bg-indigo-50 pointer-coarse:min-h-11"
          aria-expanded={open}
          aria-controls={listId}
          onClick={() => setOpen((o) => !o)}
          data-testid="sampling-step"
        >
          <span className="truncate">
            {t('cases.sampling.stepOf', { n: current + 1, total: STEPS.length })} ·{' '}
            {t(`cases.sampling.stepShort.${must(STEPS[current], `sampling step ${current}`)}`)}
          </span>
          <span aria-hidden className="text-xs">
            ▾
          </span>
        </button>
        <ol
          id={listId}
          hidden={!open}
          className="absolute left-0 top-full z-30 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-lg border border-slate-200 bg-white p-1 shadow-lg"
        >
          {STEPS.map((k, i) => (
            <li key={k}>
              <a
                href={`#layer-${i + 1}`}
                aria-current={i === current ? 'step' : undefined}
                className="flex min-h-11 items-center rounded-md px-3 font-medium text-indigo-ink-700 hover:bg-indigo-50 aria-[current=step]:bg-indigo-50"
                onClick={() => setOpen(false)}
              >
                {t(`cases.sampling.${k}`)}
              </a>
            </li>
          ))}
        </ol>
      </div>
      <a
        href="#sp-checks"
        className={`ml-auto inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md border px-2 py-1 ${tone}`}
        data-testid="checks-summary"
        data-errors={errors}
        data-warnings={warnings}
      >
        <span aria-hidden className="font-bold">
          {sevIcon[sev]}
        </span>
        {/* On a phone only the sign and the number; the words stay for screen readers. */}
        <span className="sr-only sm:not-sr-only">{summary}</span>
        {errors || warnings ? (
          <span aria-hidden className="tabular-nums sm:hidden">
            {errors || warnings}
          </span>
        ) : null}
        <span className="sr-only">{t('cases.sampling.summary.see')}</span>
      </a>
    </nav>
  );
}
