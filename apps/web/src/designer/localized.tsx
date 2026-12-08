import type { LocalizedText } from '@wansurvey/schema';
import { createContext, useContext, useId, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Hint, inputCls } from '../ui/fields.js';
import { PipeField } from './PipeAssist.js';

/**
 * The questionnaire language being edited. Questionnaire texts are edited one language at a
 * time: Spanish by default, and any added language through the switcher.
 */
export const EditingLanguageContext = createContext<string | null>(null);

/** Of these languages, the one being edited (or all, outside the designer). */
export function useShownLanguages(languages: string[]): string[] {
  const lang = useContext(EditingLanguageContext);
  return lang && languages.includes(lang) ? [lang] : languages;
}

/** The questionnaire's default language: its texts are shown beside a translation. */
export const SourceLanguageContext = createContext<string | null>(null);

/**
 * While one other language is edited, the default language whose text is shown read-only
 * beside it (null when editing the default language, or all languages at once).
 */
export function useSourceLanguage(languages: string[]): string | null {
  const source = useContext(SourceLanguageContext);
  const shown = useShownLanguages(languages);
  return source && shown.length === 1 && shown[0] !== source && languages.includes(source)
    ? source
    : null;
}

/** One input per questionnaire language. Empty languages are dropped unless `keepEmpty`. */
export function LocalizedField({
  label,
  value,
  languages,
  onChange,
  multiline,
  placeholder,
  keepEmpty = true,
  hint,
}: {
  label: ReactNode;
  value: LocalizedText | undefined;
  languages: string[];
  onChange(v: LocalizedText | undefined): void;
  multiline?: boolean;
  /** Per-language placeholder, e.g. the inherited base text. */
  placeholder?: LocalizedText;
  keepEmpty?: boolean;
  hint?: ReactNode;
}) {
  const { t } = useTranslation();
  const id = useId();
  const set = (lang: string, text: string) => {
    const next: LocalizedText = { ...(value ?? {}) };
    if (text === '' && !keepEmpty) delete next[lang];
    else next[lang] = text;
    onChange(Object.keys(next).length ? next : undefined);
  };
  const shown = useShownLanguages(languages);
  const source = useSourceLanguage(languages);
  // Texts still missing in the other languages (the one shown is visibly empty anyway).
  const missing = keepEmpty
    ? languages.filter((l) => !shown.includes(l) && !(value?.[l] ?? '').trim())
    : [];
  return (
    <fieldset
      className="flex min-w-0 flex-col gap-1"
      aria-describedby={hint ? `${id}-hint` : undefined}
    >
      <legend className="text-sm font-medium text-slate-700">{label}</legend>
      <div className={`grid gap-2 ${shown.length > 1 ? 'sm:grid-cols-2' : ''}`}>
        {shown.map((lang) => {
          const props = {
            id: `${id}-${lang}`,
            className: inputCls,
            value: value?.[lang] ?? '',
            placeholder: placeholder?.[lang],
            'aria-label': `${typeof label === 'string' ? label : ''} (${lang})`,
            onChange: (e: { target: { value: string } }) => set(lang, e.target.value),
          };
          return (
            <div key={lang} className="flex min-w-0 items-start gap-1.5">
              <span
                className="mt-1.5 w-7 shrink-0 font-mono text-xs uppercase text-slate-500"
                aria-hidden
              >
                {lang}
              </span>
              <PipeField multiline={multiline} {...props} />
            </div>
          );
        })}
      </div>
      {source ? (
        <p
          className="ml-8 whitespace-pre-wrap rounded bg-slate-50 px-2 py-1 text-sm text-slate-700"
          data-testid="source-text"
        >
          <span className="font-mono text-xs uppercase text-slate-500">
            {t('designer.sourceText', { lang: source })}
          </span>{' '}
          {value?.[source]?.trim() || (
            <span className="italic text-slate-500">{t('designer.sourceEmpty')}</span>
          )}
        </p>
      ) : null}
      {hint ? <Hint id={`${id}-hint`}>{hint}</Hint> : null}
      {missing.length && shown[0] !== undefined && (value?.[shown[0]] ?? '').trim() ? (
        // A warning: never folded.
        <p className="text-xs text-slate-600">
          {t('designer.missingTranslation', { langs: missing.join(', ') })}
        </p>
      ) : null}
    </fieldset>
  );
}
