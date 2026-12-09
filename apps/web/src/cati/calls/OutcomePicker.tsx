import type { CallOutcome } from '@wansurvey/schema';
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { groupOutcomes, outcomeKey } from '../calls-logic.js';
import { GROUP_CLS } from './helpers.js';

/** The outcomes of the call, in groups, each with its key (1–9, 0). */
export function OutcomePicker({
  choices,
  outcome,
  choose,
  outcomeRef,
}: {
  choices: CallOutcome[];
  outcome: CallOutcome | null;
  choose: (o: CallOutcome) => void;
  outcomeRef: RefObject<HTMLFieldSetElement | null>;
}) {
  const { t } = useTranslation();
  return (
    <fieldset ref={outcomeRef} className="flex flex-col gap-2" data-testid="outcomes">
      <legend className="mb-1 text-sm font-medium">{t('cati.outcome')}</legend>
      {groupOutcomes(choices).map((g) => (
        <div
          key={g.id}
          role="group"
          aria-labelledby={`outcomes-${g.id}`}
          data-group={g.id}
          className="flex flex-col gap-1"
        >
          <span
            id={`outcomes-${g.id}`}
            className={`text-xs font-semibold ${g.id === 'final' ? 'text-red-ink-800' : 'text-slate-600'}`}
          >
            {t(`cati.outcomeGroup.${g.id}`)}
          </span>
          <div
            className={
              g.id === 'reached' ? 'grid gap-1' : 'grid gap-1 sm:grid-cols-2 lg:grid-cols-4'
            }
          >
            {g.outcomes.map((o) => {
              const key = outcomeKey(choices.indexOf(o));
              return (
                <label
                  key={o}
                  // 48 px on a touch screen: the outcome is picked in a hurry (R8).
                  className={`flex items-center gap-2 rounded-md border px-2 py-1.5 text-sm pointer-coarse:min-h-12 ${GROUP_CLS[g.id]}`}
                >
                  <input
                    type="radio"
                    name="outcome"
                    value={o}
                    checked={outcome === o}
                    onChange={() => choose(o)}
                    aria-keyshortcuts={key ?? undefined}
                  />
                  {key ? (
                    <kbd className="w-4 text-xs text-slate-600 [@media(hover:none)]:hidden pointer-coarse:hidden">
                      {key}
                    </kbd>
                  ) : null}
                  {t(`cati.outcomes.${o}`)}
                </label>
              );
            })}
          </div>
        </div>
      ))}
    </fieldset>
  );
}
