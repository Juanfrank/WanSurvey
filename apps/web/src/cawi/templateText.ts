/** Who runs the survey, for `{{project.name}}` and `{{org.name}}`. */
export interface Senders {
  project: string;
  org: string;
}

/** A placeholder and, for a sample field, the text used when the case has none (`|…`). */
const PLACEHOLDER = /\{\{\s*([a-zA-Z_][\w.]*)\s*(?:\|([^{}]*))?\}\}/g;

const blank = (v: unknown) => v === null || v === undefined || String(v).trim() === '';

/**
 * Fills an e-mail's subject or text the way the server does (`apps/api/src/cawi/templates.ts`),
 * for the preview; the links are shown masked.
 */
export function fillTemplate(text: string, sample: Record<string, unknown>, senders: Senders) {
  return text.replace(PLACEHOLDER, (_m, name: string, fallback: string | undefined) => {
    if (name === 'link') return 'https://…/s/••••••';
    if (name === 'unsubscribe') return 'https://…/u/••••••';
    if (name === 'project.name') return senders.project;
    if (name === 'org.name') return senders.org;
    if (name.startsWith('case.')) {
      const v = sample[name.slice(5)];
      return blank(v) ? (fallback?.trim() ?? '') : String(v);
    }
    return '';
  });
}

/** The sample fields the wording uses without a fallback that this case has no value for. */
export function emptyFieldsIn(text: string, sample: Record<string, unknown>): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(PLACEHOLDER)) {
    const name = m[1] ?? '';
    if (name.startsWith('case.') && m[2] === undefined && blank(sample[name.slice(5)]))
      out.add(name.slice(5));
  }
  return [...out];
}
