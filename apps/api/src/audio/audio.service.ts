import { createHash } from 'node:crypto';
import { Transform, type Readable } from 'node:stream';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  type OnModuleInit,
} from '@nestjs/common';
import { projectSettings, type AudioSettings } from '@wansurvey/schema';
import { sql, type Selectable } from 'kysely';
import { uuidv7 } from 'uuidv7';
import { AuditService } from '../audit/audit.service.js';
import { can, isClosed, lateUploadAllowed, type AuthContext } from '../common/auth-context.js';
import { isUniqueViolation } from '../db/common.js';
import { Engine } from '../db/engine.js';
import type { MssqlTx } from '../db/mssql/database.js';
import type { MssqlSchema } from '../db/mssql/schema.js';
import { BlobStorage, LocalStorage, type ExportStorage } from '../exports/storage.js';
import { JobsService } from '../jobs/jobs.service.js';
import { inSample } from '../review/flags.js';
import type { AppConfig } from '../config.js';
import { join } from 'node:path';

export const AUDIO_STORAGE = Symbol('AUDIO_STORAGE');

/** Recordings are kept apart from the exports: another container, another folder. */
export function audioStorage(c: AppConfig): ExportStorage {
  if (c.EXPORT_STORAGE === 'blob')
    return BlobStorage.fromConfig(c, c.AZURE_STORAGE_AUDIO_CONTAINER);
  return new LocalStorage(join(c.DATA_DIR ?? join(process.cwd(), '.exports'), 'audio'));
}

/** What a recorder produces: Opus in WebM, or AAC in MP4 on Safari. */
export const AUDIO_TYPES = ['audio/webm', 'audio/mp4', 'audio/ogg'] as const;
/** About 30 seconds at 24 kbps is 90 KB; the cap leaves room for a bad encoder, not for abuse. */
export const MAX_SEGMENT_BYTES = 2 * 1024 * 1024;
export const MAX_SEGMENTS = 2000;

export interface Draw {
  record: boolean;
  consentText?: string;
  consentVersion?: number;
}

/**
 * Whether this interview is recorded: the project has recording on, with a consent wording, and
 * the interview is in the share drawn (by its id, so the answer never changes).
 */
export function drawFor(interviewId: string, a: AudioSettings, mode: string): Draw {
  if (
    mode !== 'CAPI' ||
    !a.enabled ||
    !a.consentText.trim() ||
    !inSample(interviewId, a.samplePercent)
  )
    return { record: false };
  return { record: true, consentText: a.consentText, consentVersion: a.consentVersion };
}

/** A recording to delete: its row and its file. */
export interface RecordingFile {
  id: string;
  key: string;
}

/** Recordings read and deleted per transaction by the nightly jobs. */
const RECORDING_BATCH = 500;

export interface SegmentRow {
  segment: number;
  bytes: number;
  durationMs: number;
  contentType: string;
}

/**
 * Interview recordings (ADR 0001, decision 5): segments uploaded by the device after the
 * respondent's consent, kept in a private container, listened to only through the API and
 * only with `audio.listen`, deleted with the retention job or an erasure.
 */
@Injectable()
export class AudioService implements OnModuleInit {
  private readonly logger = new Logger(AudioService.name);

  constructor(
    private readonly engine: Engine,
    private readonly audit: AuditService,
    private readonly jobs: JobsService,
    @Inject(AUDIO_STORAGE) private readonly storage: ExportStorage,
  ) {}

  onModuleInit() {
    this.jobs.register('audio.retention', () => this.retentionAll());
    this.jobs.schedule('audio.retention', { cron: '50 2 * * *' });
  }

