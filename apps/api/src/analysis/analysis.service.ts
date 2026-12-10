import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';
import { crosstab, crosstabVariables, filterRows, topline, type Table } from '@wansurvey/exporters';
import { projectSettings } from '@wansurvey/schema';
import { z } from 'zod';
import { type AnalysisTx } from './analysis-repo.js';
import { ByteLru, Coalescer, estimateBytes, estimateListBytes } from './analysis-cache.js';
import { CONFIG, type AppConfig } from '../config.js';
import { median } from '../metrics/metrics.js';
import { DataFilter, DatasetService, type Dataset } from './dataset.service.js';
import { byCode } from '../common/sort.js';
import type { LiveSnapshot } from '../dashboard/live.service.js';

/** Rows of a table whose interview was approved (the `status` meta column). */
export function approvedRows(table: Table): number {
  const i = table.columns.findIndex(
    (c) => c.source?.kind === 'meta' && c.source.field === 'status',
  );
  return i < 0 ? 0 : table.rows.filter((r) => r[i] === 'approved').length;
}

/**
 * The fieldwork progress a client report shows next to the results: completes per day, the
 * quotas and the cases by status and final outcome, for the whole project. Who is working now
 * (names) stays out: the summary can go to people outside the organisation. With approved
 * interviews only, the counts of completes (per day, per quota cell) stay out too: they include
 * the interviews not reviewed yet and would contradict the results beside them.
 */
export function fieldProgress(s: LiveSnapshot, approvedOnly = false) {
  return {
    byDay: approvedOnly ? [] : s.byDay,
    quotas: approvedOnly ? [] : s.quotas,
    cases: s.field.cases,
    byStatus: s.field.byStatus,
    byDisposition: s.field.byDisposition,
  };
}

/** Filters plus a closed question to keep (`where=SEX:1,2`) and the label language. */
export const AnalysisQuery = DataFilter.extend({
  where: z
    .string()
    .regex(/^[A-Za-z_]\w*:[-\w]+(,[-\w]+)*$/)
    .max(500)
    .optional(),
  lang: z
    .string()
    .regex(/^[a-z]{2,3}(-[A-Za-z]{2,4})?$/)
    .optional(),
});
export type AnalysisQuery = z.infer<typeof AnalysisQuery>;

export const CrosstabQuery = AnalysisQuery.extend({
  row: z.string().regex(/^\w+$/).max(100),
  col: z.string().regex(/^\w+$/).max(100),
});

/** A project's data for one set of filters, and its tables in the languages asked so far. */
interface Entry {
  /** The project's data stamp when it was read: another stamp means stale. */
  stamp: string;
  data: Dataset;
  /** Main table per label language (only the questionnaire's own languages). */
  tables: Map<string, Table>;
  /** Estimated bytes of the data and the tables. */
  bytes: number;
  /** When it was read (Date.now()). */
  at: number;
}

/**
 * Data kept longer than this is read again even with the same stamp: the stamp does not see
 * everything a table shows (an interviewer's name changed), and this bounds how long that lasts.
 */
export const ANALYSIS_CACHE_TTL_MS = 15 * 60_000;

/** Toplines, crosstabs and the printable summary (S1–S3). */
@Injectable()
export class AnalysisService {
  private readonly log = new Logger(AnalysisService.name);
  private readonly cache: ByteLru<Entry>;
  private readonly builds = new Coalescer<Entry>();
  private warnedAt = 0;

  constructor(
    private readonly datasets: DatasetService,
    @Inject(CONFIG) config: Pick<AppConfig, 'ANALYSIS_CACHE_MB'>,
  ) {
    this.cache = new ByteLru(config.ANALYSIS_CACHE_MB * 1024 * 1024);
  }

  /**
   * What decides the data read: the organisation (under its row-level security a project id of
   * another organisation reads as an empty project, which must never find this one's data),
   * the project and the filters, written one way only. The label language and `where` are
   * left out: they are applied to the data once read, so varying them reads nothing again.
   */
  private static group(tenantId: string, projectId: string, q: AnalysisQuery) {
    return JSON.stringify([
      tenantId,
      projectId.toLowerCase(),
      q.questionnaireId?.toLowerCase() ?? null,
      q.mode ?? null,
      q.from ?? null,
      q.to ?? null,
      q.interviewerId?.toLowerCase() ?? null,
      !!q.approvedOnly,
    ]);
  }

  private static dataBytes({ interviews, ...rest }: Dataset) {
    return estimateBytes(rest) + estimateListBytes(interviews);
  }

  /** The language asked for if the questionnaire has it, else its default language. */
  private static language(data: Dataset, lang: string | undefined) {
    const qn = data.compiled.questionnaire;
    return lang && qn.languages.includes(lang) ? lang : qn.defaultLanguage;
  }

