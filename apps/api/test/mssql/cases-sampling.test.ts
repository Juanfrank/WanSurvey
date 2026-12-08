import { randomUUID } from 'node:crypto';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CasesStore } from '../../src/cases/cases-store.mssql.js';
import { createOwnerDb } from '../../src/db/mssql/owner-schema.js';
import { MssqlDatabase } from '../../src/db/mssql/database.js';
import { runMssqlMigrations } from '../../src/db/mssql/migrate.js';
import { caseRow, casesTx, sampleTx, seedCases, type SeedCase } from './tx.js';

/**
 * Cases on SQL Server (mssql/0003): bulk loads through OPENJSON, assignment and claiming under
 * concurrency, the append-only history, and isolation by organisation, through the transactions
 * the services use. Runs only where a SQL Server is given (see isolation.test.ts).
 */
const ADMIN = process.env.MSSQL_ADMIN_URL;
const APP = process.env.MSSQL_URL;

describe.skipIf(!ADMIN || !APP)('SQL Server: cases', () => {
  let app: MssqlDatabase;
  const cases = new CasesStore();
  const stamp = Date.now().toString(36);
  const t = (name: string) => ({
    id: randomUUID(),
    slug: `${name}-${stamp}`,
    project: randomUUID(),
  });
  const a = t('ca');
  const b = t('cb');
  const sup = randomUUID();
  const people = [randomUUID(), randomUUID(), randomUUID()];

  beforeAll(async () => {
    await runMssqlMigrations(ADMIN!, APP!);
    app = new MssqlDatabase(APP!, { max: 8 });
    const owner = createOwnerDb<Record<string, never>>(ADMIN!, { max: 1 });
    try {
      for (const x of [a, b]) {
        await sql`INSERT INTO tenants (id, name, slug) VALUES (${x.id}, ${x.slug}, ${x.slug})`.execute(
          owner,
        );
        await sql`INSERT INTO projects (id, tenant_id, status, name, code) VALUES (${x.project}, ${x.id}, 'active', 'P', ${'P-' + x.slug})`.execute(
          owner,
        );
      }
      for (const [i, id] of [sup, ...people].entries()) {
        await sql`INSERT INTO users (id, email, name) VALUES (${id}, ${`u${i}-${stamp}@example.org`}, ${`U${i}`})`.execute(
          owner,
        );
        await sql`INSERT INTO tenant_members (id, tenant_id, user_id, status) VALUES (${randomUUID()}, ${a.id}, ${id}, 'active')`.execute(
          owner,
        );
      }
    } finally {
      await owner.destroy();
    }
  });
  afterAll(async () => {
    await app?.destroy();
  });

  const load = (n: number, prefix: string, extra: Partial<SeedCase> = {}) =>
    app.withTenant(a.id, (tx) =>
      seedCases(
        tx,
        a.id,
        a.project,
        Array.from({ length: n }, (_, i) => ({
          externalId: `${prefix}-${i}`,
          sample: { region: i % 2 ? 'norte' : 'sur', n: i },
          priority: i % 3,
          contacts: [{ type: 'phone', value: `+5025550${String(i).padStart(4, '0')}` }],
          ...extra,
        })),
      ),
    );
  const count = (project = a.project) =>
    app.withTenant(a.id, (tx) => casesTx(tx, a.id).countCases({ projectId: project }));
  const held = async (userId: string) =>
    (await app.withTenant(a.id, (tx) => casesTx(tx, a.id).heldTotals(a.project))).find(
      (h) => h.userId === userId,
    )?.n ?? 0;

  it('loads thousands of cases and their contacts, and skips an external id already there', async () => {
    const ids = await load(3000, `big-${stamp}`);
    expect(ids).toHaveLength(3000);
    const n = await app.withTenant(a.id, (tx) =>
      tx
        .selectFrom('contacts')
        .select(sql<number>`COUNT(*)`.as('n'))
        .where('case_id', 'in', ids.slice(0, 5))
        .executeTakeFirstOrThrow(),
    );
    expect(n.n).toBe(5);
    const before = await count();
    const made = await app.withTenant(a.id, (tx) =>
      sampleTx(tx, a.id).insertCases(a.project, [
        { externalId: 'new-one', questionnaireId: null, sample: {}, samplePii: null },
        { externalId: `big-${stamp}-7`, questionnaireId: null, sample: {}, samplePii: null },
      ]),
    );
    expect(made.map((m) => m.externalId)).toEqual(['new-one']);
    expect(await count()).toBe(before + 1);
  });

  it('allows one case per external id with no questionnaire, and the same id under another', async () => {
    const q1 = randomUUID();
    const owner = createOwnerDb<Record<string, never>>(ADMIN!, { max: 1 });
    try {
      await sql`INSERT INTO questionnaires (id, tenant_id, project_id, name, draft) VALUES (${q1}, ${a.id}, ${a.project}, 'Q', '{}')`.execute(
        owner,
      );
    } finally {
      await owner.destroy();
    }
    const ext = `dup-${stamp}`;
    const insert = (qid: string | null) =>
      app.withTenant(a.id, (tx) =>
        sampleTx(tx, a.id).insertCases(a.project, [
          { externalId: ext, questionnaireId: qid, sample: {}, samplePii: null },
        ]),
      );
    expect(await insert(null)).toHaveLength(1);
    expect(await insert(null)).toHaveLength(0);
    expect(await insert(q1)).toHaveLength(1);
    expect(await insert(q1)).toHaveLength(0);
  });

  it('keeps a sample field personal once any load says so', async () => {
    const fields = (pii: boolean) =>
      app.withTenant(a.id, (tx) =>
        sampleTx(tx, a.id).upsertFields(a.project, [
          { field: 'telefono', type: 'text', pii },
          { field: 'region', type: 'text', pii: false },
        ]),
      );
    await fields(true);
    await fields(false);
    const list = await app.withTenant(a.id, (tx) => casesTx(tx, a.id).fields(a.project));
    const by = Object.fromEntries(list.map((f) => [f.name, f.pii]));
    expect(by).toMatchObject({ telefono: true, region: false });
    expect(list.filter((f) => f.name === 'telefono')).toHaveLength(1);
  });

  it('assigns, leaves cases already held alone, and unassigns', async () => {
    const ids = (await load(6, `asg-${stamp}`)).slice(0, 4);
    const assign = (
      caseIds: string[],
      userId: string | null,
      only: { statuses?: string[]; unassigned?: boolean } = {},
    ) => app.withTenant(a.id, (tx) => casesTx(tx, a.id).assign(a.project, caseIds, userId, only));
    expect(await assign(ids, people[0]!)).toHaveLength(4);
    expect(await assign(ids, people[0]!)).toHaveLength(0);
    const c = await app.withTenant(a.id, (tx) => caseRow(tx, a.project, ids[0]!));
    expect(c).toMatchObject({ status: 'assigned' });
    expect(c!.assigned_to?.toLowerCase()).toBe(people[0]);
    expect(c!.assigned_at).toBeInstanceOf(Date);
    // Only unassigned ones: none of these qualify.
    expect(await assign(ids, people[1]!, { unassigned: true })).toHaveLength(0);
    expect(await assign(ids.slice(0, 2), null)).toHaveLength(2);
    const back = await app.withTenant(a.id, (tx) => caseRow(tx, a.project, ids[0]!));
    expect(back).toMatchObject({ status: 'fresh', assigned_to: null, assigned_at: null });
    expect(await held(people[0]!)).toBe(2);
  });

  it('gives each case to one supervisor when two assign the same free cases at once', async () => {
    const ids = await load(40, `race-${stamp}`);
    const go = (userId: string) =>
      app.withTenant(a.id, (tx) =>
        casesTx(tx, a.id).assign(a.project, ids, userId, {
          unassigned: true,
          statuses: ['fresh'],
        }),
      );
    const [r1, r2] = await Promise.all([go(people[1]!), go(people[2]!)]);
    expect(r1.length + r2.length).toBe(40);
    expect((await held(people[1]!)) + (await held(people[2]!))).toBeGreaterThanOrEqual(40);
  });

  it('lets one person claim a case when many try at once', async () => {
    const [id] = await load(1, `claim-${stamp}`);
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        app.withTenant(a.id, (tx) => casesTx(tx, a.id).claim(a.project, id!, people[i % 3]!)),
      ),
    );
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    expect(
      await app.withTenant(a.id, (tx) =>
        casesTx(tx, a.id).claim(a.project, randomUUID(), people[0]!),
      ),
    ).toBeNull();
  });

  it('keeps the case history append-only: no privilege for the application, a trigger for the owner', async () => {
    const [id] = await load(1, `hist-${stamp}`);
    await app.withTenant(a.id, (tx) =>
      cases.addEvents(tx, a.id, sup, [{ caseId: id!, type: 'note', details: { text: 'ok' } }]),
    );
    await expect(
      app.withTenant(a.id, (tx) =>
        tx.updateTable('case_events').set({ type: 'x' }).where('case_id', '=', id!).execute(),
      ),
    ).rejects.toThrow(/permission was denied/i);
    await expect(
      app.withTenant(a.id, (tx) => sql`DELETE FROM case_events WHERE case_id = ${id}`.execute(tx)),
    ).rejects.toThrow(/permission was denied/i);
    const owner = createOwnerDb<Record<string, never>>(ADMIN!, { max: 1 });
    try {
      await expect(
        sql`UPDATE case_events SET type = 'x' WHERE case_id = ${id}`.execute(owner),
      ).rejects.toThrow(/append-only/);
    } finally {
      await owner.destroy();
    }
  });

  it('shows another organisation nothing, and refuses its writes', async () => {
    expect(
      await app.withTenant(b.id, (tx) => casesTx(tx, b.id).cases({ projectId: a.project })),
    ).toEqual([]);
    await expect(
      app.withTenant(b.id, (tx) => seedCases(tx, a.id, a.project, [{ externalId: 'evil' }])),
    ).rejects.toThrow();
  });
});
