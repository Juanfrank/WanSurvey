import { useTranslation } from 'react-i18next';
import { type DraftApi } from '../useDraft.js';
import { localiseDiagnostic } from '../../i18n-messages.js';
import { rulePlace, textPlace } from '../rulePlace.js';

/**
 * The checks' errors and warnings for the selected item, above its fields, so a warning such as a
 * text variable that may come blank is seen where it is fixed. Not a live region: it changes as
 * one types. A problem in a rule says which rule, with a button that opens it.
 */
export function ItemProblems({
  diagnostics,
  node,
  onGoToRule,
}: {
  diagnostics: DraftApi['diagnostics'];
  /** The item, to number its rules as its editor does. */
  node?: object | null;
  onGoToRule?(field: string): void;
}) {
  const { t } = useTranslation();
  if (!diagnostics.length) return null;
  const errors = diagnostics.some((x) => x.severity === 'error');
  return (
    <section
      aria-label={t('designer.itemProblems')}
      data-testid="item-problems"
      className={`mb-4 rounded-lg border px-3 py-2 text-sm ${
        errors ? 'border-red-200 bg-red-50' : 'border-amber-200 bg-amber-50'
      }`}
    >
      <h3 className="mb-1 font-semibold text-slate-800">{t('designer.itemProblems')}</h3>
      <ul className="flex flex-col gap-0.5">
        {diagnostics.map((x, i) => {
          const place = rulePlace(t, x.field, node);
          // A text's problem says which text ("Missing translation: en (in option 2)").
          const text = place ? null : textPlace(t, x.field);
          return (
            <li
              key={i}
              className={x.severity === 'error' ? 'text-red-ink-800' : 'text-amber-ink-900'}
            >
              <span aria-hidden>{x.severity === 'error' ? '✕ ' : '! '}</span>
              <span className="sr-only">
                {t(x.severity === 'error' ? 'designer.problemError' : 'designer.problemWarning')}
              </span>
              {localiseDiagnostic(t, x)}
              {text ? ` ${t('designer.rule.in', { place: text })}` : null}
              {place ? (
                <>
                  {' '}
                  {t('designer.rule.in', { place })}
                  {onGoToRule && x.field ? (
                    <>
                      {' '}
                      <button
                        type="button"
                        className="touch-link font-medium text-indigo-ink-700 underline"
                        onClick={() => onGoToRule(x.field ?? '')}
                        data-testid="go-to-rule"
                      >
                        {t('designer.rule.goTo', { place })}
                      </button>
                    </>
                  ) : null}
                </>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
