/** Characters read past the limit, so that what straddles it is still recognised. */
const SCRUB_MARGIN = 64;

/**
 * Takes the personal and secret data out of a text that is going to leave the system: addresses,
 * numbers a person could be reached by, credentials in URLs and `key=value` pairs, query strings,
 * and the values that database errors quote. Identifiers (UUIDs, dates, names of objects) stay, since
 * they say where the error was. Best effort: free text cannot be guaranteed clean, so messages are
 * also cut short.
 */
export function scrub(text: string, max = 2000): string {
  // Cut before cleaning: some of the rules below backtrack, and their cost grows faster than the
  // text; only what is kept is cleaned. The margin lets a number or a quoted value cut at the
  // limit still be recognised, and is cut off again at the end.
  const long = text.length > max;
  const input = long ? text.slice(0, max + SCRUB_MARGIN) : text;
  // What must survive the number rule goes away for a moment.
  const keep: string[] = [];
  const hold = (m: string) => `\uE000${keep.push(m) - 1}\uE001`;
  let out = input
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, hold)
    .replace(
      /\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?/g,
      hold,
    )
    // user:password@ in a URL
    .replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^\s/@]+@/gi, '$1[redacted]@')
    // password=…, token: …, Authorization: Bearer …
    .replace(
      /\b(password|passwd|pwd|secret|token|api[-_]?key|key|authorization|cookie|sig|signature)(["']?\s*[:=]\s*["']?)(?:Bearer\s+)?[^\s;,"']+/gi,
      '$1$2[redacted]',
    )
    .replace(/\bBearer\s+[A-Za-z0-9._~+/-]+=*/g, 'Bearer [redacted]')
    // the query string of a URL or path
    .replace(/(\/[\w./-]*)\?[^\s"')]*/g, '$1?[query]')
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, '[email]')
    // The value a database error quotes: 'Juan Pérez', (a@b.org), not the name of an object.
    .replace(/'([^']*)'/g, (m, v: string) =>
      /^[\w.[\]$-]{1,64}$/.test(v) && !/^\d{5,}$/.test(v) ? m : "'[value]'",
    )
    .replace(/(duplicate key value is )\([^)]*\)/gi, '$1([value])')
    // 7 or more digits, with the separators of a phone number or an identity card
    .replace(/\+?\d[\d\s().-]{5,}\d/g, (m) => (m.replace(/\D/g, '').length >= 7 ? '[number]' : m));
  // The text itself may hold the same marks: a number nothing was held under stays as it is.
  out = out.replace(/\uE000(\d+)\uE001/g, (m, i: string) => keep[Number(i)] ?? m);
  return long || out.length > max ? `${out.slice(0, max)}…` : out;
}
