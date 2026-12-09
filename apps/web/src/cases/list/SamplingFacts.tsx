import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api.js';
import { useNote } from '../../i18n-messages.js';
import { controlCls, smallBtn } from '../../ui/fields.js';
import { Button } from '../../routes/ui.js';
import { locale } from '../../format.js';
import { useSaveMutation } from '../../queries.js';
import type { CaseDetail } from './types.js';

/** Where the case comes from in the sample (S1), and its substitute by the plan's rule. */
export function SamplingFacts({
  projectId,
  caseId,
  c,
  onDone,
}: {
  projectId: string;
  caseId: string;
  c: CaseDetail;
  onDone(): Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const [reason, setReason] = useState('');
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useNote();
  const substitute = useSaveMutation({
    mutationFn: () =>
      api(`/projects/${projectId}/sampling/cases/${caseId}/substitute`, {
        method: 'POST',
        body: { reason: reason.trim() },
      }),
    onSuccess: async () => {
      setAsking(false);
      setNote({ key: 'cases.sampling.substituted' });
      await onDone();
    },
    setNote: setNote,
  });
  const n = (x: number | null | undefined, digits: number) =>
    x == null ? '—' : x.toLocaleString(locale(i18n.language), { maximumFractionDigits: digits });
  return (
    <section aria-labelledby="cd-sampling" data-testid="case-sampling">
      <h3 id="cd-sampling" className="mb-1 font-semibold">
        {t('cases.sampling.role')}
      </h3>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
        <dt className="text-slate-600">{t('cases.sampling.role')}</dt>
        <dd data-role={c.selectionRole}>
          {t(`cases.sampling.roleOne.${c.selectionRole}`, { defaultValue: c.selectionRole ?? '' })}
        </dd>
        <dt className="text-slate-600">{t('cases.sampling.inclusion')}</dt>
        <dd>{n(c.inclusionProb, 6)}</dd>
        <dt className="text-slate-600">{t('cases.sampling.weight')}</dt>
        <dd>{n(c.baseWeight, 3)}</dd>
        {c.substitutes ? (
          <>
            <dt className="text-slate-600">{t('cases.sampling.substituteFor')}</dt>
            <dd className="font-mono">{c.substitutes.externalId}</dd>
          </>
        ) : null}
        {c.substitutedBy ? (
          <>
            <dt className="text-slate-600">{t('cases.sampling.substitutedBy')}</dt>
            <dd className="font-mono" data-testid="substituted-by">
              {c.substitutedBy.externalId}
            </dd>
          </>
        ) : null}
      </dl>
      {c.canSubstitute ? (
        asking ? (
          <form
            className="mt-2 flex flex-wrap items-end gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (reason.trim()) substitute.mutate();
            }}
          >
            <label className="flex flex-col gap-1">
              <span className="font-medium">{t('cases.sampling.substituteReason')}</span>
              <input
                className={`${controlCls} w-72`}
                value={reason}
                maxLength={500}
                onChange={(e) => setReason(e.target.value)}
              />
            </label>
            <Button type="submit" size="sm" disabled={!reason.trim() || substitute.isPending}>
              {t('cases.sampling.substituteGo')}
            </Button>
          </form>
        ) : (
          <button type="button" className={`${smallBtn} mt-2`} onClick={() => setAsking(true)}>
            {t('cases.sampling.substitute')}
          </button>
        )
      ) : null}
      <p role="status" aria-live="polite" className="empty:hidden">
        {note}
      </p>
    </section>
  );
}
