/**
 * Reads a JSON column. On SQL Server, JSON is stored as `nvarchar(max)` text, written by this API
 * with `JSON.stringify`; SQL NULL reads as `null`, and a column that can hold NULL gives
 * `T | null`, so the caller has to say what a missing value means.
 *
 * `T` is the caller's statement of what the column holds. It is not checked here: most of these
 * reads are per row, on lists that can be long, and the text was written by this API from a
 * typed value. This is the one place where the untyped result of `JSON.parse` becomes a typed
 * value; where the content may come from an older version or from outside, parse it with its
 * zod schema instead, or read it as `unknown` and narrow it.
 */
export function readJson<T = unknown>(text: string): T;
export function readJson<T = unknown>(text: string | null): T | null;
export function readJson(text: string | null): unknown {
  return text === null ? null : (JSON.parse(text) as unknown);
}
