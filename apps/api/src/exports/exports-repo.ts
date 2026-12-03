import { Injectable } from '@nestjs/common';
import { sql as ksql } from 'kysely';
import { randomUUID } from 'node:crypto';
import { AnalysisTx } from '../analysis/analysis-repo.js';
import { MssqlAnalysisTx } from '../analysis/analysis-repo.js';
import { CasesStore } from '../cases/cases-store.mssql.js';
import { Engine } from '../db/engine.js';
import { busy, type MssqlTx } from '../db/mssql/database.js';
import { instant } from '../db/mssql/instant.js';
import { holdsClaim, staleSince } from '../jobs/claim.mssql.js';
import { MAX_JOB_ATTEMPTS, STUCK_AFTER_MS } from '../jobs/claims.js';

/**
 * The database side of data exports, whichever engine runs (the pattern of
 * `auth/auth-repo.ts`). A transaction here is also an `AnalysisTx`, which reads the data.
 */
export interface ExportRowView {
  id: string;
  tenantId: string;
  projectId: string;
  questionnaireId: string;
  requestedBy: string;
  options: unknown;
  status: string;
  fileName: string | null;
  contentType: string | null;
  file: Buffer | null;
  storageKey: string | null;
  size: number | null;
  rows: number | null;
  error: string | null;
  createdAt: Date;
  finishedAt: Date | null;
  startedAt: Date | null;
  attempts: number;
  /** The current claim of the worker building it (see `jobs/claims.ts`); null: never taken. */
  claimToken: string | null;
}

export interface ExportsTx extends AnalysisTx {
  /** The organisation's regional format of dates and numbers (null: none chosen). */
  formatLocale(): Promise<string | null>;
  createExport(v: {
    projectId: string;
    questionnaireId: string;
    requestedBy: string;
    options: Record<string, unknown>;
  }): Promise<{ id: string; status: string; createdAt: Date }>;
  listExports(projectId: string): Promise<
    {
      id: string;
      options: unknown;
      status: string;
      fileName: string | null;
      size: number | null;
      rows: number | null;
      error: string | null;
      createdAt: Date;
      finishedAt: Date | null;
      requestedBy: string;
    }[]
  >;
  exportFile(
    projectId: string,
    id: string,
  ): Promise<{
    fileName: string | null;
    contentType: string | null;
    file: Buffer | null;
    storageKey: string | null;
    status: string;
    options: unknown;
  } | null>;
  exportRow(id: string): Promise<ExportRowView | null>;
  /**
   * Takes a queued export (or one whose worker was lost: its heartbeat stale) once, under a new
   * claim (`claimToken`); null when it is not takeable.
   */
  claimExport(id: string): Promise<ExportRowView | null>;
  /**
   * The writes of the worker building an export, each only while it still holds its claim
   * (`token`): false, and nothing written, once the export was taken by another worker (or
   * ended). `beatExport` renews the claim's heartbeat.
   */
  beatExport(id: string, token: string): Promise<boolean>;
  finishExport(
    id: string,
    token: string,
    v: { fileName: string; contentType: string; storageKey: string; size: number; rows: number },
  ): Promise<boolean>;
  /**
   * Exports not finished yet (queued or running): the requester's in the project, and the whole
   * organisation's. Takes a lock of the organisation's exports until the transaction ends, so a
   * request that counts and then creates one is never interleaved with another (503 BUSY when the
   * lock is not had within the lock time limit).
   */
  pendingExports(
    projectId: string,
    userId: string,
  ): Promise<{ mine: number; organisation: number }>;
  /** Back to the queue (the database was busy). */
  requeueExport(id: string, token: string): Promise<boolean>;
  failExport(id: string, token: string, error: string): Promise<boolean>;
  /** Marks the finished exports older than `before` as expired and returns their stored files. */
  expireExports(before: Date): Promise<{ id: string; key: string | null }[]>;
  /** How many times each export was downloaded, and the latest download (who and when). */
  exportDownloads(
    ids: string[],
  ): Promise<Map<string, { count: number; last: { at: Date; by: string | null } | null }>>;
}

export interface ExportsRepo {
  inTenant<T>(tenantId: string, fn: (t: ExportsTx) => Promise<T>): Promise<T>;
  /** As `inTenant`, also in an organisation closed in single-tenant mode: retention only. */
  inTenantForRetention<T>(tenantId: string, fn: (t: ExportsTx) => Promise<T>): Promise<T>;
}

