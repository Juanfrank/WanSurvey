import { sql, type RawBuilder } from 'kysely';
import { SAMPLE_PII_CONTEXT } from '../cases/pii.js';
import {
  decryptField,
  encryptField,
  fieldContext,
  isSealed,
  type FieldKeys,
} from '../common/crypto.js';
import { contactSeal, SEALED, type ContactColumn } from '../common/keys.js';
import type { MssqlDatabase, MssqlTx } from '../db/mssql/database.js';

/** Rows read and written per statement. */
const BATCH = 1000;

/**
 * A sealed column: its table, the columns of its key (one, or two for the staged rows of an
 * import), how to read the value (a column, or a member of a JSON column), and what it is bound to.
 */
interface Column {
  table: string;
  key: [string] | [string, string];
  column: string;
  /** A member of the JSON in `column` (`$.casePii`), instead of the whole column. */
  member?: string;
  context: (tenantId: string) => string;
  /** The column of its keyed hash (`contactSeal.hash`), for those compared for equality. */
  hash?: string;
}

const contact = (
  name: ContactColumn,
  key: Column['key'],
  hash?: string,
): Column & { name: ContactColumn; plain: RawBuilder<unknown> } => {
  const [table, column] = name.split('.') as [string, string];
  return {
    name,
    table,
    key,
    column,
    context: (t) => fieldContext(name, t),
    hash,
    plain: plainWhere(name, column, hash),
  };
};

/** SQL: the row holds the contact in plain text, written before 0041. */
function plainWhere(name: ContactColumn, column: string, hash?: string): RawBuilder<unknown> {
  const c = sql.ref(`t.${column}`);
  if (hash) return sql`${sql.ref(`t.${hash}`)} IS NULL AND ${c} IS NOT NULL`;
  // The JSON columns: plain JSON starts with "[" (an empty list stays plain).
  return name === 'frame_units.contacts'
    ? sql`LEFT(${c}, 1) = N'[' AND ${c} <> N'[]'`
    : sql`LEFT(${c}, 1) = N'['`;
}

/** The direct contacts (M11), plain until the `pii.encrypt` job seals them. */
const CONTACTS = [
  contact('contacts.value', ['id'], 'value_hash'),
  contact('no_contact.value', ['id'], 'value_hash'),
  contact('suppressions.email', ['id'], 'email_hash'),
  contact('participations.value', ['id'], 'value_hash'),
  contact('invitations.email', ['id'], 'email_hash'),
  contact('frame_units.contacts', ['id']),
  contact('sample_import_rows.data', ['import_id', 'row_no']),
];

/** Every sealed column of an organisation, for re-encryption under the current key. */
const SEALED_COLUMNS: Column[] = [
  ...CONTACTS,
  { table: 'invitations', key: ['id'], column: 'token_enc', context: SEALED.invitationToken },
  { table: 'share_links', key: ['id'], column: 'token_enc', context: SEALED.shareToken },
  { table: 'cases', key: ['id'], column: 'sample_pii', context: () => SAMPLE_PII_CONTEXT },
  { table: 'frame_units', key: ['id'], column: 'sample_pii', context: () => SAMPLE_PII_CONTEXT },
  {
    table: 'interviews',
    key: ['id'],
    column: 'context',
    member: 'casePii',
    context: () => SAMPLE_PII_CONTEXT,
  },
  {
    table: 'tenant_sso',
    key: ['tenant_id'],
    column: 'client_secret_enc',
    context: SEALED.ssoClientSecret,
  },
  { table: 'webhook_endpoints', key: ['id'], column: 'secret_enc', context: SEALED.webhookSecret },
  {
    table: 'webhook_endpoints',
    key: ['id'],
    column: 'previous_secret_enc',
    context: SEALED.webhookSecret,
  },
];

/** SQL: the value of the column, or of its JSON member. */
const valueOf = (c: Column) =>
  c.member
    ? sql`(SELECT m.[value] FROM OPENJSON(t.${sql.ref(c.column)}) m WHERE m.[key] = ${c.member})`
    : sql`t.${sql.ref(c.column)}`;

