import { useTranslation } from 'react-i18next';
import { Button } from '../../routes/ui.js';
import { smallBtn } from '../../ui/fields.js';
import type { CallOutcome } from '@wansurvey/schema';

/**
 * Save (or start the interview), skip the case, and why saving is not possible yet. `armed`: an
 * outcome that closes the case was saved once; the button now confirms it, in red, and says so.
 */
export function SaveRow({
  outcome,
  armed = false,
  canSave,
  interrupted,
  skip,
  callbackProblem,
  exitMissing,
  needsQuestionnaire,
}: {
  outcome: CallOutcome | null;
  armed?: boolean;
  canSave: boolean;
  interrupted: boolean;
  skip: () => void | Promise<void>;
  callbackProblem: 'none' | 'past' | 'hours' | null;
  exitMissing: boolean;
  /** An answered call with no questionnaire chosen or served. */
  needsQuestionnaire: boolean;
}) {
  const { t } = useTranslation();
  const key = (
    <kbd className="ml-1 text-xs opacity-80 [@media(hover:none)]:hidden pointer-coarse:hidden">
      {t('cati.saveKey')}
    </kbd>
  );
  return (
    <div className="flex flex-wrap items-center gap-2">
      {armed && outcome ? (
        <p role="alert" className="w-full font-medium text-red-ink-800" data-testid="closes-case">
          {t('cati.closesCase', { outcome: t(`cati.outcomes.${outcome}`) })}
        </p>
      ) : null}
      {armed ? (
        <button
          type="submit"
          disabled={!canSave}
          aria-keyshortcuts="Control+Enter"
          className="rounded-md border border-red-700 bg-red-700 px-4 py-2 text-sm font-semibold text-on-fill hover:border-red-800 hover:bg-red-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          {t('cati.confirmClose')} {key}
        </button>
      ) : (
        <Button
          type="submit"
          disabled={!canSave}
          aria-keyshortcuts="Control+Enter"
          aria-describedby="save-why"
        >
          {outcome === 'answered' ? t('cati.start') : t('cati.save')} {key}
        </Button>
      )}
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
