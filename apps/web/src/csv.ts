/**
 * CSV files made in the browser (links of a wave, a crosstab), with the rule of the API's exports
 * (packages/exporters/src/csv.ts `safeCell`): text a spreadsheet would run as a formula (=, +, -,
 * @, tab or carriage return first) gets a leading apostrophe, so a value such as a case's external
 * id or a link's label can never act in the spreadsheet of whoever opens the file.
 */
export const safeCell = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);

/** One quoted cell; a number stays a number (-1.5 is not a formula). */
export const csvCell = (v: string | number | null | undefined): string => {
  if (v === null || v === undefined) return '""';
  const s = typeof v === 'number' ? String(v) : safeCell(v);
  return `"${s.replace(/"/g, '""')}"`;
};

/** Rows of cells as CSV text (quoted cells, `eol` between lines). */
export const toCsv = (rows: (string | number | null | undefined)[][], eol = '\n'): string =>
  rows.map((r) => r.map(csvCell).join(',')).join(eol);
