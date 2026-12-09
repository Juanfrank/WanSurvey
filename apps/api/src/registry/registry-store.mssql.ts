import { randomUUID } from 'node:crypto';
import { readJson } from '../db/mssql/json.js';
import { sql, type Selectable } from 'kysely';
import { contactSeal } from '../common/keys.js';
import type { MssqlTx } from '../db/mssql/database.js';
import type { MssqlSchema } from '../db/mssql/schema.js';

export type ContactKind = 'phone' | 'email';

export interface NoContactRow {
  id: string;
  kind: ContactKind;
  value: string;
  channels: string[] | null;
  reason: string;
  source: string;
  note: string | null;
  expiresAt: Date | null;
  createdAt: Date;
  liftedAt: Date | null;
}

export interface NoContactInput {
  kind: ContactKind;
  value: string;
  channels: string[] | null;
  reason: string;
  source: string;
  note?: string | null;
  expiresAt?: Date | null;
}

export interface ParticipationInput {
  kind: ContactKind;
  value: string;
  channel: string;
  occurredAt: Date;
  result?: string | null;
  projectName?: string | null;
  source: 'system' | 'history';
  caseId?: string | null;
}

export interface ParticipationRow {
  kind: ContactKind;
  value: string;
  channel: string;
  occurredAt: Date;
  result: string | null;
  projectName: string | null;
  source: string;
}

/** A no-contact row as read; `kind` is only ever written from the validated input. */
type RawNoContact = Pick<
  Selectable<MssqlSchema['no_contact']>,
  | 'id'
  | 'value'
  | 'channels'
  | 'reason'
  | 'source'
  | 'note'
  | 'expires_at'
  | 'created_at'
  | 'lifted_at'
> & { kind: ContactKind };

const toRow = (tenantId: string, r: RawNoContact): NoContactRow => ({
  id: r.id,
  kind: r.kind,
  value: contactSeal.open('no_contact.value', tenantId, r.value),
  channels: readJson<string[]>(r.channels),
  reason: r.reason,
  source: r.source,
  note: r.note,
  expiresAt: r.expires_at ? new Date(r.expires_at) : null,
  createdAt: new Date(r.created_at),
  liftedAt: r.lifted_at ? new Date(r.lifted_at) : null,
});

/** In force: not lifted and not past its expiry. */
const ACTIVE = sql`n.lifted_at IS NULL AND (n.expires_at IS NULL OR n.expires_at > SYSDATETIMEOFFSET())`;

/**
 * SQL: `alias` (no_contact, participations: `value`, `value_hash`) holds the value of the items
 * of `j` (OPENJSON with `value` and `hash`): by the keyed hash, or by the plain value for a row
 * not sealed yet (M11).
 */
const sameValue = (alias: string) =>
  sql`(${sql.ref(`${alias}.value_hash`)} = j.hash OR (${sql.ref(`${alias}.value_hash`)} IS NULL AND ${sql.ref(`${alias}.value`)} = j.value))`;

/** The items as OPENJSON reads them in `sameValue`: kind, value and its keyed hash. */
const itemsJson = (items: { kind: ContactKind; value: string }[]) =>
  JSON.stringify(items.map((i) => ({ ...i, hash: contactSeal.hash(i.value) })));
const ITEMS = sql`WITH (kind nvarchar(16) '$.kind', value nvarchar(450) '$.value', hash varchar(64) '$.hash')`;

/**
 * SQL: the case (alias given) has a phone or e-mail on the no-contact list that applies to
 * `channel` and is in force. Used by the call queue so entries added after loading still count.
 * Both sides are matched by their keyed hash; while the `pii.encrypt` job has not sealed rows
 * from before 0041, two plain values still match.
 */
export const hasNoContact = (caseAlias: string, channel: string) => sql`EXISTS (
  SELECT 1 FROM contacts nct
  JOIN no_contact n ON n.tenant_id = nct.tenant_id AND n.kind = nct.type
    AND (n.value_hash = nct.value_hash
      OR (n.value_hash IS NULL AND nct.value_hash IS NULL AND n.value = nct.value))
  WHERE nct.case_id = ${sql.ref(`${caseAlias}.id`)} AND ${ACTIVE}
    AND (n.channels IS NULL OR EXISTS (SELECT 1 FROM OPENJSON(n.channels) ch WHERE ch.value = ${channel})))`;

/**
 * The people registry on SQL Server (ADR 0002, mssql/0026): the no-contact list and who took part in what, by
 * contact value. Takes the transaction of `MssqlDatabase.withTenant`.
 */
