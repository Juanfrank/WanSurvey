import { useTranslation } from 'react-i18next';
import { CrossChecks } from '../CrossChecks.js';
import { useSampleFields } from '../hooks.js';
import type { Plan, Sampling } from './types.js';

/** The cross-case checks of the plan, and how many units they left out of the frame. */
export function CrossChecksSection({
  projectId,
  plan,
  d,
  set,
}: {
  projectId: string;
  plan: Plan;
  d: Sampling;
  set: (patch: Partial<Plan>) => void;
}) {
  const { t } = useTranslation();
  const sampleFields = useSampleFields(projectId);
  return (
    <>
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
    </>
  );
}
