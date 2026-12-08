import type { LocalizedText } from './common.js';

/**
 * The one rule for choosing a translation: the language asked for, else the questionnaire's
 * default language, else the first translation there is. A translation that exists but is
 * empty counts as present (it is what the author wrote). `undefined` when there is no text at
 * all. The interview engine, exports, PDFs and the renderer all use this, so what a respondent
 * saw is what an export shows.
 */
export function pickText(
  text: LocalizedText | undefined,
  lang: string,
  defaultLang?: string,
): string | undefined {
  if (!text) return undefined;
  return (
    text[lang] ??
    (defaultLang === undefined ? undefined : text[defaultLang]) ??
    Object.values(text)[0]
  );
}
