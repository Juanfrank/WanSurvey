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

export class SampleFileError extends Error {}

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

function cellText(v: CellValue): string {
  if (v === null || v === undefined) return '';
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  return String(v);
}

const trimRow = (r: string[]) => r.map((c) => c.trim());
const isBlank = (r: string[]) => r.every((c) => c === '');

/**
 * Reads a CSV or XLSX sample file into a header row and string cells. CSV encoding and
 * delimiter are detected; XLSX dates become ISO dates. Fails clearly on unreadable files.
 */
/** Rows above the data a sheet may have (titles, notes, the header) on top of `maxRows`. */
const HEADER_ROWS = 20;
/** Columns of a sample: far more than any real one, far fewer than a hostile 16,384. */
export const MAX_XLSX_COLUMNS = 500;
/** Cells of the sheet's box (rows × columns): about 16 MB of slots at most. */
export const MAX_XLSX_CELLS = 2_000_000;
/** Bytes a single part of the workbook may inflate to (the sheet's XML). */
export const MAX_XLSX_BYTES = 100 * 1024 * 1024;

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
        maxTotalCells: MAX_XLSX_CELLS,
        maxDecompressedBytes: MAX_XLSX_BYTES,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : '';
      if (/cells|decompress|bounding|too large|exceed/i.test(msg))
        throw new SampleFileError(
          `The workbook is too large to read (at most ${MAX_XLSX_COLUMNS} columns and ${MAX_XLSX_CELLS.toLocaleString('en')} cells)`,
        );
      throw new SampleFileError('This is not a readable .xlsx file');
    }
    const ws = wb.sheets[0];
    if (!ws) throw new SampleFileError(`No worksheet ${opts.sheet ?? ''}`.trim());
    const width = ws.rows.reduce((m, r) => Math.max(m, r.length), 0);
    if (width > MAX_XLSX_COLUMNS)
      throw new SampleFileError(`The sheet has ${width} columns; the limit is ${MAX_XLSX_COLUMNS}`);
    // Formula results and rich text arrive as their text; a cell holding an error stays empty.
    table = ws.rows.map((row, r) =>
      row.map((v, c) => (ws.cells?.get(`${r},${c}`)?.type === 'error' ? '' : cellText(v))),
    );
    extra = { sheets };
  } else if (lower.endsWith('.csv') || lower.endsWith('.txt') || lower.endsWith('.tsv')) {
    const { text, encoding } = decode(buf);
    const delimiter = lower.endsWith('.tsv') ? '\t' : sniffDelimiter(text);
    try {
      table = parseCsv(text, { delimiter, relax_column_count: true, skip_empty_lines: false });
    } catch (e) {
      throw new SampleFileError(`The CSV could not be read: ${(e as Error).message}`);
    }
    extra = { encoding, delimiter };
  } else {
    throw new SampleFileError('Upload a .csv or .xlsx file');
  }
  const rows = table.map(trimRow);
  while (rows.length && isBlank(rows[rows.length - 1]!)) rows.pop();
  const headerIndex = rows.findIndex((r) => !isBlank(r));
  if (headerIndex < 0) throw new SampleFileError('The file is empty');
  const headers = rows[headerIndex]!.map((h, i) => h || `Column ${i + 1}`);
  const body = rows.slice(headerIndex + 1);
  if (body.length > opts.maxRows) {
    throw new SampleFileError(`The file has ${body.length} rows; the limit is ${opts.maxRows}`);
  }
  return { headers, rows: body.map((r) => headers.map((_, i) => r[i] ?? '')), ...extra };
}