  /** One segment from the interviewer's device; the same segment again is harmless. */
  async upload(
    ctx: AuthContext,
    interviewId: string,
    segment: number,
    body: Buffer,
    meta: { contentType: string; durationMs: number; sha256: string },
  ): Promise<{ stored: boolean }> {
    if (!AUDIO_TYPES.includes(meta.contentType as never))
      throw new BadRequestException({ code: 'BAD_TYPE', message: 'Not an accepted audio type' });
    if (!body.length || body.length > MAX_SEGMENT_BYTES)
      throw new BadRequestException({ code: 'BAD_SIZE', message: 'Empty or too large' });
    if (segment < 0 || segment >= MAX_SEGMENTS)
      throw new BadRequestException({ code: 'BAD_SEGMENT', message: 'Segment out of range' });
    const sha = createHash('sha256').update(body).digest('hex');
    if (sha !== meta.sha256.toLowerCase())
      throw new BadRequestException({ code: 'BAD_HASH', message: 'The checksum does not match' });

    // Checked in one short transaction, the file written with none open (Blob Storage may take
    // seconds), the row added in another: no connection is held while the file goes up.
    const target = await this.engine.sql.withTenant(ctx.tenantId, async (tx) => {
      const iv = await tx
        .selectFrom('interviews')
        .select(['id', 'project_id', 'interviewer_id', 'mode', 'status', 'started_at'])
        .where('id', '=', interviewId)
        .executeTakeFirst();
      // Another person's interview, or one that does not exist: the same answer. The guard only
      // knows the caller conducts in some project; they must still conduct in this one (someone
      // taken off the project sends nothing more), or, once it is closed, have started the
      // interview before the close (as for the interview itself).
      if (!iv || iv.interviewer_id?.toLowerCase() !== ctx.userId.toLowerCase())
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Interview not found' });
      const projectId = iv.project_id.toLowerCase();
      const allowed = isClosed(ctx, projectId)
        ? lateUploadAllowed(ctx, projectId, new Date(iv.started_at), ['interviews.conduct'])
        : can(ctx.memberships, 'interviews.conduct', projectId);
      if (!allowed)
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Interview not found' });
      await this.stillTaking(tx, interviewId);
      const project = await tx
        .selectFrom('projects')
        .select('settings')
        .where('id', '=', iv.project_id)
        .executeTakeFirstOrThrow();
      const audio = projectSettings(JSON.parse(project.settings)).audio;
      if (!drawFor(interviewId, audio, iv.mode).record)
        throw new ConflictException({
          code: 'NOT_RECORDED',
          message: 'This interview is not recorded',
        });
      // Nothing is kept without the respondent's yes, recorded as paradata of the interview.
      const consent = await tx
        .selectFrom('interview_paradata')
        .select('payload')
        .where('interview_id', '=', interviewId)
        .where('type', '=', 'audio_consent')
        .orderBy('at', 'desc')
        .orderBy('seq', 'desc')
        .top(1)
        .executeTakeFirst();
      const granted =
        consent && (JSON.parse(consent.payload) as { granted?: boolean }).granted === true;
      if (!granted)
        throw new ConflictException({
          code: 'CONSENT_REQUIRED',
          message: 'No consent recorded yet',
        });
      const existing = await this.segmentSha(tx, interviewId, segment);
      return { projectId: iv.project_id, existing };
    });
    if (target.existing !== null) return this.sameSegment(target.existing, sha);

    // A file of its own for each upload, named after the row it is for: two uploads of one
    // segment at once (a retry while the first is still going up) never write, abort or delete
    // each other's file. Earlier files are named by the segment alone; each row keeps its key.
    const id = uuidv7();
    const key = `${ctx.tenantId}/${target.projectId.toLowerCase()}/${interviewId}/${segment}-${id}`;
    const w = this.storage.create(key, meta.contentType);
    try {
      await w.write(body);
      await w.done();
    } catch (e) {
      await w.abort();
      throw e;
    }
    try {
      await this.engine.sql.withTenant(ctx.tenantId, async (tx) => {
        // Decided or erased while the file went up: it is not kept.
        await this.stillTaking(tx, interviewId);
        await tx
          .insertInto('interview_audio')
          .values({
            id,
            tenant_id: ctx.tenantId,
            project_id: target.projectId,
            interview_id: interviewId,
            segment,
            storage_key: key,
            content_type: meta.contentType,
            bytes: body.length,
            duration_ms: Math.max(0, Math.round(meta.durationMs)),
            sha256: sha,
            uploaded_at: new Date(),
          })
          .execute();
      });
      return { stored: true };
    } catch (e) {
      // No row for this file: it is nobody's.
      await this.storage.remove(key).catch(() => undefined);
      if (!isUniqueViolation(e)) throw e;
      // Another upload of this segment got in first, meanwhile: the same audio is the duplicate
      // it looks like, other audio is refused.
      const won = await this.engine.sql.withTenant(ctx.tenantId, (tx) =>
        this.segmentSha(tx, interviewId, segment),
      );
      // (Its row gone again since, by an erasure: an error, and the device tries later.)
      if (won === null) throw e;
      return this.sameSegment(won, sha);
    }
  }

