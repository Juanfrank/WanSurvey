import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { AuditStore } from '../audit/audit-store.mssql.js';
import { isUuid } from '../db/common.js';
import { MssqlDatabase } from '../db/mssql/database.js';
import { instant } from '../db/mssql/instant.js';
import { SessionsStore } from './sessions-store.mssql.js';

/**
 * An operator's command for an incident (docs/operations.md, "Incident response"): ends every
 * session and revokes every API key of one organisation, or of all of them, at once. People sign
 * in again (their passwords and Microsoft accounts are untouched); integrations need new keys.
 * Each organisation's revocation is one transaction with its audit entry (`auth.access_revoked`,
 * with the reason given and the counts). `--dry-run` only counts.
 *
 *   node dist/auth/revoke-access.js --org <slug or id> --reason "<why>" [--dry-run]
 *   node dist/auth/revoke-access.js --all --reason "<why>" [--dry-run]
 *
 * It connects as the application (DATABASE_URL): row-level security confines each step to its
 * organisation, as for the application itself.
 */
export interface RevokeOutcome {
  tenantId: string;
  sessions: number;
  apiKeys: number;
}

export async function revokeAccess(
  db: MssqlDatabase,
  opts: { tenantIds: string[]; reason: string; dryRun: boolean; operator?: string | null },
): Promise<RevokeOutcome[]> {
  const sessions = new SessionsStore();
  const audit = new AuditStore();
  const out: RevokeOutcome[] = [];
  for (const tenantId of opts.tenantIds) {
    out.push(
      await db.withTenant(tenantId, async (tx) => {
        const now = new Date();
        const sessionCount = await sessions.revokeTenant(tx, opts.dryRun, now);
        const live = await tx
          .selectFrom('api_keys')
          .select((eb) => eb.fn.countAll<number>().as('n'))
          .where('revoked_at', 'is', null)
          .executeTakeFirst();
        let apiKeys = Number(live?.n ?? 0);
        if (!opts.dryRun) {
          const res = await tx
            .updateTable('api_keys')
            .set({ revoked_at: instant(now) })
            .where('revoked_at', 'is', null)
            .executeTakeFirst();
          apiKeys = Number(res.numUpdatedRows);
          await audit.record(tx, tenantId, {
            action: 'auth.access_revoked',
            actorUserId: null,
            targetType: 'tenant',
            targetId: tenantId,
            details: {
              reason: opts.reason,
              sessions: sessionCount,
              apiKeys,
              by: 'operator',
              ...(opts.operator ? { operator: opts.operator } : {}),
            },
          });
        }
        return { tenantId, sessions: sessionCount, apiKeys };
      }),
    );
  }
  return out;
}

const USAGE = `Ends every session and revokes every API key of one organisation, or of all.

  node dist/auth/revoke-access.js --org <slug or id> --reason "<why>" [--dry-run]
  node dist/auth/revoke-access.js --all --reason "<why>" [--dry-run]

  --org       the organisation (its slug or id)
  --all       every organisation of the database
  --reason    why, recorded in each organisation's audit log (required)
  --operator  who runs it, recorded too (default: the USER of the shell)
  --dry-run   only count what would be revoked

Needs DATABASE_URL (the application's connection).`;

export async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: {
      org: { type: 'string' },
      all: { type: 'boolean', default: false },
      reason: { type: 'string' },
      operator: { type: 'string' },
      'dry-run': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });
  if (values.help) {
    console.log(USAGE);
    return 0;
  }
  const url = process.env.DATABASE_URL;
  const reason = values.reason?.trim();
  if (!url || !reason || !!values.org === values.all) {
    console.error(
      !url
        ? 'DATABASE_URL is required\n'
        : !reason
          ? '--reason is required\n'
          : 'Give --org or --all\n',
    );
    console.error(USAGE);
    return 2;
  }
  const db = new MssqlDatabase(url, { max: 2, appName: 'wansurvey-revoke-access' });
  try {
    let tenantIds: string[];
    if (values.all) tenantIds = await db.allTenantIdsForOperator();
    else {
      const org = (values.org ?? '').trim().toLowerCase();
      const all = await db.allTenantIdsForOperator();
      const id = isUuid(org) ? (all.includes(org) ? org : null) : await db.tenantIdBySlug(org);
      if (!id) {
        console.error(`No organisation ${values.org}`);
        return 1;
      }
      tenantIds = [id];
    }
    const dryRun = values['dry-run'];
    const outcome = await revokeAccess(db, {
      tenantIds,
      reason,
      dryRun,
      operator: values.operator ?? process.env.USER ?? null,
    });
    for (const o of outcome)
      console.log(
        `${o.tenantId}: ${o.sessions} session(s), ${o.apiKeys} API key(s) ${dryRun ? 'would be revoked' : 'revoked'}`,
      );
    const total = outcome.reduce((n, o) => ({ s: n.s + o.sessions, k: n.k + o.apiKeys }), {
      s: 0,
      k: 0,
    });
    console.log(
      `${dryRun ? 'Dry run: nothing changed. ' : ''}${outcome.length} organisation(s), ${total.s} session(s), ${total.k} API key(s).`,
    );
    return 0;
  } finally {
    await db.destroy();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e: unknown) => {
      console.error(e);
      process.exit(1);
    },
  );
}
