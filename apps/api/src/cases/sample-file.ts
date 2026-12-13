import { parse as parseCsv } from 'csv-parse/sync';
import { readXlsx, type CellValue } from 'hucre/xlsx';

export interface ParsedFile {
  headers: string[];
  rows: string[][];
  /** Worksheet names, for XLSX files. */
  sheets?: string[];
  encoding?: 'utf-8' | 'windows-1252';
  delimiter?: string;
}

/**
 * Why a file cannot be read, said to the person who uploaded it: the cause (`reason`), and for a
 * CSV the line where it goes wrong and the delimiter and encoding it was read with, so a quote
 * left open or a file saved with another separator can be found and fixed. "The file could not be
 * read" alone left them guessing at a file that is a .csv.
 */
export type UnreadableReason =
  | 'quote_not_closed'
  | 'bad_quote'
  | 'line_too_long'
  | 'unreadable_csv'
  | 'unreadable_xlsx'
  | 'no_sheet'
  | 'too_large'
  | 'too_wide'
  | 'too_long'
  | 'empty'
  | 'not_a_table';

export class SampleFileError extends Error {
  constructor(
    message: string,
    readonly reason: UnreadableReason = 'unreadable_csv',
    readonly details: { line?: number; delimiter?: string; encoding?: string } = {},
  ) {
    super(message);
  }
}

/**
 * The line where a quote was opened and never closed: csv-parse names the line it stopped at,
 * the end of the file. A quote opens a field only at its start, and `""` inside is a quote.
 */
export function unclosedQuoteLine(text: string, delimiter: string): number | null {
  let line = 1;
  let open: number | null = null;
  let fieldStart = true;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (open !== null) {
      if (c === '"') {
        if (text[i + 1] === '"') i++;
        else {
          open = null;
          fieldStart = false;
        }
      } else if (c === '\n') line++;
      continue;
    }
    if (c === '"' && fieldStart) open = line;
    else if (c === '\n') {
      line++;
      fieldStart = true;
      continue;
    }
    fieldStart = c === delimiter || (c === '\r' && fieldStart);
  }
  return open;
}

const DELIMITERS = [',', ';', '\t', '|'];

/** The delimiter that splits the first line into the most fields (ignoring quoted text). */
export function sniffDelimiter(text: string): string {
  const firstLine = (text.split(/\r?\n/, 1)[0] ?? '').replace(/"[^"]*"/g, '');
  let best = ',';
  let bestCount = 0;
  for (const d of DELIMITERS) {
    const n = firstLine.split(d).length - 1;
    if (n > bestCount) {
      best = d;
      bestCount = n;
    }
  }
  return best;
}

/** UTF-8 when the bytes are valid UTF-8, otherwise Windows-1252 (Excel's "CSV" on Windows). */
function decode(buf: Buffer): { text: string; encoding: ParsedFile['encoding'] } {
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buf);
    return { text: text.replace(/^\uFEFF/, ''), encoding: 'utf-8' };
  } catch {
    return { text: new TextDecoder('windows-1252').decode(buf), encoding: 'windows-1252' };
  }
}

/** A cell as hucre reads it; a row can have holes where a cell is missing from the file. */
function cellText(v: CellValue | undefined): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v);
}

const trimRow = (r: string[]) => r.map((c) => c.trim());
const isBlank = (r: string[]) => r.every((c) => c === '');

/** Rows above the data a file may have (titles, notes, the header) on top of `maxRows`. */
const HEADER_ROWS = 20;
/**
 * Columns of a sample, in a workbook or a CSV: far more than any real one, far fewer than a
 * hostile 16,384 (XLSX) or a header line made of nothing but delimiters (CSV).
 */
export const MAX_COLUMNS = 500;
/** Cells of the file's box (rows × widest row): about 16 MB of slots at most. */
export const MAX_CELLS = 2_000_000;
/** Bytes a single part of the workbook may inflate to (the sheet's XML). */
export const MAX_XLSX_BYTES = 100 * 1024 * 1024;
/** Size of one CSV record (its fields, without the delimiters): 64 KB. */
export const MAX_CSV_RECORD_SIZE = 64 * 1024;

const tooLarge = () =>
  new SampleFileError(
    `The file is too large to read (at most ${MAX_COLUMNS} columns and ${MAX_CELLS.toLocaleString('en')} cells)`,
    'too_large',
  );
const tooWide = (width: number | string) =>
  new SampleFileError(`The file has ${width} columns; the limit is ${MAX_COLUMNS}`, 'too_wide');
const tooLong = (maxRows: number) =>
  new SampleFileError(
    `The file has more than ${maxRows} rows; the limit is ${maxRows}`,
    'too_long',
  );

/**
 * Reads a delimited file with the same bounds as a workbook: `maxRows` rows plus the rows
 * above the data, `MAX_COLUMNS` fields in any record and `MAX_CELLS` in the box (data rows ×
 * widest record). The checks run while parsing, so a small hostile file (a header of
 * thousands of delimiters over thousands of short lines) is refused before it is spread out
 * in memory, and a long one stops being read soon after the row limit.
 */