  /**
   * Refuses audio for an interview that is decided (its evidence is settled: the retention period
   * already runs from the decision, and what the reviewer heard must stay what is kept), or whose
   * case was erased (the voice is the person's data).
   */
  private async stillTaking(tx: MssqlTx, interviewId: string) {
    // erased: CASE ... THEN 1 ELSE 0, an int.
    const r = await sql<Pick<Selectable<MssqlSchema['interviews']>, 'status'> & { erased: number }>`
      SELECT i.status, CASE WHEN c.anonymised_at IS NULL THEN 0 ELSE 1 END AS erased
      FROM interviews i LEFT JOIN cases c ON c.id = i.case_id
      WHERE i.id = ${interviewId}`.execute(tx);
    const iv = r.rows[0];
    if (!iv || iv.erased)
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Interview not found' });
    if (iv.status === 'approved' || iv.status === 'rejected')
      throw new ConflictException({
        code: 'INTERVIEW_DECIDED',
        message: 'This interview has been decided; no more audio is taken',
      });
  }

  /** The hash of a segment already kept, or null. */
  private async segmentSha(tx: MssqlTx, interviewId: string, segment: number) {
    const r = await tx
      .selectFrom('interview_audio')
      .select(['sha256'])
      .where('interview_id', '=', interviewId)
      .where('segment', '=', segment)
      .executeTakeFirst();
    return r ? r.sha256 : null;
  }

  /** A segment sent again: harmless with the same audio, refused with other audio. */
  private sameSegment(kept: string, sha: string): { stored: boolean } {
    if (kept === sha) return { stored: false };
    throw new ConflictException({
      code: 'SEGMENT_EXISTS',
      message: 'That segment holds other audio',
    });
  }

  /** The segments of an interview, in order. */
  async list(ctx: AuthContext, projectId: string, interviewId: string): Promise<SegmentRow[]> {
    const rows = await this.engine.sql.withTenant(ctx.tenantId, (tx) =>
      tx
        .selectFrom('interview_audio')
        .select(['segment', 'bytes', 'duration_ms', 'content_type'])
        .where('interview_id', '=', interviewId)
        .where('project_id', '=', projectId)
        .orderBy('segment')
        .execute(),
    );
    return rows.map((r) => ({
      segment: r.segment,
      bytes: r.bytes,
      durationMs: r.duration_ms,
      contentType: r.content_type,
    }));
  }

  /**
   * One segment, whole or a byte range. Listening is written to the log when it starts (a
   * request from byte 0), not for every range the player asks for after it.
   */
  async open(
    ctx: AuthContext,
    projectId: string,
    interviewId: string,
    segment: number,
    range: string | undefined,
  ): Promise<{
    stream: Readable;
    contentType: string;
    size: number;
    start: number;
    end: number;
    partial: boolean;
  }> {
    const row = await this.engine.sql.withTenant(ctx.tenantId, async (tx) => {
      const r = await tx
        .selectFrom('interview_audio')
        .select(['storage_key', 'content_type', 'bytes'])
        .where('interview_id', '=', interviewId)
        .where('project_id', '=', projectId)
        .where('segment', '=', segment)
        .executeTakeFirst();
      return r;
    });
    if (!row) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Recording not found' });
    const m = range ? /^bytes=(\d*)-(\d*)$/.exec(range) : null;
    let start = 0;
    let end = row.bytes - 1;
    if (m && (m[1] || m[2])) {
      if (m[1]) {
        start = Number(m[1]);
        if (m[2]) end = Math.min(end, Number(m[2]));
      } else {
        start = Math.max(0, row.bytes - Number(m[2]));
      }
      if (start > end || start >= row.bytes)
        throw new BadRequestException({ code: 'BAD_RANGE', message: 'Range not satisfiable' });
    }
    if (start === 0)
      await this.engine.sql.withTenant(ctx.tenantId, (tx) =>
        this.audit.recordIn(tx, ctx, {
          action: 'audio.listened',
          targetType: 'interview',
          targetId: interviewId,
          details: { projectId, segment },
        }),
      );
    const file = await this.storage.open(row.storage_key);
    // Blob and local storage return the whole file; the range is cut here (segments are small).
    const stream = sliceStream(file.stream, start, end);
    return {
      stream,
      contentType: row.content_type,
      size: row.bytes,
      start,
      end,
      partial: !!m && (start !== 0 || end !== row.bytes - 1),
    };
  }

  // Life of the files