export class RegistryStore {
  /**
   * The entries in force for these values and, when `channel` is given, that apply to it (a
   * list of channels, or none for all of them). Keyed by `kind\0value`.
   */
  async blocked(
    tx: MssqlTx,
    tenantId: string,
    items: { kind: ContactKind; value: string }[],
    channel?: string,
  ): Promise<Map<string, NoContactRow>> {
    const out = new Map<string, NoContactRow>();
    if (!items.length) return out;
    // Keyed by the value asked for (the stored one is sealed).
    const res = await sql<RawNoContact & { asked: string }>`
      SELECT n.*, j.value AS asked FROM no_contact n
      JOIN OPENJSON(${itemsJson(items)}) ${ITEMS} j
        ON j.kind = n.kind AND ${sameValue('n')}
      WHERE n.tenant_id = ${tenantId} AND ${ACTIVE}
        ${channel ? sql`AND (n.channels IS NULL OR EXISTS (SELECT 1 FROM OPENJSON(n.channels) c WHERE c.value = ${channel}))` : sql``}`.execute(
      tx,
    );
    for (const r of res.rows) out.set(`${r.kind}\u0000${r.asked}`, toRow(tenantId, r));
    return out;
  }

  /** Adds entries; a value already on the list (not lifted) takes the new terms. */
  async upsert(
    tx: MssqlTx,
    tenantId: string,
    by: string | null,
    entries: NoContactInput[],
  ): Promise<{ added: number; updated: number }> {
    if (!entries.length) return { added: 0, updated: 0 };
    const json = JSON.stringify(
      entries.map((e) => ({
        id: randomUUID(),
        kind: e.kind,
        value: e.value,
        sealed: contactSeal.seal('no_contact.value', tenantId, e.value),
        hash: contactSeal.hash(e.value),
        channels: e.channels ? JSON.stringify(e.channels) : null,
        reason: e.reason,
        source: e.source,
        note: e.note ?? null,
        expires: e.expiresAt?.toISOString() ?? null,
      })),
    );
    const shape = sql`WITH (id uniqueidentifier '$.id', kind nvarchar(16) '$.kind', value nvarchar(450) '$.value',
        sealed nvarchar(2000) '$.sealed', hash varchar(64) '$.hash', channels nvarchar(max) '$.channels', reason nvarchar(32) '$.reason', source nvarchar(16) '$.source',
        note nvarchar(1000) '$.note', expires nvarchar(40) '$.expires')`;
    const updated = await sql<{ n: number }>`
      UPDATE n SET channels = j.channels, reason = j.reason, source = j.source, note = j.note,
        expires_at = TRY_CAST(j.expires AS datetimeoffset(3)), created_by = ${by}, created_at = SYSDATETIMEOFFSET()
      FROM no_contact n
      JOIN OPENJSON(${json}) ${shape} j ON j.kind = n.kind AND ${sameValue('n')}
      WHERE n.tenant_id = ${tenantId} AND n.lifted_at IS NULL;
      SELECT @@ROWCOUNT AS n;`.execute(tx);
    const added = await sql<{ n: number }>`
      INSERT INTO no_contact (id, tenant_id, kind, value, value_hash, channels, reason, source, note, expires_at, created_by)
      SELECT j.id, ${tenantId}, j.kind, j.sealed, j.hash, j.channels, j.reason, j.source, j.note,
        TRY_CAST(j.expires AS datetimeoffset(3)), ${by}
      FROM OPENJSON(${json}) ${shape} j
      WHERE NOT EXISTS (SELECT 1 FROM no_contact n WHERE n.tenant_id = ${tenantId}
        AND n.kind = j.kind AND ${sameValue('n')} AND n.lifted_at IS NULL);
      SELECT @@ROWCOUNT AS n;`.execute(tx);
    return { added: added.rows[0]?.n ?? 0, updated: updated.rows[0]?.n ?? 0 };
  }

  async lift(tx: MssqlTx, tenantId: string, id: string, by: string): Promise<boolean> {
    const res = await sql<{ id: string }>`
      UPDATE no_contact SET lifted_at = SYSDATETIMEOFFSET(), lifted_by = ${by}
      OUTPUT inserted.id
      WHERE id = ${id} AND tenant_id = ${tenantId} AND lifted_at IS NULL`.execute(tx);
    return res.rows.length > 0;
  }

  async list(
    tx: MssqlTx,
    tenantId: string,
    f: { q?: string; status: 'active' | 'lifted' | 'all'; limit: number; offset: number },
  ): Promise<{ rows: NoContactRow[]; total: number }> {
    const where = sql`n.tenant_id = ${tenantId}
      ${f.status === 'active' ? sql`AND ${ACTIVE}` : f.status === 'lifted' ? sql`AND (n.lifted_at IS NOT NULL OR n.expires_at <= SYSDATETIMEOFFSET())` : sql``}`;
    if (f.q) {
      // The values are sealed: the database cannot search inside them, so the list is opened
      // and searched here (part of a number or address, ignoring case).
      const q = f.q.toLowerCase();
      const all = await sql<RawNoContact>`
        SELECT n.* FROM no_contact n WHERE ${where}
        ORDER BY n.created_at DESC, n.id`.execute(tx);
      const hits = all.rows
        .map((r) => toRow(tenantId, r))
        .filter((r) => r.value.toLowerCase().includes(q));
      return { rows: hits.slice(f.offset, f.offset + f.limit), total: hits.length };
    }
    const total = await sql<{
      n: number;
    }>`SELECT COUNT(*) AS n FROM no_contact n WHERE ${where}`.execute(tx);
    const res = await sql<RawNoContact>`
      SELECT n.* FROM no_contact n WHERE ${where}
      ORDER BY n.created_at DESC, n.id OFFSET ${f.offset} ROWS FETCH NEXT ${f.limit} ROWS ONLY`.execute(
      tx,
    );
    return { rows: res.rows.map((r) => toRow(tenantId, r)), total: total.rows[0]?.n ?? 0 };
  }