/** SQL: a sealed value that is not under the current key in the current format. */
const staleWhere = (value: RawBuilder<unknown>, keys: FieldKeys) =>
  sql`(${value} LIKE 'v1.%' OR (${value} LIKE 'v2.%' AND LEFT(${value}, 12) <> ${`v2.${keys.current.id}.`}))`;

type Row = Record<string, unknown> & { value: string };

export interface SealingReport {
  /** Values written (sealed or sealed again). */
  done: number;
  /** Values that could not be opened (a key missing from ENCRYPTION_KEY_PREVIOUS). */
  failed: number;
}

/**
 * Background sealing of field-encrypted columns, one organisation and one batch (its own
 * transaction) at a time, so a large table never holds a long transaction:
 *  - `sealContacts`: the direct contacts written in plain text before they were encrypted (M11),
 *    with their keyed hash, for the `pii.encrypt` job;
 *  - `rekey`: every sealed value still in the former format (no key id, no context) or under a
 *    previous key, sealed again under the current key (the `crypto.rekey` job), after which the
 *    previous key can be removed (docs/operations.md, key rotation).
 */
export class FieldSealing {
  constructor(
    private readonly db: MssqlDatabase,
    private readonly keys: FieldKeys,
  ) {}

  async sealContacts(tenantId: string): Promise<SealingReport> {
    const total = { done: 0, failed: 0 };
    for (const c of CONTACTS) {
      const r = await this.pass(tenantId, c, c.plain, (v) => ({
        value: contactSeal.seal(c.name, tenantId, v, this.keys),
        hash: c.hash ? contactSeal.hash(v, this.keys) : null,
      }));
      total.done += r.done;
      total.failed += r.failed;
    }
    return total;
  }

  async rekey(tenantId: string): Promise<SealingReport> {
    const total = { done: 0, failed: 0 };
    for (const c of SEALED_COLUMNS) {
      const ctx = c.context(tenantId);
      const r = await this.pass(tenantId, c, staleWhere(valueOf(c), this.keys), (v) =>
        // A plain contact that merely starts like a sealed value is left to `sealContacts`.
        isSealed(v)
          ? { value: encryptField(decryptField(v, this.keys, ctx), this.keys, ctx), hash: null }
          : null,
      );
      total.done += r.done;
      total.failed += r.failed;
    }
    const u = await this.rekeyUsers(tenantId);
    return { done: total.done + u.done, failed: total.failed + u.failed };
  }

  /**
   * The second factors of the organisation's members: a person's account belongs to no
   * organisation, and only that person may change it (row-level security), so each is written
   * in its own context.
   */
  private async rekeyUsers(tenantId: string): Promise<SealingReport> {
    const out = { done: 0, failed: 0 };
    const stale = await this.db.withTenantForRetention(
      tenantId,
      async (tx) =>
        (
          await sql<{
            id: string;
            // `staleWhere` matches it with LIKE, which a null never matches.
            totp_secret_enc: string;
          }>`
          SELECT u.id, u.totp_secret_enc FROM users u
          WHERE EXISTS (SELECT 1 FROM tenant_members m WHERE m.user_id = u.id AND m.tenant_id = ${tenantId})
            AND ${staleWhere(sql`u.totp_secret_enc`, this.keys)}`.execute(tx)
        ).rows,
    );
    for (const u of stale) {
      const ctx = SEALED.totp(u.id.toLowerCase());
      let sealed: string;
      try {
        sealed = encryptField(decryptField(u.totp_secret_enc, this.keys, ctx), this.keys, ctx);
      } catch {
        out.failed++;
        continue;
      }
      await this.db.withUser(u.id.toLowerCase(), (tx) =>
        sql`UPDATE users SET totp_secret_enc = ${sealed}
            WHERE id = ${u.id} AND totp_secret_enc = ${u.totp_secret_enc}`.execute(tx),
      );
      out.done++;
    }
    return out;
  }

