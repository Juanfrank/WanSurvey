import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ExportsService } from '../../src/exports/exports.service.js';
import { EXPORTS_REPO, type ExportsRepo } from '../../src/exports/exports-repo.js';
import type { ExportStorage, StorageWriter } from '../../src/exports/storage.js';
import { heartbeat, LostClaim } from '../../src/jobs/claims.js';
import { SWEEP_OFFER_WINDOW_MS, SWEEP_REPO, type SweepRepo } from '../../src/jobs/sweep-repo.js';
import { PAPI_REPO, type NewPage, type PapiRepo } from '../../src/papi/papi-repo.js';
import { createQuestionnaire } from './fixtures.js';
import {
  bootstrap,
  configured,
  createProject,
  createTenant,
  createUser,
  type MssqlTestApp,
} from './harness.js';

/** Export files in memory; `hold` lets a test stop a worker just before its file is complete. */
class MemoryStorage implements ExportStorage {
  readonly files = new Map<string, Buffer>();
  hold?: (key: string) => Promise<void>;

  create(key: string): StorageWriter {
    const parts: Buffer[] = [];
    let size = 0;
    return {
      get size() {
        return size;
      },
      write: async (chunk) => {
        parts.push(Buffer.from(chunk));
        size += chunk.length;
      },
      done: async () => {
        await this.hold?.(key);
        this.files.set(key, Buffer.concat(parts));
      },
      // As Blob Storage does: whatever is at the key goes.
      abort: async () => {
        this.files.delete(key);
      },
    };
  }

  async open(key: string) {
    const b = this.files.get(key)!;
    return { stream: Readable.from([b]), size: b.length };
  }

  async remove(key: string) {
    this.files.delete(key);
  }
}

/**
 * Fenced claims of exports and scanned batches (I5): a job is taken again only once its worker's
 * heartbeat is stale, and a worker whose job was taken again writes nothing more (no `done` or
 * `failed` over the new owner's, no file deleted under it, no pages of the new owner deleted).
 * Also the sweeper's offers, one job id per pass (I4).
 */
