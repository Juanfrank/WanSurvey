/** Rows per INSERT by default, to stay under SQL Server's limit of 2100 parameters. */
const BATCH = 1000;

/** Splits a list into consecutive parts of at most `n` items. */
export function chunks<T>(xs: T[], n = BATCH): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}
