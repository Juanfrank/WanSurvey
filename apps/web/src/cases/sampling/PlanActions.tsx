import { useTranslation } from 'react-i18next';
import { type PlanCheck } from '@wansurvey/logic';
import { Button } from '../../routes/ui.js';
import { useConfirm } from '../../ui/confirm.js';
import { type Plan, type Mutate } from './types.js';

export function PlanActions({
  plan,
  locked,
  usesFrame,
  checks,
  message,
  save,
  runPreview,
  select,
}: {
  plan: Plan;
  locked: boolean;
  usesFrame: boolean;
  checks: PlanCheck[];
  message: string | null;
  save: Mutate;
  runPreview: Mutate;
  select: Mutate;
}) {
  const { t } = useTranslation();
  const confirm = useConfirm();
  return (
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
            (await confirm({ message: t('cases.sampling.confirmSelect') })) && select.mutate(plan)
          }
        >
          {t('cases.sampling.select')}
        </Button>
      ) : null}
      <p role="status" className="text-sm text-emerald-ink-800">
        {message}
      </p>
    </div>
  );
}
