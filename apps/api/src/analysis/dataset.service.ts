import { Injectable } from '@nestjs/common';
import { buildTables, type ExportInterview } from '@wansurvey/exporters';
import type { CompiledQuestionnaire } from '@wansurvey/logic';
import { z } from 'zod';
import { type AnalysisTx } from './analysis-repo.js';
import { notFound } from '../common/errors.js';

/** Interviews read per query when a whole dataset is loaded. */
export const LOAD_PAGE = 1000;

const Day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/**
 * A yes/no that may come from the address (`?approvedOnly=false`) or from JSON. `z.coerce.boolean`
 * would read the text "false" as true (any non-empty string is), so the words are read as such.
 */
export const QueryFlag = z.union([
  z.boolean(),
  z.enum(['true', 'false', '1', '0']).transform((v) => v === 'true' || v === '1'),
]);

/** Which interviews a topline, summary or export reads. */
export const DataFilter = z.object({
  questionnaireId: z.uuid().optional(),
  mode: z.enum(['CATI', 'CAPI', 'CAWI', 'PAPI']).optional(),
  from: Day.optional(),
  to: Day.optional(),
  interviewerId: z.uuid().optional(),
  approvedOnly: QueryFlag.optional(),
});
export type DataFilter = z.infer<typeof DataFilter>;

/** Where the next page starts: after this submission time and id. */
export interface PageKey {
  at: string;
  id: string;
}

/** The questionnaire version a read is against, resolved once. */
export interface DataSource {
  questionnaireId: string;
  versionId: string;
  name: string;
  compiled: CompiledQuestionnaire;
  tz: string;
}

export interface Dataset {
  questionnaireId: string;
  /** The latest version, whose variables and labels the data is read against. */
  versionId: string;
  name: string;
  compiled: CompiledQuestionnaire;
  interviews: ExportInterview[];
}

/**
 * The data of a questionnaire (S1, M6): its submitted interviews in every mode (first
 * keying only; returned and rejected ones left out), read against the latest version so all
 * modes and versions share one set of variables.
 */
@Injectable()
export class DatasetService {
  /** Interviews per query in `load` (tests lower it to read in many pages). */
  loadPage = LOAD_PAGE;

  /** The project's questionnaires that have a published version, newest first. */
  async questionnaires(tx: AnalysisTx, projectId: string) {
    return tx.questionnairesWithVersions(projectId);
  }

  /** The latest version of the questionnaire asked for (or the newest), with the project's zone. */
  private async version(tx: AnalysisTx, projectId: string, f: DataFilter) {
    const t = tx;
    const qid = f.questionnaireId ?? (await t.questionnairesWithVersions(projectId))[0]?.id;
    if (!qid) throw notFound('Nothing published yet', 'NO_DATA');
    const v = await t.latestVersion(projectId, qid);
    if (!v) throw notFound('Nothing published yet', 'NO_DATA');
    return { qid, v };
  }

  /** What a paged read needs, fixed once: the version read against and the project's zone. */
  async source(tx: AnalysisTx, projectId: string, f: DataFilter): Promise<DataSource> {
    const { qid, v } = await this.version(tx, projectId, f);
    return { questionnaireId: qid, versionId: v.id, name: v.name, compiled: v.compiled, tz: v.tz };
  }

  /**
   * All the interviews of a read, in submission order. Read a page at a time (keyset on the
   * submission time and id, as exports are), so the driver never buffers the whole result of
   * one query next to the rows being built from it.
   */
  async load(
    tx: AnalysisTx,
    projectId: string,
    f: DataFilter,
    opts: { paradata?: boolean; completesOnly?: boolean } = {},
  ): Promise<Dataset> {
    const { tz, ...src } = await this.source(tx, projectId, f);
    const interviews: ExportInterview[] = [];
    // Pages are separate statements: an interview submitted again between two of them moves
    // past the cursor and comes back. It counts once, as last read, in its first place.
    const at = new Map<string, number>();
    let after: PageKey | null = null;
    do {
      const page = await tx.readInterviews(projectId, { ...src, tz }, f, opts, {
        after,
        size: this.loadPage,
      });
      for (const i of page.interviews) {
        const k = at.get(i.id);
        if (k === undefined) at.set(i.id, interviews.push(i) - 1);
        else interviews[k] = i;
      }
      after = page.after;
    } while (after);
    return { ...src, interviews };
  }

  /**
   * One page of the interviews, in submission order, after `after` (null: the first). Each
   * page is read on its own, so an export of any size never holds a connection or the whole
   * data: ask again with the returned `after` until it is null.
   */
  page(
    tx: AnalysisTx,
    projectId: string,
    src: DataSource,
    f: DataFilter,
    opts: { paradata?: boolean },
    after: PageKey | null,
    size: number,
  ) {
    return tx.readInterviews(projectId, src, f, opts, { after, size });
  }

  /**
   * The main table, rosters and personal answers left out (they are exported, not tabulated).
   * Questions skipped by routing stay empty: tables count those asked, and the exported files
   * are where "not applicable" is told apart.
   */
  table(d: Dataset, language?: string) {
    return buildTables(d.compiled, d.interviews, {
      rosters: 'long',
      paradata: false,
      personal: false,
      notApplicable: false,
      ...(language ? { language } : {}),
    }).main;
  }
}
