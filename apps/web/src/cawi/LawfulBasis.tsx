import { LAWFUL_BASES, type LawfulBasis } from '@wansurvey/schema';
import { useTranslation } from 'react-i18next';

/** What the chosen lawful basis means, under its select (nothing while none is chosen). */
export function BasisMeaning({ basis, id }: { basis: LawfulBasis | null; id?: string }) {
  const { t } = useTranslation();
  if (!basis) return null;
  return (
    <p id={id} className="max-w-prose text-xs text-slate-600" data-testid="basis-meaning">
      {t(`cawi.settings.basisMeaning.${basis}`)}
    </p>
  );
}

/** "Which one to choose?": the four bases, folded, beside the selects that ask for one. */
export function BasisGuide() {
  const { t } = useTranslation();
  return (
    <details className="group max-w-prose text-xs text-slate-600" data-testid="basis-guide">
      <summary className="cursor-pointer font-medium text-indigo-700 hover:underline">
        {t('cawi.settings.basisGuideTitle')}
      </summary>
      <div className="mt-2 flex flex-col gap-2">
        <p>{t('cawi.settings.basisGuideIntro')}</p>
        <dl className="flex flex-col gap-1.5">
          {LAWFUL_BASES.map((b) => (
            <div key={b}>
              <dt className="font-medium text-slate-800">{t(`cawi.settings.bases.${b}`)}</dt>
              <dd>{t(`cawi.settings.basisMeaning.${b}`)}</dd>
            </div>
          ))}
        </dl>
        <p>{t('cawi.settings.basisGuideHint')}</p>
        <p>{t('cawi.settings.basisGuideNotice')}</p>
      </div>
    </details>
  );
}
