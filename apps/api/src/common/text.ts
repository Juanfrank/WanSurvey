/** Removes underscores from both ends, in one pass (a regular expression for it can be quadratic). */
export function trimUnderscores(s: string): string {
  let start = 0;
  let end = s.length;
  while (start < end && s[start] === '_') start++;
  while (end > start && s[end - 1] === '_') end--;
  return s.slice(start, end);
}

/** The text before the first `[` (a variable's name without its roster position). */
export function beforeBracket(s: string): string {
  const i = s.indexOf('[');
  return i < 0 ? s : s.slice(0, i);
}

/** Lower-cases an id: SQL Server returns uppercase GUIDs, the rest of the code compares lowercase. */
export const low = (s: string) => s.toLowerCase();
export const lowOrNull = (s: string | null) => (s === null ? null : s.toLowerCase());

/** A form answer's key without its roster positions or section path: `a.b[2].c` is `c`. */
export const baseName = (key: string) => key.replace(/\[\d+\]/g, '').replace(/^.*\./s, '');

/** An e-mail address as kept: trimmed and lower-cased. */
export const trimLower = (e: string) => e.trim().toLowerCase();
