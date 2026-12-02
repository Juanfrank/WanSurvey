import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { AnalysisService } from '../src/analysis/analysis.service.js';

/** The analysis tables kept in memory between requests. */
describe('analysis cache', () => {
  it('is kept per organisation: the same project id and stamp elsewhere builds its own', async () => {
    let loads = 0;
    const svc = new AnalysisService({
      load: async () => ({ loaded: ++loads }),
      table: () => ({ columns: [], rows: [] }),
    } as never);
    const tx = (tenantId: string) =>
      ({ dataStamp: async () => 'same-stamp', connection: () => ({ tenantId }) }) as never;
    const table = (t: unknown) =>
      (svc as unknown as { table(t: unknown, p: string, q: object): Promise<unknown> }).table(
        t,
        'p1',
        {},
      );
    const a = await table(tx('tenant-a'));
    expect(await table(tx('tenant-a'))).toBe(a);
    expect(loads).toBe(1);
    expect(await table(tx('tenant-b'))).not.toBe(a);
    expect(loads).toBe(2);
  });
});