  /**
   * Deletes recordings: the files first, with no transaction open (Blob Storage may be slow), then
   * the rows of the files that went, in one short transaction, with `audit` written in it. A file
   * that cannot be deleted is logged and keeps its row, so it is tried again (the nightly jobs).
   * `retention`: the nightly jobs, which also reach an organisation closed in single-tenant mode;
   * otherwise a request of the organisation. Returns how many went.
   */
  async removeRecordings(
    tenantId: string,
    files: RecordingFile[],
    opts: { retention: boolean; audit?: (tx: MssqlTx, n: number) => Promise<unknown> },
  ): Promise<number> {
    const gone: string[] = [];
    for (const f of files) {
      try {
        await this.storage.remove(f.key);
        gone.push(f.id);
      } catch (e) {
        this.logger.error(
          `Recording ${f.id} of ${tenantId} not deleted, tried again tonight: ${(e as Error).message}`,
        );
      }
    }
    if (!gone.length) return 0;
    const work = async (tx: MssqlTx) => {
      const r = await tx.deleteFrom('interview_audio').where('id', 'in', gone).executeTakeFirst();
      const n = Number(r.numDeletedRows);
      if (n && opts.audit) await opts.audit(tx, n);
      return n;
    };
    return opts.retention
      ? this.engine.sql.withTenantForRetention(tenantId, work)
      : this.engine.sql.withTenant(tenantId, work);
  }

  /**
   * Recordings of erased (anonymised) cases still there because deleting their file failed:
   * nightly, with the personal-data retention. Returns how many went.
   */
  async eraseLeftovers(tenantId: string): Promise<number> {
    let n = 0;
    for (;;) {
      const files = await this.engine.sql.withTenantForRetention(tenantId, async (tx) =>
        recordings(
          await sql<Recording>`
            SELECT TOP (${RECORDING_BATCH}) a.id, a.storage_key FROM interview_audio a
            JOIN interviews i ON i.id = a.interview_id
            JOIN cases c ON c.id = i.case_id
            WHERE c.anonymised_at IS NOT NULL
            ORDER BY a.id`.execute(tx),
        ),
      );
      if (!files.length) return n;
      const gone = await this.removeRecordings(tenantId, files, { retention: true });
      n += gone;
      // Files that would not go wait for the next night.
      if (gone < files.length || files.length < RECORDING_BATCH) return n;
    }
  }

  /**
   * Nightly: recordings kept longer than their project says, after the interview was decided. A
   * batch of rows is read in one short transaction, its files deleted with none open, and the rows
   * deleted (and logged) in another.
   */
  async retentionAll(now = new Date()): Promise<number> {
    let n = 0;
    for (const tenantId of await this.engine.allTenantIdsForRetention()) {
      try {
        const projects = await this.engine.sql.withTenantForRetention(tenantId, (tx) =>
          tx.selectFrom('projects').select(['id', 'settings']).execute(),
        );
        for (const p of projects) {
          const days = projectSettings(JSON.parse(p.settings)).audio.retentionDays;
          const cutoff = new Date(now.getTime() - days * 86_400_000);
          const projectId = p.id.toLowerCase();
          for (;;) {
            const files = await this.engine.sql.withTenantForRetention(tenantId, async (tx) =>
              recordings(
                await sql<Recording>`
                  SELECT TOP (${RECORDING_BATCH}) a.id, a.storage_key FROM interview_audio a
                  JOIN interviews i ON i.id = a.interview_id
                  WHERE a.project_id = ${p.id} AND i.status IN ('approved', 'rejected')
                    AND COALESCE(i.reviewed_at, i.submitted_at) < ${cutoff.toISOString()}
                  ORDER BY a.id`.execute(tx),
              ),
            );
            if (!files.length) break;
            const gone = await this.removeRecordings(tenantId, files, {
              retention: true,
              audit: (tx, segments) =>
                this.audit.recordIn(tx, { tenantId } as AuthContext, {
                  action: 'audio.deleted',
                  details: { projectId, reason: 'retention', segments },
                }),
            });
            n += gone;
            if (gone < files.length || files.length < RECORDING_BATCH) break;
          }
        }
      } catch (e) {
        this.logger.error(`Audio retention failed for ${tenantId}: ${(e as Error).message}`);
      }
    }
    return n;
  }
}

type Recording = Pick<Selectable<MssqlSchema['interview_audio']>, 'id' | 'storage_key'>;
const recordings = (r: { rows: Recording[] }): RecordingFile[] =>
  r.rows.map((x) => ({ id: x.id.toLowerCase(), key: x.storage_key }));

/** Passes on bytes `start..end` (inclusive) of a stream. */
function sliceStream(source: Readable, start: number, end: number): Readable {
  if (start === 0 && end === Number.MAX_SAFE_INTEGER) return source;
  let pos = 0;
  return source.pipe(
    new Transform({
      transform(chunk: Buffer, _enc: string, cb: (e: null, d?: Buffer) => void) {
        const from = Math.max(start - pos, 0);
        const to = Math.min(end - pos + 1, chunk.length);
        pos += chunk.length;
        cb(null, from < to ? chunk.subarray(from, to) : undefined);
      },
    }),
  );
}