// ─── SQL Server ─────────────────────────────────────────────────────────────────────────

const low = (s: string) => s.toLowerCase();
const parse = <T>(text: string | null): T => (text === null ? (null as T) : JSON.parse(text));

function toExport(r: Record<string, unknown>): ExportRowView {
  const g = (k: string) => r[k] as never;
  return {
    id: low(r.id as string),
    tenantId: low(r.tenant_id as string),
    projectId: low(r.project_id as string),
    questionnaireId: low(r.questionnaire_id as string),
    requestedBy: low(r.requested_by as string),
    options: parse(r.options as string),
    status: g('status'),
    fileName: g('file_name'),
    contentType: g('content_type'),
    file: g('file'),
    storageKey: g('storage_key'),
    size: g('size'),
    rows: g('rows'),
    error: g('error'),
    createdAt: g('created_at'),
    finishedAt: g('finished_at'),
    startedAt: g('started_at'),
    attempts: g('attempts'),
    claimToken: r.claim_token ? low(r.claim_token as string) : null,
  } as unknown as ExportRowView;
}

export class MssqlExportsTx extends MssqlAnalysisTx implements ExportsTx {
  constructor(
    private readonly metx: MssqlTx,
    private readonly met: string,
    cstore: CasesStore,
  ) {
    super(metx, met, cstore);
  }

  async formatLocale() {
    const t = await this.metx
      .selectFrom('tenants')
      .select('format_locale')
      .where('id', '=', this.met)
      .executeTakeFirst();
    return t?.format_locale ?? null;
  }

