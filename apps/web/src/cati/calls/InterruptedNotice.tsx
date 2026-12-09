import { useNavigate } from '@tanstack/react-router';
import { exitReasonLabel } from '@wansurvey/schema';
import { useTranslation } from 'react-i18next';
import { Button } from '../../routes/ui.js';
import { controlCls } from '../../ui/fields.js';
import type { Served } from './types.js';

/** An answered call whose interview stopped early: continue it, or end the call with an outcome. */
export function InterruptedNotice({
  projectId,
  interviewId,
  earlyExit,
  exitReason,
  setExitReason,
}: {
  projectId: string;
  interviewId: string | null | undefined;
  earlyExit: Served['earlyExit'];
  exitReason: string;
  setExitReason: (v: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  return (
    <div className="flex flex-col items-start gap-2 rounded-md bg-amber-50 p-3 text-sm">
      <p>{t('cati.interrupted')}</p>
      {interviewId ? (
        <Button
          type="button"
          onClick={() =>
            void navigate({
              to: '/projects/$projectId/interviews/$interviewId',
              params: { projectId, interviewId: interviewId },
            })
          }
        >
          {t('cati.continue')}
        </Button>
      ) : null}
      <p>{t('cati.interruptedOutcome')}</p>
      {earlyExit.reasons.length ? (
        <label className="flex flex-col gap-1">
          <span className="font-medium">
            {t('cati.exitReason')}
            {earlyExit.required ? ' *' : ''}
          </span>
          <select
            className={controlCls}
            value={exitReason}
            required={earlyExit.required}
            onChange={(e) => setExitReason(e.target.value)}
            data-testid="exit-reason"
          >
            <option value="">{t('cati.exitReasonPick')}</option>
            {earlyExit.reasons.map((r) => (
              <option key={r.code} value={r.code}>
                {exitReasonLabel(r, i18n.resolvedLanguage ?? 'es')}
              </option>
            ))}
          </select>
        </label>
      ) : null}
    </div>
  );
}
