import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createMssqlDb } from '../../src/db/mssql/connection.js';
import { runMssqlMigrations } from '../../src/db/mssql/migrate.js';
import { seedDemoData } from '../../src/db/seed-demo.js';
import { seed } from '../../src/db/seed.js';
import { ADMIN_URL, APP_URL, configured } from './harness.js';

/**
 * The demo seeds (`pnpm db:seed`, `pnpm db:seed-demo`), in a database of their own: the demo
 * organisation's slug is fixed and the single-organisation seed wants an empty installation.
 */
describe.skipIf(!configured)('SQL Server: demo seeds', () => {
  const name = `ws_seed_${Date.now().toString(36)}`;
  const at = (url: string, database: string) => {
    const u = new URL(url);
    u.pathname = `/${database}`;
    return u.toString();
  };
  const master = createMssqlDb<Record<string, never>>(at(ADMIN_URL ?? 'mssql://x@y/z', 'master'), {
    max: 1,
  });
  const adminUrl = ADMIN_URL ? at(ADMIN_URL, name) : '';
  const appUrl = APP_URL ? at(APP_URL, name) : '';
  let owner: ReturnType<typeof createMssqlDb<Record<string, never>>>;
  const count = async (q: ReturnType<typeof sql<{ n: number }>>) =>
    (await q.execute(owner)).rows[0]?.n;

  beforeAll(async () => {
    await sql.raw(`CREATE DATABASE [${name}]`).execute(master);
    await runMssqlMigrations(adminUrl, appUrl);
    owner = createMssqlDb<Record<string, never>>(adminUrl, { max: 2 });
  });
  afterAll(async () => {
    await owner.destroy();
    await sql
      .raw(`ALTER DATABASE [${name}] SET SINGLE_USER WITH ROLLBACK IMMEDIATE`)
      .execute(master);
    await sql.raw(`DROP DATABASE [${name}]`).execute(master);
    await master.destroy();
  });

  it('seeds the demo organisations once, then the demo fieldwork', async () => {
    const password = 'Demo-Password-2026!';
    await seed(adminUrl, password);
    expect(await count(sql<{ n: number }>`SELECT COUNT(*) AS n FROM tenants`)).toBe(2);
    expect(
      await count(sql<{ n: number }>`SELECT COUNT(*) AS n FROM cases c
        JOIN tenants t ON t.id = c.tenant_id WHERE t.slug = 'demo'`),
    ).toBe(50);
    // A second run does nothing.
    await seed(adminUrl, password);
    expect(await count(sql<{ n: number }>`SELECT COUNT(*) AS n FROM tenants`)).toBe(2);
    // With no "demo" but other organisations, the single-organisation seed refuses.
    await sql`UPDATE tenants SET slug = 'demo-renamed' WHERE slug = 'demo'`.execute(owner);
    await expect(seed(adminUrl, password, { singleTenant: true })).rejects.toThrow(
      /already has an organisation/,
    );
    await sql`UPDATE tenants SET slug = 'demo' WHERE slug = 'demo-renamed'`.execute(owner);

    await seedDemoData(adminUrl, password, 8);
    const interviews = await count(sql<{ n: number }>`SELECT COUNT(*) AS n FROM interviews i
      JOIN tenants t ON t.id = i.tenant_id WHERE t.slug = 'demo'`);
    expect(interviews).toBeGreaterThanOrEqual(8);
  });
});