  /** Every entry for one value, newest first (lifted ones too). */
  async entriesOf(tx: MssqlTx, tenantId: string, value: string): Promise<NoContactRow[]> {
    const res = await sql<RawNoContact>`
      SELECT n.* FROM no_contact n
      WHERE n.tenant_id = ${tenantId}
        AND (n.value_hash = ${contactSeal.hash(value)} OR (n.value_hash IS NULL AND n.value = ${value}))
      ORDER BY n.created_at DESC`.execute(tx);
    return res.rows.map((r) => toRow(tenantId, r));
  }

  async addParticipations(
    tx: MssqlTx,
    tenantId: string,
    rows: ParticipationInput[],
  ): Promise<void> {
    if (!rows.length) return;
    await sql`
      INSERT INTO participations (id, tenant_id, kind, value, value_hash, channel, occurred_at, result, project_name, source, case_id)
      SELECT NEWID(), ${tenantId}, j.kind, j.value, j.hash, j.channel, TRY_CAST(j.at AS datetimeoffset(3)),
        j.result, j.project, j.source, j.caseId
      FROM OPENJSON(${JSON.stringify(
        rows.map((r) => ({
          kind: r.kind,
          value: contactSeal.seal('participations.value', tenantId, r.value),
          hash: contactSeal.hash(r.value),
          channel: r.channel,
          at: r.occurredAt.toISOString(),
          result: r.result ?? null,
          project: r.projectName ?? null,
          source: r.source,
          caseId: r.caseId ?? null,
        })),
      )}) WITH (kind nvarchar(16) '$.kind', value nvarchar(2000) '$.value', hash varchar(64) '$.hash', channel nvarchar(16) '$.channel',
        at nvarchar(40) '$.at', result nvarchar(64) '$.result', project nvarchar(450) '$.project',
        source nvarchar(16) '$.source', caseId uniqueidentifier '$.caseId') j`.execute(tx);
  }

  /** Values among these with a participation since `since` in one of `channels`. */
  async recent(
    tx: MssqlTx,
    tenantId: string,
    items: { kind: ContactKind; value: string }[],
    since: Date,
    channels: string[],
  ): Promise<Set<string>> {
    const out = new Set<string>();
    if (!items.length || !channels.length) return out;
    // The values asked for (the stored ones are sealed).
    const res = await sql<{ kind: ContactKind; value: string }>`
      SELECT DISTINCT p.kind, j.value FROM participations p
      JOIN OPENJSON(${itemsJson(items)}) ${ITEMS} j
        ON j.kind = p.kind AND ${sameValue('p')}
      WHERE p.tenant_id = ${tenantId} AND p.occurred_at >= ${since.toISOString()}
        AND p.channel IN (SELECT value FROM OPENJSON(${JSON.stringify(channels)}))`.execute(tx);
    for (const r of res.rows) out.add(`${r.kind}\u0000${r.value}`);
    return out;
  }

  async participationsOf(
    tx: MssqlTx,
    tenantId: string,
    value: string,
  ): Promise<ParticipationRow[]> {
    const res = await sql<
      Pick<
        Selectable<MssqlSchema['participations']>,
        'value' | 'channel' | 'occurred_at' | 'result' | 'project_name' | 'source'
      > & { kind: ContactKind }
    >`SELECT TOP (200) kind, value, channel, occurred_at, result, project_name, source
       FROM participations
       WHERE tenant_id = ${tenantId}
         AND (value_hash = ${contactSeal.hash(value)} OR (value_hash IS NULL AND value = ${value}))
       ORDER BY occurred_at DESC`.execute(tx);
    return res.rows.map((r) => ({
      kind: r.kind,
      value: contactSeal.open('participations.value', tenantId, r.value),
      channel: r.channel,
      occurredAt: new Date(r.occurred_at),
      result: r.result,
      projectName: r.project_name,
      source: r.source,
    }));
  }

  /** The phones and e-mails of a case, and the project's name. */
  async contactsOfCase(
    tx: MssqlTx,
    caseId: string,
  ): Promise<{ kind: ContactKind; value: string; projectName: string }[]> {
    const res = await sql<{ kind: ContactKind; value: string; name: string; tenant_id: string }>`
      SELECT ct.type AS kind, ct.value, p.name, ct.tenant_id FROM contacts ct
      JOIN cases c ON c.id = ct.case_id
      JOIN projects p ON p.id = c.project_id
      WHERE ct.case_id = ${caseId} AND ct.type IN ('phone', 'email')`.execute(tx);
    return res.rows.map((r) => ({
      kind: r.kind,
      value: contactSeal.open('contacts.value', r.tenant_id, r.value),
      projectName: r.name,
    }));
  }
}
