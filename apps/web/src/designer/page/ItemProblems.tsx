import { useTranslation } from 'react-i18next';
import { type DraftApi } from '../useDraft.js';
import { localiseDiagnostic } from '../../i18n-messages.js';

/**
 * The checks' errors and warnings for the selected item, above its fields, so a warning such as a
 * text variable that may come blank is seen where it is fixed. Not a live region: it changes as
 * one types.
 */
export function ItemProblems({ diagnostics }: { diagnostics: DraftApi['diagnostics'] }) {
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
        {diagnostics.map((x, i) => (
          <li
            key={i}
            className={x.severity === 'error' ? 'text-red-ink-800' : 'text-amber-ink-900'}
          >
            <span aria-hidden>{x.severity === 'error' ? '✕ ' : '! '}</span>
            <span className="sr-only">
              {t(x.severity === 'error' ? 'designer.problemError' : 'designer.problemWarning')}
            </span>
            {localiseDiagnostic(t, x)}
          </li>
        ))}
      </ul>
    </section>
  );
}