  async createExport(v: Parameters<ExportsTx['createExport']>[0]) {
    const id = randomUUID();
    await this.metx
      .insertInto('exports')
      .values({
        id,
        tenant_id: this.met,
        project_id: v.projectId,
        questionnaire_id: v.questionnaireId,
        requested_by: v.requestedBy,
        options: JSON.stringify(v.options),
        // `file` is left out: a NULL parameter travels as text, which varbinary refuses.
        file_name: null,
        content_type: null,
        storage_key: null,
        size: null,
        rows: null,
        error: null,
        finished_at: null,
        started_at: null,
      })
      .execute();
    const r = await this.metx
      .selectFrom('exports')
      .select(['id', 'status', 'created_at'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow();
    return { id: low(r.id), status: r.status, createdAt: r.created_at as Date };
  }

  async listExports(projectId: string) {
    const rows = await this.metx
      .selectFrom('exports')
      .select([
        'id',
        'options',
        'status',
        'file_name',
        'size',
        'rows',
        'error',
        'created_at',
        'finished_at',
        'requested_by',
      ])
      .where('project_id', '=', projectId)
      .orderBy('created_at', 'desc')
      .top(100)
      .execute();
    return rows.map((r) => ({
      id: low(r.id),
      options: parse(r.options),
      status: r.status,
      fileName: r.file_name,
      size: r.size,
      rows: r.rows,
      error: r.error,
      createdAt: r.created_at as Date,
      finishedAt: r.finished_at as Date | null,
      requestedBy: low(r.requested_by),
    }));
  }

  async exportFile(projectId: string, id: string) {
    const r = await this.metx
      .selectFrom('exports')
      .select(['file_name', 'content_type', 'file', 'storage_key', 'status', 'options'])
      .where('id', '=', id)
      .where('project_id', '=', projectId)
      .executeTakeFirst();
    return r
      ? {
          fileName: r.file_name,
          contentType: r.content_type,
          file: r.file,
          storageKey: r.storage_key,
          status: r.status,
          options: parse(r.options),
        }
      : null;
  }

  async exportRow(id: string) {
    const r = await this.metx
      .selectFrom('exports')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirst();
    return r ? toExport(r as never) : null;
  }

  async claimExport(id: string) {
    const token = randomUUID();
    const res = await ksql<Record<string, unknown>>`
      UPDATE exports SET status = 'running', started_at = SYSDATETIMEOFFSET(),
        heartbeat_at = SYSDATETIMEOFFSET(), attempts = attempts + 1, claim_token = ${token}
      OUTPUT inserted.*
      WHERE id = ${id} AND attempts < ${MAX_JOB_ATTEMPTS}
        AND (status = 'queued'
          OR (status = 'running' AND ${staleSince(new Date(Date.now() - STUCK_AFTER_MS))}))`.execute(
      this.metx,
    );
    return res.rows[0] ? toExport(res.rows[0]) : null;
  }

  beatExport(id: string, token: string) {
    return holdsClaim(this.metx, 'exports', id, token);
  }

  /** An update of the export's row that only lands while `token` holds it running. */
  private async whileClaimed(id: string, token: string, set: Record<string, unknown>) {
    const res = await this.metx
      .updateTable('exports')
      .set(set)
      .where('id', '=', id)
      .where('claim_token', '=', token)
      .where('status', '=', 'running')
      .executeTakeFirst();
    return Number(res.numUpdatedRows) > 0;
  }

  async pendingExports(projectId: string, userId: string) {
    // One request of the organisation at a time from here to the end of its transaction, so two
    // at once cannot both find room for one more. Without waiting longer than the lock limit.
    const got = await ksql<{ r: number }>`
      DECLARE @r int;
      EXEC @r = sp_getapplock @Resource = ${`wansurvey-exports:${this.met}`},
        @LockMode = 'Exclusive', @LockOwner = 'Transaction';
      SELECT @r AS r;`.execute(this.metx);
    if ((got.rows[0]?.r ?? -1) < 0) throw busy();
    // The literal statuses match the filtered index `exports_pending_idx`.
    const res = await ksql<{ mine: number; organisation: number }>`
      SELECT
        COUNT(CASE WHEN project_id = ${projectId} AND requested_by = ${userId} THEN 1 END) AS mine,
        COUNT(*) AS organisation
      FROM exports
      WHERE tenant_id = ${this.met} AND status IN ('queued', 'running')`.execute(this.metx);
    return { mine: res.rows[0]?.mine ?? 0, organisation: res.rows[0]?.organisation ?? 0 };
  }

  finishExport(id: string, token: string, v: Parameters<ExportsTx['finishExport']>[2]) {
    return this.whileClaimed(id, token, {
      status: 'done',
      file_name: v.fileName,
      content_type: v.contentType,
      storage_key: v.storageKey,
      size: v.size,
      rows: v.rows,
      finished_at: ksql<Date>`SYSDATETIMEOFFSET()`,
    });
  }

  requeueExport(id: string, token: string) {
    return this.whileClaimed(id, token, { status: 'queued', claim_token: null });
  }

  failExport(id: string, token: string, error: string) {
    return this.whileClaimed(id, token, {
      status: 'failed',
      error: error.slice(0, 500),
      finished_at: ksql<Date>`SYSDATETIMEOFFSET()`,
    });
  }

  async expireExports(before: Date) {
    const res = await ksql<{ id: string; storage_key: string | null }>`
      UPDATE exports SET status = 'expired', [file] = NULL, storage_key = NULL
      OUTPUT inserted.id, deleted.storage_key
      WHERE status = 'done' AND finished_at < ${instant(before)}`.execute(this.metx);
    return res.rows.map((r) => ({ id: low(r.id), key: r.storage_key }));
  }

  async exportDownloads(ids: string[]) {
    const out = new Map<string, { count: number; last: { at: Date; by: string | null } | null }>();
    if (!ids.length) return out;
    const rows = await this.metx
      .selectFrom('audit_log as a')
      .leftJoin('users as u', 'u.id', 'a.actor_user_id')
      .select(['a.target_id', 'a.at', 'u.name', 'u.email'])
      .where('a.action', '=', 'data.downloaded')
      .where('a.target_type', '=', 'export')
      .where('a.target_id', 'in', ids)
      .orderBy('a.at', 'desc')
      .execute();
    for (const r of rows) {
      const id = low(r.target_id!);
      const d = out.get(id);
      if (d) d.count++;
      else out.set(id, { count: 1, last: { at: r.at as Date, by: r.name || r.email || null } });
    }
    return out;
  }
}

@Injectable()
export class MssqlExportsRepo implements ExportsRepo {
  private readonly cstore = new CasesStore();

  constructor(private readonly engine: Engine) {}

  inTenant<T>(tenantId: string, fn: (t: ExportsTx) => Promise<T>) {
    return this.engine.sql.withTenant(tenantId, (tx) =>
      fn(new MssqlExportsTx(tx, tenantId, this.cstore)),
    );
  }

  inTenantForRetention<T>(tenantId: string, fn: (t: ExportsTx) => Promise<T>) {
    return this.engine.sql.withTenantForRetention(tenantId, (tx) =>
      fn(new MssqlExportsTx(tx, tenantId, this.cstore)),
    );
  }
}

export const EXPORTS_REPO = Symbol('EXPORTS_REPO');
