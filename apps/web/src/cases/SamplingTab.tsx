import './sampling-i18n.js';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { planChecks, planSizes } from '@wansurvey/logic';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQuestionnaireScope, useScoped } from './scope.js';
import { api } from '../api.js';
import { FoldedHelp } from '../ui/fields.js';
import { useNote } from '../i18n-messages.js';
import { ErrorText } from '../routes/ui.js';
import { Layer } from './samplingControls.js';
import { useSaveMutation } from '../queries.js';
import { CasesLayer } from './sampling/CasesLayer.js';
import { ChecksList } from './sampling/ChecksList.js';
import { CrossChecksSection } from './sampling/CrossChecksSection.js';
import { DesignLayer } from './sampling/DesignLayer.js';
import { EligibilityFields } from './sampling/EligibilityFields.js';
import { FrameSummary } from './sampling/FrameSummary.js';
import { PlanActions } from './sampling/PlanActions.js';
import { PreviewPanel } from './sampling/PreviewPanel.js';
import { SizeSection } from './sampling/SizeSection.js';
import { SourceLayer } from './sampling/SourceLayer.js';
import { StepIndex } from './sampling/StepIndex.js';
import { SubstitutionEditor } from './sampling/SubstitutionEditor.js';
import type { Plan, Preview, Sampling } from './sampling/types.js';

export type { Sampling };

/**
 * The sampling selector (S1): layer 1 the source of the units (and the frame), layer 2 the
 * selection design (and control quotas), layer 3 the size, eligibility, checks and preview;
 * then the selection makes the cases, with reserves and substitutes by rule.
 */
export function SamplingTab({ projectId }: { projectId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const scoped = useScoped();
  const questionnaire = useQuestionnaireScope();
  const data = useQuery({
    queryKey: ['sampling', projectId, questionnaire],
    queryFn: () => api<Sampling>(scoped(`/projects/${projectId}/sampling`)),
  });
  const [plan, setPlan] = useState<Plan | null>(null);
  const [message, setMessage] = useNote();
  const [error, setError] = useNote();
  const [preview, setPreview] = useState<Preview | null>(null);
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
  const usesFrame = plan.source.kind !== 'field' && plan.source.frameAvailable;

  return (
    <div className="flex flex-col gap-6" data-testid="sampling">
      <FoldedHelp className="text-sm">{t('cases.sampling.intro')}</FoldedHelp>
      <StepIndex checks={checks} />

      <SourceLayer
        projectId={projectId}
        plan={plan}
        d={d}
        locked={locked}
        usesFrame={usesFrame}
        setSource={setSource}
        onClear={() => clear.mutate()}
      />

      <DesignLayer plan={plan} d={d} locked={locked} set={set} setDesign={setDesign} />

      {/* Layer 3 */}
      <Layer
        title={t('cases.sampling.layer3')}
        help={t('cases.sampling.layer3Help')}
        testId="layer-3"
      >
        <SizeSection plan={plan} locked={locked} sizes={sizes} setSize={setSize} />
        <EligibilityFields plan={plan} locked={locked} set={set} />
        <CrossChecksSection projectId={projectId} plan={plan} d={d} set={set} />
        {usesFrame ? <FrameSummary d={d} /> : null}
        <SubstitutionEditor plan={plan} set={set} />
        <ChecksList checks={checks} />
        <PlanActions
          plan={plan}
          locked={locked}
          usesFrame={usesFrame}
          checks={checks}
          message={message}
          save={save}
          runPreview={runPreview}
          select={select}
        />
        <ErrorText>{error}</ErrorText>
        {preview ? <PreviewPanel preview={preview} seed={d.seed} /> : null}
      </Layer>

      <CasesLayer
        projectId={projectId}
        plan={plan}
        d={d}
        locked={locked}
        probability={probability}
        usesFrame={usesFrame}
        refresh={refresh}
      />
    </div>
  );
}
