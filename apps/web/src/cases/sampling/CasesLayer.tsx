import { useTranslation } from 'react-i18next';
import { dateTime } from '../../format.js';
import { Layer } from '../samplingControls.js';
import { BatchForm, FieldForm, ReleaseForm } from '../samplingForms.js';
import { type Plan, type Sampling } from './types.js';

export function CasesLayer({
  projectId,
  plan,
  d,
  locked,
  probability,
  usesFrame,
  refresh,
}: {
  projectId: string;
  plan: Plan;
  d: Sampling;
  locked: boolean;
  probability: boolean;
  usesFrame: boolean;
  refresh: () => Promise<void>;
}) {
  const { t } = useTranslation();
  return (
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
      {locked && probability && ['srs', 'systematic', 'stratified'].includes(plan.design.method) ? (
        <BatchForm projectId={projectId} data={d} onDone={refresh} />
      ) : null}
      {!usesFrame || (plan.design.family !== 'probability' && plan.source.kind === 'field') ? (
        <FieldForm projectId={projectId} onDone={refresh} />
      ) : null}
    </Layer>
  );
}
