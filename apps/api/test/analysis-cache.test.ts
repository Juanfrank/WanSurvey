import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import {
  ByteLru,
  Coalescer,
  estimateBytes,
  estimateListBytes,
} from '../src/analysis/analysis-cache.js';
import { AnalysisService } from '../src/analysis/analysis.service.js';
import { DatasetService } from '../src/analysis/dataset.service.js';

const MB = 1024 * 1024;

/** A service over a fake dataset reader that counts its reads and the tables built. */
function service(opts: { mb?: number; size?: number; slow?: Promise<void> } = {}) {
  const calls = { loads: 0, tables: [] as string[] };
  const svc = new AnalysisService(
    {
      load: async () => {
        calls.loads++;
        await opts.slow;
        return {
          loaded: calls.loads,
          compiled: { questionnaire: { languages: ['es', 'en'], defaultLanguage: 'es' } },
          interviews: [],
          blob: 'x'.repeat(opts.size ?? 10),
        };
      },
      table: (_d: unknown, lang: string) => {
        calls.tables.push(lang);
        return { columns: [], rows: [], lang };
      },
    } as never,
    { ANALYSIS_CACHE_MB: opts.mb ?? 256 },
  );
  const table = (t: unknown, q: object = {}, project = 'p1') =>
    (
      svc as unknown as {
        table(t: unknown, p: string, q: object): Promise<{ data: unknown; table: unknown }>;
      }
    ).table(t, project, q);
  return { svc, calls, table };
}

const tx = (tenantId: string, stamp = 'same-stamp') =>
  ({ dataStamp: async () => stamp, connection: () => ({ tenantId }) }) as never;

describe('byte-bounded LRU', () => {
  it('evicts the least recently used until the bytes fit', () => {
    const c = new ByteLru<string>(100);
    c.set('a', 'A', 40);
    c.set('b', 'B', 40);
    expect(c.get('a')).toBe('A'); // a is now the most recent
    c.set('c', 'C', 40);
    expect(c.get('b')).toBeUndefined();
    expect(c.get('a')).toBe('A');
    expect(c.get('c')).toBe('C');
    expect(c.bytes).toBe(80);
    expect(c.size).toBe(2);
  });

  it('does not keep a value larger than the whole budget, and drops the old one under its key', () => {
    const c = new ByteLru<string>(100);
    c.set('a', 'A', 10);
    c.set('b', 'B', 10);
    expect(c.set('b', 'big', 101)).toBe(false);
    expect(c.get('b')).toBeUndefined();
    expect(c.get('a')).toBe('A');
    expect(c.bytes).toBe(10);
  });

  it('re-counts a value that grows, evicting others first', () => {
    const c = new ByteLru<string>(100);
    c.set('a', 'A', 30);
    c.set('b', 'B', 30);
    expect(c.resize('a', 80)).toBe(true);
    expect(c.get('b')).toBeUndefined();
    expect(c.bytes).toBe(80);
    expect(c.resize('a', 200)).toBe(false);
    expect(c.size).toBe(0);
    expect(c.bytes).toBe(0);
    expect(c.resize('missing', 1)).toBe(false);
  });

  it('keeps nothing with a budget of 0', () => {
    const c = new ByteLru<string>(0);
    expect(c.set('a', 'A', 1)).toBe(false);
    expect(c.size).toBe(0);
  });
});

describe('coalescing', () => {
  it('runs one build for concurrent requests of the same key, and again once it ends', async () => {
    const c = new Coalescer<number>();
    let runs = 0;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const build = async () => {
      runs++;
      await gate;
      return runs;
    };
    const all = [c.run('k', build), c.run('k', build), c.run('k', build)];
    const other = c.run('j', async () => -1);
    expect(c.pending).toBe(2);
    release();
    expect(await Promise.all(all)).toEqual([1, 1, 1]);
    expect(await other).toBe(-1);
    expect(runs).toBe(1);
    expect(c.pending).toBe(0);
    expect(await c.run('k', build)).toBe(2);
  });

  it('gives every waiter the failure, and does not remember it', async () => {
    const c = new Coalescer<number>();
    let n = 0;
    const failing = async () => {
      n++;
      throw new Error('down');
    };
    const [a, b] = await Promise.allSettled([c.run('k', failing), c.run('k', failing)]);
    expect(a.status).toBe('rejected');
    expect(b.status).toBe('rejected');
    expect(n).toBe(1);
    expect(await c.run('k', async () => 7)).toBe(7);
  });
});

describe('estimated bytes', () => {
  it('grows with the data and walks deep nesting without recursion', () => {
    expect(estimateBytes('x'.repeat(1000))).toBeGreaterThan(2000);
    expect(estimateBytes({ a: [1, 2, 3] })).toBeLessThan(estimateBytes({ a: [1, 2, 3, 4, 5, 6] }));
    let deep: unknown = 1;
    for (let i = 0; i < 100_000; i++) deep = [deep];
    expect(estimateBytes(deep)).toBeGreaterThan(100_000);
  });
});