  /**
   * The data and table of a query. Every analysis page, and each viewer of a shared link, would
   * read all the interviews and rebuild the table; instead both are kept until the project's
   * interviews, published versions, time zone or sampling weights change (a cheap check on
   * indexed columns), or for ANALYSIS_CACHE_TTL_MS at most, within
   * ANALYSIS_CACHE_MB, least recently used first out. Concurrent requests for the same data
   * share one read. Data larger than the whole budget is computed for the request and not kept.
   *
   * A shared read runs in the transaction of the request that started it; the others wait for
   * it (their own transactions idle meanwhile) and get its failure too, if it fails: the same
   * error they would most likely have met reading the same data themselves.
   */
  private async table(tx: AnalysisTx, projectId: string, q: AnalysisQuery) {
    const stamp = await tx.dataStamp(projectId);
    const group = AnalysisService.group(tx.connection().tenantId, projectId, q);
    const seen = this.cache.get(group);
    let entry = seen;
    if (!entry || entry.stamp !== stamp || Date.now() - entry.at > ANALYSIS_CACHE_TTL_MS)
      entry = await this.builds.run(`${group}|${stamp}`, async () => {
        // Ids in one letter case, so the data kept answers every request alike.
        const f: AnalysisQuery = {
          ...q,
          ...(q.questionnaireId ? { questionnaireId: q.questionnaireId.toLowerCase() } : {}),
          ...(q.interviewerId ? { interviewerId: q.interviewerId.toLowerCase() } : {}),
        };
        const data = await this.datasets.load(tx, projectId, f, { completesOnly: true });
        const e: Entry = {
          stamp,
          data,
          tables: new Map(),
          bytes: AnalysisService.dataBytes(data),
          at: Date.now(),
        };
        // Replaces the same filters' entry of an older stamp: one per filters, never a trail.
        // Unless another read replaced it meanwhile: that one may be newer than this.
        const now = this.cache.peek(group);
        if (now === undefined || now === seen) {
          if (!this.cache.set(group, e, e.bytes)) this.tooLarge('data', e.bytes);
        }
        return e;
      });
    const lang = AnalysisService.language(entry.data, q.lang);
    let table = entry.tables.get(lang);
    if (!table) {
      table = this.datasets.table(entry.data, lang);
      const bytes = estimateBytes(table.columns) + estimateListBytes(table.rows);
      const kept = this.cache.peek(group) === entry;
      // A table that would push its data out of the budget serves this request only: the
      // data stays kept, and the next request builds the table again from it.
      if (kept && entry.bytes + bytes > this.cache.maxBytes) this.tooLarge('table', bytes);
      else {
        entry.tables.set(lang, table);
        entry.bytes += bytes;
        if (kept) this.cache.resize(group, entry.bytes);
      }
    }
    if (q.where) {
      const [name, codes] = q.where.split(':') as [string, string];
      if (!table.columns.some((c) => c.name === name && c.variable))
        throw new BadRequestException({ code: 'UNKNOWN_VARIABLE', message: `No variable ${name}` });
      table = filterRows(
        table,
        name,
        codes.split(',').map((c) => (Number.isFinite(Number(c)) ? Number(c) : c)),
      );
    }
    return { data: entry.data, table };
  }

  /** At most one warning a minute: the cache cannot hold one project's data (or its table). */
  private tooLarge(what: 'data' | 'table', bytes: number) {
    if (this.cache.maxBytes === 0 || Date.now() - this.warnedAt < 60_000) return;
    this.warnedAt = Date.now();
    this.log.warn(
      `Analysis ${what} of about ${Math.ceil(bytes / 1048576)} MB does not fit in ANALYSIS_CACHE_MB ` +
        `(${Math.round(this.cache.maxBytes / 1048576)}): computed for each request, not kept`,
    );
  }

  async topline(tx: AnalysisTx, projectId: string, q: AnalysisQuery) {
    const { data, table } = await this.table(tx, projectId, q);
    return {
      questionnaire: { id: data.questionnaireId, name: data.name },
      languages: data.compiled.questionnaire.languages,
      n: table.rows.length,
      approved: approvedRows(table),
      items: topline(table),
      variables: crosstabVariables(table),
    };
  }

  async crosstab(tx: AnalysisTx, projectId: string, q: z.infer<typeof CrosstabQuery>) {
    const { table } = await this.table(tx, projectId, q);
    const x = crosstab(table, q.row, q.col);
    if (!x)
      throw new BadRequestException({
        code: 'NOT_CROSSTABBABLE',
        message: 'Pick two closed questions',
      });
    return x;
  }

  /** Figures for the top of the summary, from the same interviews as the topline. */
  kpis(data: Dataset) {
    const byMode: Record<string, number> = {};
    for (const i of data.interviews) byMode[i.mode] = (byMode[i.mode] ?? 0) + 1;
    const lengths = data.interviews.map((i) => i.activeMs / 60_000);
    const dates = data.interviews
      .map((i) => (i.submittedAt ? new Date(i.submittedAt).toISOString() : null))
      .filter((d): d is string => !!d)
      .sort(byCode);
    return {
      completes: data.interviews.length,
      approved: data.interviews.filter((i) => i.status === 'approved').length,
      byMode,
      medianMinutes: median(lengths),
      first: dates[0] ?? null,
      last: dates[dates.length - 1] ?? null,
    };
  }

  async summary(tx: AnalysisTx, projectId: string, q: AnalysisQuery) {
    const { data, table } = await this.table(tx, projectId, q);
    const p = await tx.projectBrief(projectId);
    return {
      project: { name: p?.name ?? '', code: p?.code ?? '' },
      questionnaire: { id: data.questionnaireId, name: data.name },
      target: projectSettings(p?.settings).fieldwork.targetCompletes,
      generatedAt: new Date().toISOString(),
      filters: q,
      kpis: { ...this.kpis(data), completes: table.rows.length, approved: approvedRows(table) },
      items: topline(table),
    };
  }
}