describe.skipIf(!configured)('SQL Server: fenced job claims', () => {
  let t: MssqlTestApp;
  const storage = new MemoryStorage();
  let tenantId: string;
  let project: string;
  let questionnaire: string;
  let user: string;
  let exportsRepo: ExportsRepo;
  let papi: PapiRepo;

  beforeAll(async () => {
    t = await bootstrap({ exportStorage: storage });
    const tenant = await createTenant(t.owner);
    tenantId = tenant.id;
    project = await createProject(t.owner, tenantId);
    questionnaire = await createQuestionnaire(t.owner, tenantId, project, { publish: true });
    user = (await createUser(t.owner, tenantId, [{ role: 'project_manager', projectId: project }]))
      .id;
    exportsRepo = t.app.get(EXPORTS_REPO);
    papi = t.app.get(PAPI_REPO);
  }, 60_000);
  afterAll(async () => {
    await t?.close();
  });

  /** A queued export, made without its job (the test runs the workers itself). */
  const queuedExport = async () => {
    const id = randomUUID();
    await sql`INSERT INTO exports (id, tenant_id, project_id, questionnaire_id, requested_by, options)
      VALUES (${id}, ${tenantId}, ${project}, ${questionnaire}, ${user}, ${JSON.stringify({ format: 'csv' })})`.execute(
      t.owner,
    );
    return id;
  };
  const row = async (table: 'exports' | 'papi_scan_batches', id: string) =>
    (
      await sql<Record<string, unknown>>`SELECT * FROM ${sql.raw(table)} WHERE id = ${id}`.execute(
        t.owner,
      )
    ).rows[0]!;
  /** As if the worker holding the job stopped renewing its claim an hour ago. */
  const goStale = (table: 'exports' | 'papi_scan_batches', id: string) =>
    sql`UPDATE ${sql.raw(table)} SET heartbeat_at = DATEADD(hour, -1, SYSDATETIMEOFFSET()),
          started_at = DATEADD(hour, -2, SYSDATETIMEOFFSET()) WHERE id = ${id}`.execute(t.owner);

  /** Starts worker A on the export and stops it just before its file is complete. */
  const startHeld = async (svc: ExportsService, id: string) => {
    let reached!: (key: string) => void;
    const at = new Promise<string>((r) => (reached = r));
    let go!: (fail?: Error) => void;
    const gate = new Promise<void>((ok, no) => (go = (e) => (e ? no(e) : ok())));
    storage.hold = (key) => {
      storage.hold = undefined;
      reached(key);
      return gate;
    };
    const a = svc.build(tenantId, id);
    const keyA = await at;
    return { a, keyA, go };
  };

  it('a worker whose export was taken again does not mark it done or keep its file', async () => {
    const svc = t.app.get(ExportsService);
    const id = await queuedExport();
    const { a, keyA, go } = await startHeld(svc, id);
    expect((await row('exports', id)).status).toBe('running');
    // While A is alive (fresh heartbeat), nobody else takes it.
    await svc.build(tenantId, id);
    expect((await row('exports', id)).attempts).toBe(1);

    // A's worker looks lost: B takes the export and finishes it.
    await goStale('exports', id);
    await svc.build(tenantId, id);
    const done = await row('exports', id);
    expect(done).toMatchObject({ status: 'done', attempts: 2 });
    const keyB = done.storage_key as string;
    expect(keyB).not.toBe(keyA);
    expect(keyB.startsWith(`${tenantId}/${id}/`)).toBe(true);
    expect(storage.files.has(keyB)).toBe(true);

    // A finishes late: nothing it writes lands, and its own file goes.
    go();
    await a;
    expect(await row('exports', id)).toMatchObject({
      status: 'done',
      storage_key: keyB,
      claim_token: done.claim_token,
    });
    expect(storage.files.has(keyB)).toBe(true);
    expect(storage.files.has(keyA)).toBe(false);
  });

  it('a worker whose export was taken again neither fails it nor deletes the new file', async () => {
    const svc = t.app.get(ExportsService);
    const id = await queuedExport();
    const { a, go } = await startHeld(svc, id);
    await goStale('exports', id);
    await svc.build(tenantId, id);
    const done = await row('exports', id);
    expect(done.status).toBe('done');

    // A's upload fails after B finished: its abort and its failure touch nothing of B's.
    go(new Error('storage away'));
    await a;
    expect(await row('exports', id)).toMatchObject({
      status: 'done',
      error: null,
      storage_key: done.storage_key,
    });
    expect(storage.files.has(done.storage_key as string)).toBe(true);
  });

  it('writes of a stale claim land nowhere, and the heartbeat keeps a long export its own', async () => {
    const id = await queuedExport();
    const a = (await exportsRepo.inTenant(tenantId, (x) => x.claimExport(id)))!;
    expect(a.claimToken).toMatch(/^[0-9a-f-]{36}$/);
    // Running for two hours, still alive: renewing its claim keeps it from being taken.
    await sql`UPDATE exports SET started_at = DATEADD(hour, -2, SYSDATETIMEOFFSET()),
      heartbeat_at = DATEADD(hour, -1, SYSDATETIMEOFFSET()) WHERE id = ${id}`.execute(t.owner);
    const hb = heartbeat(
      'test',
      () => exportsRepo.inTenant(tenantId, (x) => x.beatExport(id, a.claimToken!)),
      30,
    );
    try {
      await new Promise((r) => setTimeout(r, 300));
      expect(await exportsRepo.inTenant(tenantId, (x) => x.claimExport(id))).toBeNull();
      expect(hb.lost).toBe(false);
    } finally {
      hb.stop();
    }
    // A beat already under way when it stopped lands first.
    await new Promise((r) => setTimeout(r, 200));

    // Its worker gone silent: taken again, under a new claim.
    await goStale('exports', id);
    const b = (await exportsRepo.inTenant(tenantId, (x) => x.claimExport(id)))!;
    expect(b).toMatchObject({ attempts: 2 });
    expect(b.claimToken).not.toBe(a.claimToken);
    const stale = heartbeat(
      'test',
      () => exportsRepo.inTenant(tenantId, (x) => x.beatExport(id, a.claimToken!)),
      30,
    );
    await new Promise((r) => setTimeout(r, 200));
    stale.stop();
    expect(stale.lost).toBe(true);
    expect(() => stale.check()).toThrow(LostClaim);

    const file = {
      fileName: 'a.csv',
      contentType: 'text/csv',
      storageKey: 'k/a',
      size: 1,
      rows: 1,
    };
    await exportsRepo.inTenant(tenantId, async (x) => {
      expect(await x.finishExport(id, a.claimToken!, file)).toBe(false);
      expect(await x.requeueExport(id, a.claimToken!)).toBe(false);
      expect(await x.failExport(id, a.claimToken!, 'late')).toBe(false);
    });
    expect(await row('exports', id)).toMatchObject({ status: 'running', attempts: 2 });
    await exportsRepo.inTenant(tenantId, async (x) => {
      expect(await x.finishExport(id, b.claimToken!, { ...file, storageKey: 'k/b' })).toBe(true);
      // Ended: not even its owner writes again.
      expect(await x.failExport(id, b.claimToken!, 'late')).toBe(false);
    });
    expect(await row('exports', id)).toMatchObject({ status: 'done', storage_key: 'k/b' });
  });

  it('a worker whose scanned batch was taken again cannot store, delete or end anything', async () => {
    const id = randomUUID();
    await sql`INSERT INTO papi_scan_batches (id, tenant_id, project_id, uploaded_by, file_name, pdf)
      VALUES (${id}, ${tenantId}, ${project}, ${user}, 'lote.pdf', ${Buffer.from('%PDF')})`.execute(
      t.owner,
    );
    const page = (n: number): NewPage => ({
      id: randomUUID(),
      batchId: id,
      formId: null,
      pageNo: n,
      formPage: null,
      problem: 'no_code',
      transform: null,
      width: 1,
      height: 1,
      image: Buffer.from('png'),
    });
    const pages = async () =>
      (
        await sql<{ page_no: number }>`SELECT page_no FROM papi_scan_pages WHERE batch_id = ${id}
          ORDER BY page_no`.execute(t.owner)
      ).rows.map((r) => r.page_no);

    const a = (await papi.inTenant(tenantId, (tx) => tx.claimBatch(id)))!;
    expect(a).toMatchObject({ status: 'running', attempts: 1 });
    await papi.inTenant(tenantId, (tx) => tx.clearPages(id, a.claimToken!));
    await papi.inTenant(tenantId, (tx) => tx.insertPages(id, a.claimToken!, [page(1)]));
    // Alive: nobody else takes it, however long it has been running.
    await sql`UPDATE papi_scan_batches SET started_at = DATEADD(hour, -2, SYSDATETIMEOFFSET())
      WHERE id = ${id}`.execute(t.owner);
    expect(await papi.inTenant(tenantId, (tx) => tx.holdsBatch(id, a.claimToken!))).toBe(true);
    expect(await papi.inTenant(tenantId, (tx) => tx.claimBatch(id))).toBeNull();

    // A's worker looks lost: B takes the batch and reads it again from the start.
    await goStale('papi_scan_batches', id);
    const b = (await papi.inTenant(tenantId, (tx) => tx.claimBatch(id)))!;
    expect(b).toMatchObject({ attempts: 2 });
    expect(b.claimToken).not.toBe(a.claimToken);
    await papi.inTenant(tenantId, (tx) => tx.clearPages(id, b.claimToken!));
    await papi.inTenant(tenantId, (tx) => tx.insertPages(id, b.claimToken!, [page(1), page(2)]));

    // A, late: nothing it does lands.
    await expect(
      papi.inTenant(tenantId, (tx) => tx.insertPages(id, a.claimToken!, [page(3)])),
    ).rejects.toBeInstanceOf(LostClaim);
    await expect(
      papi.inTenant(tenantId, (tx) => tx.clearPages(id, a.claimToken!)),
    ).rejects.toBeInstanceOf(LostClaim);
    await expect(
      papi.inTenant(tenantId, (tx) => tx.fenceBatch(id, a.claimToken!)),
    ).rejects.toBeInstanceOf(LostClaim);
    expect(await papi.inTenant(tenantId, (tx) => tx.failBatch(id, a.claimToken!, 'late'))).toBe(
      false,
    );
    expect(await papi.inTenant(tenantId, (tx) => tx.finishBatch(id, a.claimToken!, 1))).toBe(false);
    expect(await pages()).toEqual([1, 2]);
    expect(await row('papi_scan_batches', id)).toMatchObject({ status: 'running', attempts: 2 });

    expect(await papi.inTenant(tenantId, (tx) => tx.finishBatch(id, b.claimToken!, 2))).toBe(true);
    // Done: A's failure does not overwrite it.
    expect(await papi.inTenant(tenantId, (tx) => tx.failBatch(id, a.claimToken!, 'late'))).toBe(
      false,
    );
    expect(await row('papi_scan_batches', id)).toMatchObject({
      status: 'done',
      pages: 2,
      pdf: null,
    });
  });

  it('the sweeper offers a job left behind under a new job id in every window', async () => {
    const sweeper: SweepRepo = t.app.get(SWEEP_REPO);
    const waiting = await queuedExport();
    await sql`UPDATE exports SET created_at = DATEADD(hour, -1, SYSDATETIMEOFFSET())
      WHERE id = ${waiting}`.execute(t.owner);
    // Running for hours with a fresh heartbeat: alive, not offered.
    const alive = await queuedExport();
    await sql`UPDATE exports SET status = 'running', attempts = 1,
      started_at = DATEADD(hour, -3, SYSDATETIMEOFFSET()), heartbeat_at = SYSDATETIMEOFFSET()
      WHERE id = ${alive}`.execute(t.owner);
    // Silent for an hour: lost, offered.
    const lost = await queuedExport();
    await sql`UPDATE exports SET status = 'running', attempts = 1,
      started_at = DATEADD(hour, -3, SYSDATETIMEOFFSET()),
      heartbeat_at = DATEADD(hour, -1, SYSDATETIMEOFFSET()) WHERE id = ${lost}`.execute(t.owner);

    const base = Math.floor(Date.now() / SWEEP_OFFER_WINDOW_MS) * SWEEP_OFFER_WINDOW_MS;
    const passes: Awaited<ReturnType<SweepRepo['sweepTenant']>>[] = [];
    for (const at of [base, base + 5 * 60_000, base + SWEEP_OFFER_WINDOW_MS])
      passes.push(await sweeper.sweepTenant(tenantId, new Date(at)));
    const ids = (k: number, e: string) =>
      passes[k]!.offers.filter((o) => o.data.exportId === e).map((o) => o.id);
    expect(ids(0, alive)).toEqual([]);
    expect(ids(0, lost)).toHaveLength(1);
    expect(ids(0, waiting)).toHaveLength(1);
    expect(ids(0, waiting)[0]).toMatch(new RegExp(`^${waiting}\\.sweep0\\.`));
    // The same id within a window (BullMQ keeps one copy waiting), a new one in the next.
    expect(ids(1, waiting)).toEqual(ids(0, waiting));
    expect(ids(2, waiting)[0]).not.toBe(ids(0, waiting)[0]);
    expect(ids(2, lost)[0]).not.toBe(ids(0, lost)[0]);
  });
});