function parseDelimited(text: string, delimiter: string, maxRows: number): string[][] {
  const maxRecords = maxRows + HEADER_ROWS + 1;
  let records = 0;
  let filled = 0;
  let width = 0;
  try {
    return parseCsv(text, {
      delimiter,
      relax_column_count: true,
      skip_empty_lines: false,
      max_record_size: MAX_CSV_RECORD_SIZE,
      // Delimiters do not count towards csv-parse's record size, so the width is checked field
      // by field: a line of a million commas stops at its 501st field.
      cast: (value, ctx) => {
        if (ctx.index >= MAX_COLUMNS) throw tooWide(`more than ${MAX_COLUMNS}`);
        return value;
      },
      on_record: (record: string[]) => {
        records++;
        // Blank lines (or lines of bare delimiters, as spreadsheets export) after the data do
        // not count towards the rows, as below; but a file of mostly blank lines stops too.
        if (record.some((c) => c.trim() !== '')) filled++;
        if (filled > maxRecords || records > 2 * maxRecords) throw tooLong(maxRows);
        width = Math.max(width, record.length);
        // The header and the lines above it are not part of the box, so that `maxRows` rows of
        // a few columns fit as they do in a workbook.
        if ((records - HEADER_ROWS - 1) * width > MAX_CELLS) throw tooLarge();
        return record;
      },
    });
  } catch (e) {
    if (e instanceof SampleFileError) throw e;
    const { code, lines } = e as { code?: string; lines?: number };
    const at = (line: number | null | undefined) => (line ? { line } : {});
    if (code === 'CSV_MAX_RECORD_SIZE')
      throw new SampleFileError(
        `A line of the file is longer than ${MAX_CSV_RECORD_SIZE / 1024} KB`,
        'line_too_long',
        at(lines),
      );
    if (code === 'CSV_QUOTE_NOT_CLOSED') {
      const line = unclosedQuoteLine(text, delimiter) ?? lines;
      throw new SampleFileError(
        `A quote opened on line ${line} is never closed`,
        'quote_not_closed',
        at(line),
      );
    }
    if (code === 'CSV_INVALID_CLOSING_QUOTE' || code === 'INVALID_OPENING_QUOTE')
      throw new SampleFileError(
        `Line ${lines}: a quote in the middle of a value`,
        'bad_quote',
        at(lines),
      );
    throw new SampleFileError(
      `The CSV could not be read: ${(e as Error).message}`,
      'unreadable_csv',
      at(lines),
    );
  }
}

/**
 * Reads a CSV or XLSX sample file into a header row and string cells. CSV encoding and
 * delimiter are detected; XLSX dates become ISO dates. Fails clearly on unreadable files and
 * on files beyond the bounds above, whatever their format.
 */
export async function parseSampleFile(
  buf: Buffer,
  fileName: string,
  opts: { sheet?: string; maxRows: number },
): Promise<ParsedFile> {
  const lower = fileName.toLowerCase();
  let table: string[][];
  let extra: Partial<ParsedFile>;
  if (lower.endsWith('.xlsx')) {
    let wb;
    // Every sheet's name (for the choice of sheet), but only the one asked for is read.
    const sheets: string[] = [];
    try {
      wb = await readXlsx(new Uint8Array(buf), {
        sheets: (info, index) => {
          sheets.push(info.name);
          return opts.sheet ? info.name === opts.sheet : index === 0;
        },
        // A hostile workbook stays small: a few hundred bytes can describe a sheet whose box is
        // billions of cells, and a small entry can inflate to gigabytes (a zip bomb).
        maxRows: opts.maxRows + HEADER_ROWS + 1,
        maxTotalCells: MAX_CELLS,
        maxDecompressedBytes: MAX_XLSX_BYTES,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      if (/cells|decompress|bounding|too large|exceed/i.test(msg)) throw tooLarge();
      throw new SampleFileError('This is not a readable .xlsx file', 'unreadable_xlsx');
    }
    const ws = wb.sheets[0];
    if (!ws) throw new SampleFileError(`No worksheet ${opts.sheet ?? ''}`.trim(), 'no_sheet');
    const width = ws.rows.reduce((m, r) => Math.max(m, r.length), 0);
    if (width > MAX_COLUMNS) throw tooWide(width);
    // Formula results and rich text arrive as their text; a cell holding an error stays empty.
    table = ws.rows.map((row, r) =>
      row.map((v, c) => (ws.cells?.get(`${r},${c}`)?.type === 'error' ? '' : cellText(v))),
    );
    extra = { sheets };
  } else if (lower.endsWith('.csv') || lower.endsWith('.txt') || lower.endsWith('.tsv')) {
    const { text, encoding } = decode(buf);
    const delimiter = lower.endsWith('.tsv') ? '\t' : sniffDelimiter(text);
    try {
      table = parseDelimited(text, delimiter, opts.maxRows);
    } catch (e) {
      // How the file was read goes with the problem: a file saved with ";" read as ",", or in
      // another encoding, shows there.
      if (e instanceof SampleFileError)
        throw new SampleFileError(e.message, e.reason, { ...e.details, delimiter, encoding });
      throw e;
    }
    extra = { encoding, delimiter };
  } else {
    throw new SampleFileError('Upload a .csv or .xlsx file', 'not_a_table');
  }
  const rows = table.map(trimRow);
  for (let last = rows.at(-1); last && isBlank(last); last = rows.at(-1)) rows.pop();
  const headerIndex = rows.findIndex((r) => !isBlank(r));
  const headerRow = rows[headerIndex];
  if (!headerRow) throw new SampleFileError('The file is empty', 'empty');
  const headers = headerRow.map((h, i) => h || `Column ${i + 1}`);
  const body = rows.slice(headerIndex + 1);
  if (body.length > opts.maxRows) {
    throw new SampleFileError(
      `The file has ${body.length} rows; the limit is ${opts.maxRows}`,
      'too_long',
    );
  }
  return { headers, rows: body.map((r) => headers.map((_, i) => r[i] ?? '')), ...extra };
}
