import type { FieldChange } from '@wansurvey/logic';
import type { TFunction } from 'i18next';

/** `options[3]` → name and key; `label` → name alone. */
const SEGMENT = /^([A-Za-z_$][\w$]*)(?:\[([^\]]*)\])?$/;

/**
 * A compared field in words: `options[3].label (en)` → "Opción 3 · etiqueta · inglés". Each step
 * of the path is named from `designer.compare.paths` (a list entry with its number or code, a
 * field by its name) and a step with no name there is shown as it is, so a new field still reads.
 */
export function compareFieldLabel(t: TFunction, c: FieldChange, language: string): string {
  const parts = c.field
    .split('.')
    .filter(Boolean)
    .map((step) => {
      const m = SEGMENT.exec(step);
      if (!m) return step;
      const [, name = step, key] = m;
      return key === undefined
        ? t(`designer.compare.paths.fields.${name}`, { defaultValue: name })
        : t(`designer.compare.paths.lists.${name}`, { n: key, defaultValue: `${name} ${key}` });
    });
  if (c.kind === 'text') parts.push(languageName(c.lang, language));
  const text = parts.join(' · ');
  return text.charAt(0).toLocaleUpperCase(language) + text.slice(1);
}

/** A language tag by its name in the interface language (`en` → "inglés"). */
function languageName(tag: string, language: string): string {
  try {
    return new Intl.DisplayNames([language], { type: 'language' }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}
