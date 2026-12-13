/**
 * The code proposed for a new project from its name: the initials of its words (numbers whole),
 * leaving out words such as "de" or "of"; a one-word name keeps the word. "Encuesta Nacional de
 * Hogares 2027" gives ENH2027, "Household Survey 2026" HS2026, "Ómnibus" OMNIBUS. A code the
 * organisation already has (compared without case, as the database does) gets -2, -3…
 */
const FILLERS = new Set([
  // Spanish and Portuguese
  'a',
  'al',
  'con',
  'da',
  'das',
  'de',
  'del',
  'do',
  'dos',
  'e',
  'el',
  'em',
  'en',
  'la',
  'las',
  'lo',
  'los',
  'o',
  'para',
  'por',
  'y',
  // English
  'an',
  'and',
  'for',
  'in',
  'of',
  'on',
  'the',
  'to',
]);

/** The longest a code can be (the API's limit). */
export const CODE_MAX = 32;

export function suggestCode(name: string, taken: ReadonlySet<string> = new Set()): string {
  const all = name
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
  // Only fillers ("De la"): they are kept rather than leave nothing.
  const kept = all.filter((w) => !FILLERS.has(w.toLowerCase()));
  const words = kept.length ? kept : all;
  const lettered = words.filter((w) => !/^\d+$/.test(w));
  const base = words
    .map((w) => (/^\d+$/.test(w) ? w : lettered.length === 1 ? w.slice(0, 8) : w.charAt(0)))
    .join('')
    .toUpperCase()
    // Room for a "-n" when it is taken.
    .slice(0, CODE_MAX - 3);
  if (!base) return '';
  const used = (c: string) => taken.has(c.toLowerCase());
  if (!used(base)) return base;
  for (let n = 2; n < 100; n++) if (!used(`${base}-${n}`)) return `${base}-${n}`;
  return base;
}