/** The analysis tables kept in memory between requests. */
describe('analysis cache', () => {
  it('is kept per organisation: the same project id and stamp elsewhere builds its own', async () => {
    const { calls, table } = service();
    const a = await table(tx('tenant-a'));
    expect((await table(tx('tenant-a'))).data).toBe(a.data);
    expect(calls.loads).toBe(1);
    expect((await table(tx('tenant-b'))).data).not.toBe(a.data);
    expect(calls.loads).toBe(2);
  });

  it('reads the data once for every label language and `where`; unknown languages use the default', async () => {
    const { calls, table } = service();
    const t = tx('tenant-a');
    const es = await table(t);
    expect(calls.tables).toEqual(['es']);
    // Made-up languages are the default one: no read, no new table.
    for (const lang of ['aa', 'ab', 'zz-ZZ', 'es'])
      expect((await table(t, { lang })).table).toBe(es.table);
    const en = await table(t, { lang: 'en' });
    expect((en.table as { lang: string }).lang).toBe('en');
    expect(calls.tables).toEqual(['es', 'en']);
    expect(calls.loads).toBe(1);
    // The filters that decide the data do read again, written one way only.
    await table(t, { approvedOnly: true });
    await table(t, { approvedOnly: true, lang: 'xx' });
    await table(t, { approvedOnly: false });
    expect(calls.loads).toBe(2);
  });

  it('replaces the data of an older stamp instead of keeping both', async () => {
    const { svc, calls, table } = service();
    await table(tx('tenant-a', 's1'));
    await table(tx('tenant-a', 's2'));
    await table(tx('tenant-a', 's2'));
    expect(calls.loads).toBe(2);
    expect((svc as unknown as { cache: ByteLru<unknown> }).cache.size).toBe(1);
  });

  it('shares one read among concurrent requests', async () => {
    let release!: () => void;
    const { calls, table } = service({ slow: new Promise<void>((r) => (release = r)) });
    const t = tx('tenant-a');
    const waiting = [table(t), table(t, { lang: 'en' }), table(t, { lang: 'aa' })];
    await new Promise((r) => setTimeout(r, 5));
    release();
    const done = await Promise.all(waiting);
    expect(calls.loads).toBe(1);
    expect(done[1]!.data).toBe(done[0]!.data);
    expect(done[2]!.table).toBe(done[0]!.table);
  });

  it('computes data larger than the budget for each request without keeping it', async () => {
    const { svc, calls, table } = service({ mb: 1, size: 2 * MB });
    const a = await table(tx('tenant-a'));
    expect(a.table).toBeDefined();
    await table(tx('tenant-a'));
    expect(calls.loads).toBe(2);
    expect((svc as unknown as { cache: ByteLru<unknown> }).cache.bytes).toBe(0);
  });

  it('keeps the data when its table alone would not fit, and builds the table again', async () => {
    const calls = { loads: 0, tables: 0 };
    const svc = new AnalysisService(
      {
        load: async () => {
          calls.loads++;
          return {
            compiled: { questionnaire: { languages: ['es'], defaultLanguage: 'es' } },
            interviews: [],
          };
        },
        table: () => {
          calls.tables++;
          return { columns: [], rows: [['x'.repeat(MB)]] };
        },
      } as never,
      { ANALYSIS_CACHE_MB: 1 },
    );
    const table = (svc as unknown as { table(t: unknown, p: string, q: object): Promise<unknown> })
      .table;
    await table.call(svc, tx('tenant-a'), 'p1', {});
    await table.call(svc, tx('tenant-a'), 'p1', {});
    expect(calls).toEqual({ loads: 1, tables: 2 });
  });

  it('estimates a long list from a sample, close to walking all of it', () => {
    const rows = Array.from({ length: 5000 }, (_, i) => [i, `answer ${i % 7}`, null]);
    const all = estimateBytes(rows);
    const sampled = estimateListBytes(rows);
    expect(Math.abs(sampled - all) / all).toBeLessThan(0.05);
  });
});

describe('dataset read in pages', () => {
  it('reads every page and counts an interview read twice (submitted again) once', async () => {
    const pages = [
      {
        interviews: [
          { id: 'a', v: 1 },
          { id: 'b', v: 1 },
        ],
        after: { at: '1', id: 'b' },
      },
      {
        interviews: [
          { id: 'c', v: 1 },
          { id: 'a', v: 2 },
        ],
        after: { at: '2', id: 'a' },
      },
      { interviews: [{ id: 'd', v: 1 }], after: null },
    ];
    const asked: unknown[] = [];
    const tx = {
      questionnairesWithVersions: async () => [{ id: 'q' }],
      latestVersion: async () => ({ id: 'v', name: 'Q', compiled: {}, tz: 'UTC' }),
      readInterviews: async (...args: unknown[]) => {
        asked.push(args[4]);
        return pages[asked.length - 1];
      },
    };
    const ds = new DatasetService();
    ds.loadPage = 2;
    const d = await ds.load(tx as never, 'p1', {});
    expect(d.interviews).toEqual([
      { id: 'a', v: 2 },
      { id: 'b', v: 1 },
      { id: 'c', v: 1 },
      { id: 'd', v: 1 },
    ]);
    expect(asked).toEqual([
      { after: null, size: 2 },
      { after: { at: '1', id: 'b' }, size: 2 },
      { after: { at: '2', id: 'a' }, size: 2 },
    ]);
  });
});
