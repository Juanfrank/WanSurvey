import { must } from '@wansurvey/schema';
import type { Cell, Column, Table } from './table.js';

/** One row of a frequency table. */
export interface Frequency {
  code: number;
  label: string;
  count: number;
  /** Share of the valid answers (don't know / refused left out); null for those codes. */
  percent: number | null;
  missing: boolean;
}

/** Fields every topline item has: the variable, its label, and whether a formula computes it. */
interface ItemHead {
  name: string;
  label: string;
  /** A computed variable (no question text: its label is its name unless the designer gave one). */
  computed?: boolean;
}

export type ToplineItem = ItemHead &
  (
    | {
        kind: 'single';
        base: number;
        rows: Frequency[];
        /** For an ordinal scale: the mean of the valid answers. */
        mean?: number | null;
      }
    | {
        kind: 'multi';
        /** Respondents who answered the question. */
        base: number;
        rows: { code: string; label: string; count: number; percent: number | null }[];
      }
    | {
        kind: 'text';
        /** Respondents who wrote something. */
        n: number;
        /** The latest answers, newest first (at most `TEXT_EXAMPLES`). */
        latest: string[];
        /**
         * The most frequent answers once spelling is evened out (case, accents, spaces), most
         * frequent first (at most `TEXT_EXAMPLES`), each in the form written most often.
         */
        groups: { text: string; count: number }[];
        /** Different answers after evening out. */
        distinct: number;
      }
    | {
        kind: 'numeric';
        /** Valid answers. */
        n: number;
        /** Answers coded don't know / refused (left out of the statistics). */
        specials: number;
        /** Interviews with no value (not asked, skipped). */
        blank: number;
        mean: number | null;
        median: number | null;
        min: number | null;
        max: number | null;
      }
  );

/** How many open answers the topline shows per question. */
export const TEXT_EXAMPLES = 10;

const pct = (a: number, b: number) => (b > 0 ? (100 * a) / b : null);

function stats(values: number[]) {
  const s = [...values].sort((a, b) => a - b);
  // The two middle values (the same one for an odd count), the smallest and the largest.
  const lo = s[(s.length - 1) >> 1];
  const hi = s[s.length >> 1];
  const min = s[0];
  const max = s.at(-1);
  if (lo === undefined || hi === undefined || min === undefined || max === undefined)
    return { n: 0, mean: null, median: null, min: null, max: null };
  return {
    n: s.length,
    mean: s.reduce((a, b) => a + b, 0) / s.length,
    median: s.length % 2 ? hi : (lo + hi) / 2,
    min,
    max,
  };
}

const isComputed = (c: Column) => c.source?.kind === 'answer' && c.source.read === 'computed';
const head = (c: Column): ItemHead => ({
  name: c.name,
  label: c.label,
  ...(isComputed(c) ? { computed: true } : {}),
});