  /**
   * Every row of `c` matching `where`, in key order, a batch per transaction: each value is
   * changed by `next` and written back if nobody changed it meanwhile. A value that cannot be
   * opened is counted and left as it is.
   */
  private async pass(
    tenantId: string,
    c: Column,
    where: RawBuilder<unknown>,
    next: (value: string) => { value: string; hash: string | null } | null,
  ): Promise<SealingReport> {
    const out = { done: 0, failed: 0 };
    let after: unknown[] | null = null;
    for (;;) {
      const n = await this.db.withTenantForRetention(tenantId, async (tx) => {
        const rows = await this.batch(tx, tenantId, c, where, after);
        const last = rows.at(-1);
        if (!last) return 0;
        after = c.key.map((k) => last[k]);
        const changed: { k: unknown[]; old: string; value: string; hash: string | null }[] = [];
        for (const r of rows) {
          try {
            const n = next(r.value);
            if (n) changed.push({ k: c.key.map((k) => r[k]), old: r.value, ...n });
          } catch {
            out.failed++;
          }
        }
        if (changed.length) out.done += await this.write(tx, c, changed);
        return rows.length;
      });
      if (n < BATCH) return out;
    }
  }

  private async batch(
    tx: MssqlTx,
    tenantId: string,
    c: Column,
    where: RawBuilder<unknown>,
    after: unknown[] | null,
  ): Promise<Row[]> {
    const keyCols = sql.join(c.key.map((k) => sql`t.${sql.ref(k)}`));
    const [k1, k2] = c.key;
    const page = !after
      ? sql`1 = 1`
      : k2
        ? sql`(t.${sql.ref(k1)} > ${after[0]} OR (t.${sql.ref(k1)} = ${after[0]} AND t.${sql.ref(k2)} > ${after[1]}))`
        : sql`t.${sql.ref(k1)} > ${after[0]}`;
    const res = await sql<Row>`
      SELECT TOP (${BATCH}) ${keyCols}, ${valueOf(c)} AS value
      FROM ${sql.table(c.table)} t
      WHERE t.tenant_id = ${tenantId} AND ${where} AND ${page}
      ORDER BY ${keyCols}`.execute(tx);
    return res.rows.filter((r) => typeof r.value === 'string');
  }

  private async write(
    tx: MssqlTx,
    c: Column,
    rows: { k: unknown[]; old: string; value: string; hash: string | null }[],
  ): Promise<number> {
    const [k1, k2] = c.key;
    const json = JSON.stringify(
      rows.map((r) => ({ k1: r.k[0], k2: r.k[1] ?? null, old: r.old, v: r.value, h: r.hash })),
    );
    const k2Type = k2 === 'row_no' ? sql`int` : sql`uniqueidentifier`;
    const set = c.member
      ? sql`${sql.ref(c.column)} = JSON_MODIFY(t.${sql.ref(c.column)}, ${'$.' + c.member}, j.v)`
      : c.hash
        ? // Sealing again keeps the hash (the index root does not change).
          sql`${sql.ref(c.column)} = j.v, ${sql.ref(c.hash)} = COALESCE(j.h, t.${sql.ref(c.hash)})`
        : sql`${sql.ref(c.column)} = j.v`;
    const res = await sql<{ n: number }>`
      UPDATE t SET ${set}
      FROM ${sql.table(c.table)} t
      JOIN OPENJSON(${json}) WITH (
        k1 nvarchar(100), k2 nvarchar(100), old nvarchar(max), v nvarchar(max), h varchar(64)
      ) j ON t.${sql.ref(k1)} = ${k1 === 'tenant_id' || k1 === 'id' || k1 === 'import_id' ? sql`TRY_CAST(j.k1 AS uniqueidentifier)` : sql`j.k1`}
        ${k2 ? sql`AND t.${sql.ref(k2)} = TRY_CAST(j.k2 AS ${k2Type})` : sql``}
        AND ${valueOf(c)} = j.old;
      SELECT @@ROWCOUNT AS n;`.execute(tx);
    return Number(res.rows[0]?.n ?? 0);
  }
}
