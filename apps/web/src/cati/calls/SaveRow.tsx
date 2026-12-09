import { useTranslation } from 'react-i18next';
import { Button } from '../../routes/ui.js';
import { smallBtn } from '../../ui/fields.js';
import type { CallOutcome } from '@wansurvey/schema';

/** Save (or start the interview), skip the case, and why saving is not possible yet. */
export function SaveRow({
  outcome,
  canSave,
  interrupted,
  skip,
  callbackProblem,
  exitMissing,
  needsQuestionnaire,
}: {
  outcome: CallOutcome | null;
  canSave: boolean;
  interrupted: boolean;
  skip: () => void | Promise<void>;
  callbackProblem: 'none' | 'past' | 'hours' | null;
  exitMissing: boolean;
  /** An answered call with no questionnaire chosen or served. */
  needsQuestionnaire: boolean;
}) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button
        type="submit"
        disabled={!canSave}
        aria-keyshortcuts="Control+Enter"
        aria-describedby="save-why"
      >
        {outcome === 'answered' ? t('cati.start') : t('cati.save')}{' '}
        <kbd className="ml-1 text-xs opacity-80 [@media(hover:none)]:hidden pointer-coarse:hidden">
          {t('cati.saveKey')}
        </kbd>
      </Button>
      {!interrupted ? (
        <button type="button" className={smallBtn} onClick={() => void skip()}>
          {t('cati.skip')}
        </button>
      ) : null}
      <span id="save-why" className="empty:hidden text-sm text-slate-600">
        {!outcome
          ? t('cati.why.outcome')
          : callbackProblem === 'none'
            ? t('cati.why.time')
            : callbackProblem
              ? t('cati.why.fixTime')
              : exitMissing
                ? t('cati.why.exit')
                : outcome === 'answered' && needsQuestionnaire
                  ? t('cati.why.questionnaire')
                  : ''}
      </span>
    </div>
  );
}