/** Spelling evened out: accents, case and repeated spaces do not make answers different. */
const textKey = (s: string) =>
  s
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[\s.,;:!?¡¿"'()-]+/g, ' ')
    .trim();

/** Open answers grouped by their evened-out spelling, the most frequent first. */
export function textGroups(written: string[]): {
  groups: { text: string; count: number }[];
  distinct: number;
} {
  const byKey = new Map<string, { count: number; forms: Map<string, number> }>();
  for (const w of written) {
    const text = w.trim().replace(/\s+/g, ' ');
    const key = textKey(text) || text;
    const g = byKey.get(key) ?? { count: 0, forms: new Map<string, number>() };
    g.count++;
    g.forms.set(text, (g.forms.get(text) ?? 0) + 1);
    byKey.set(key, g);
  }
  const groups = [...byKey.values()]
    .map((g) => ({
      // The form written most often (the first of those on a tie).
      text: [...g.forms].reduce((a, b) => (b[1] > a[1] ? b : a))[0],
      count: g.count,
    }))
    .sort((a, b) => b.count - a.count || a.text.localeCompare(b.text));
  return { groups: groups.slice(0, TEXT_EXAMPLES), distinct: groups.length };
}

const isCoded = (c: Column) =>
  c.type === 'numeric' && !!c.valueLabels?.size && c.measure !== 'scale';

function frequencies(table: Table, col: Column, i: number): { base: number; rows: Frequency[] } {
  const labels = must(col.valueLabels, `the value labels of coded column ${col.name}`);
  const missing = new Set(col.missing ?? []);
  const counts = new Map<number, number>();
  for (const row of table.rows) {
    const v = row[i];
    if (typeof v === 'number') counts.set(v, (counts.get(v) ?? 0) + 1);
  }
  const base = [...counts].reduce((a, [code, n]) => a + (missing.has(code) ? 0 : n), 0);
  const codes = [...labels.keys()];
  for (const c of counts.keys()) if (!labels.has(c)) codes.push(c);
  const rows = codes
    .filter((c) => !missing.has(c) || counts.get(c))
    .map((code) => {
      const count = counts.get(code) ?? 0;
      const m = missing.has(code);
      return {
        code,
        label: labels.get(code) ?? String(code),
        count,
        percent: m ? null : pct(count, base),
        missing: m,
      };
    });
  // Valid codes first, then don't know / refused.
  rows.sort((a, b) => Number(a.missing) - Number(b.missing));
  return { base, rows };
}

/**
 * The topline of a dataset (S1): a frequency table for each coded question (with the mean for
 * a scale), the share choosing each option of a multiple choice, summary statistics for
 * numbers, and the latest open answers. Meta and paradata columns are left out.
 */
export function topline(table: Table): ToplineItem[] {
  const items: ToplineItem[] = [];
  const done = new Set<string>();
  table.columns.forEach((col, i) => {
    if (col.variable && col.open) {
      const special = new Set((col.missing ?? []).map(String));
      const written = table.rows
        .map((r) => r[i])
        .filter((v): v is string => typeof v === 'string' && !!v.trim() && !special.has(v));
      items.push({
        kind: 'text',
        ...head(col),
        n: written.length,
        latest: written.slice(-TEXT_EXAMPLES).reverse(),
        ...textGroups(written),
      });
      return;
    }
    if (!col.variable || col.type !== 'numeric') return;
    const { group } = col;
    if (group) {
      if (done.has(group.name)) return;
      done.add(group.name);
      const options = table.columns.flatMap((c, j) =>
        c.group?.name === group.name ? [{ c, j, count: 0 }] : [],
      );
      // The group's first column (this one is among them) says whether the row answered.
      const lead = must(options[0], `a column of group ${group.name}`).j;
      const missing = new Set(col.missing ?? []);
      let base = 0;
      for (const row of table.rows) {
        const v = row[lead];
        if (typeof v !== 'number' || missing.has(v)) continue;
        base++;
        for (const o of options) if (row[o.j] === 1) o.count++;
      }
      items.push({
        kind: 'multi',
        name: group.name,
        label: group.label,
        ...(isComputed(col) ? { computed: true } : {}),
        base,
        rows: options.map(({ c, count }) => ({
          code: c.name.slice(group.name.length + 1),
          label: c.label.slice(group.label.length + 2),
          count,
          percent: pct(count, base),
        })),
      });
      return;
    }
    if (isCoded(col)) {
      const f = frequencies(table, col, i);
      const mean =
        col.measure === 'ordinal' && f.base
          ? f.rows.reduce((a, r) => a + (r.missing ? 0 : r.code * r.count), 0) / f.base
          : undefined;
      items.push({
        kind: 'single',
        ...head(col),
        ...f,
        ...(mean === undefined ? {} : { mean }),
      });
      return;
    }
    const missing = new Set(col.missing ?? []);
    const cells = table.rows.map((r) => r[i]);
    const values = cells.filter((v): v is number => typeof v === 'number' && !missing.has(v));
    const specials = cells.filter((v) => typeof v === 'number' && missing.has(v)).length;
    items.push({
      kind: 'numeric',
      ...head(col),
      ...stats(values),
      specials,
      blank: cells.length - values.length - specials,
    });
  });
  return items;
}

/** Variables a crosstab can use: coded, one column each. */
export function crosstabVariables(table: Table): { name: string; label: string }[] {
  return table.columns
    .filter((c) => c.variable && !c.group && isCoded(c))
    .map((c) => ({ name: c.name, label: c.label }));
}

export interface Crosstab {
  row: { name: string; label: string; categories: { code: number; label: string }[] };
  col: { name: string; label: string; categories: { code: number; label: string }[] };
  /** counts[r][c] */
  counts: number[][];
  rowTotals: number[];
  colTotals: number[];
  total: number;
  /** Column percentages: counts[r][c] / colTotals[c]. */
  colPercents: (number | null)[][];
  /** Row percentages: counts[r][c] / rowTotals[r]. */
  rowPercents: (number | null)[][];
  /** Percentages of the table total. */
  totalPercents: (number | null)[][];
  /**
   * Pearson's chi-square test of independence, over the rows and columns with answers; null
   * when there are fewer than two of either. `sparse`: more than a fifth of the expected counts
   * are under 5, so the p-value is only a rough guide.
   */
  chi2: { statistic: number; df: number; p: number; sparse: boolean } | null;
}

/** Bases under this many interviews are flagged: their percentages move a lot with one answer. */
export const LOW_BASE = 30;

/** ln Γ(x) (Lanczos). */
function lnGamma(x: number): number {
  // Numerical Recipes' Lanczos coefficients, as published (the rule misreads some of them).
  /* eslint-disable no-loss-of-precision */
  const c = [
    76.18009172947146, -86.50532032941677, 24.01409824083091, -1.231739572450155,
    0.001208650973866179, -0.5395239384953e-5,
  ];
  /* eslint-enable no-loss-of-precision */
  let y = x;
  const tmp = x + 5.5 - (x + 0.5) * Math.log(x + 5.5);
  let ser = 1.000000000190015;
  for (const k of c) ser += k / ++y;
  return -tmp + Math.log((Math.sqrt(2 * Math.PI) * ser) / x);
}

/** The upper regularised incomplete gamma Q(a, x) (series below a + 1, continued fraction above). */
function gammaQ(a: number, x: number): number {
  if (x <= 0) return 1;
  const gln = lnGamma(a);
  if (x < a + 1) {
    let ap = a;
    let sum = 1 / a;
    let del = sum;
    for (let n = 0; n < 500; n++) {
      del *= x / ++ap;
      sum += del;
      if (Math.abs(del) < Math.abs(sum) * 1e-14) break;
    }
    return 1 - sum * Math.exp(-x + a * Math.log(x) - gln);
  }
  const tiny = 1e-300;
  let b = x + 1 - a;
  let c = 1 / tiny;
  let d = 1 / b;
  let h = d;
  for (let i = 1; i < 500; i++) {
    const an = -i * (i - a);
    b += 2;
    d = an * d + b;
    if (Math.abs(d) < tiny) d = tiny;
    c = b + an / c;
    if (Math.abs(c) < tiny) c = tiny;
    d = 1 / d;
    const del = d * c;
    h *= del;
    if (Math.abs(del - 1) < 1e-14) break;
  }
  return Math.exp(-x + a * Math.log(x) - gln) * h;
}

/** The probability of a chi-square of `df` degrees of freedom being at least `x`. */
export const chiSquareP = (x: number, df: number) =>
  Math.min(1, Math.max(0, gammaQ(df / 2, x / 2)));

function chiSquare(counts: number[][], rowTotals: number[], colTotals: number[], total: number) {
  const rs = rowTotals.map((n, i) => (n > 0 ? i : -1)).filter((i) => i >= 0);
  const cs = colTotals.map((n, j) => (n > 0 ? j : -1)).filter((j) => j >= 0);
  if (rs.length < 2 || cs.length < 2) return null;
  let statistic = 0;
  let small = 0;
  const cell = (n: number[] | undefined, k: number, what: string) =>
    must(n?.[k], `${what} ${k} of the crosstab`);
  for (const i of rs)
    for (const j of cs) {
      const e = (cell(rowTotals, i, 'row total') * cell(colTotals, j, 'column total')) / total;
      if (e < 5) small++;
      statistic += (cell(counts[i], j, `row ${i}, column`) - e) ** 2 / e;
    }
  const df = (rs.length - 1) * (cs.length - 1);
  return {
    statistic,
    df,
    p: chiSquareP(statistic, df),
    sparse: small > 0.2 * rs.length * cs.length,
  };
}

/** Two coded questions against each other, valid answers only (S2). */
export function crosstab(table: Table, rowName: string, colName: string): Crosstab | null {
  const ri = table.columns.findIndex((c) => c.name === rowName);
  const ci = table.columns.findIndex((c) => c.name === colName);
  const rc = table.columns[ri];
  const cc = table.columns[ci];
  if (!rc || !cc) return null;
  if (!isCoded(rc) || !isCoded(cc)) return null;
  const cats = (c: Column) => {
    const missing = new Set(c.missing ?? []);
    return [...must(c.valueLabels, `the value labels of coded column ${c.name}`)]
      .filter(([code]) => !missing.has(code))
      .map(([code, label]) => ({ code, label }));
  };
  const rows = cats(rc);
  const cols = cats(cc);
  // Each row code to its line of counts, each column code to its place in a line.
  const rpos = new Map<number, number[]>();
  const counts = rows.map((r) => {
    const line = cols.map(() => 0);
    rpos.set(r.code, line);
    return line;
  });
  const cpos = new Map(cols.map((c, k) => [c.code, k]));
  for (const row of table.rows) {
    const line = rpos.get(row[ri] as number);
    const b = cpos.get(row[ci] as number);
    if (!line || b === undefined) continue;
    const n = line[b];
    if (n !== undefined) line[b] = n + 1;
  }
  const rowTotals = counts.map((r) => r.reduce((x, y) => x + y, 0));
  const colTotals = cols.map((_, b) =>
    counts.reduce((x, r) => x + must(r[b], `column ${b} of a crosstab row`), 0),
  );
  const total = rowTotals.reduce((x, y) => x + y, 0);
  return {
    row: { name: rc.name, label: rc.label, categories: rows },
    col: { name: cc.name, label: cc.label, categories: cols },
    counts,
    rowTotals,
    colTotals,
    total,
    colPercents: counts.map((r) =>
      r.map((n, b) => pct(n, must(colTotals[b], `column total ${b} of the crosstab`))),
    ),
    rowPercents: counts.map((r, a) => {
      const t = must(rowTotals[a], `row total ${a} of the crosstab`);
      return r.map((n) => pct(n, t));
    }),
    totalPercents: counts.map((r) => r.map((n) => pct(n, total))),
    chi2: chiSquare(counts, rowTotals, colTotals, total),
  };
}

/** Keeps the rows whose `name` column holds one of `codes`. */
export function filterRows(table: Table, name: string, codes: Cell[]): Table {
  const i = table.columns.findIndex((c) => c.name === name);
  if (i < 0) return table;
  const keep = new Set(codes.map(String));
  return { ...table, rows: table.rows.filter((r) => r[i] !== null && keep.has(String(r[i]))) };
}
