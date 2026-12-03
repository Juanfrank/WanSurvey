import { describe, expect, it } from 'vitest';
import { boundedScan, RULE_SCAN_MAX } from '../src/cases/cases.service.js';
import type { CasesTx } from '../src/cases/cases-repo.js';
import { MAX_PAGE, pageParam } from '../src/common/paging.js';
import { range } from '../src/sampling/sampling.service.js';

/** Bounds on lists and scans (audit L9, L18, L19). */
describe('list limits', () => {
  it('range finds the smallest and largest of more values than a spread can pass (L19)', () => {
    const xs = Array.from({ length: 200_000 }, (_, i) => (i === 123_456 ? 0.001 : 0.5 + i / 1e7));
    expect(() => Math.min(...xs)).toThrow(RangeError);
    expect(range(xs)).toEqual({ min: 0.001, max: 0.5 + 199_999 / 1e7 });
    expect(
      range(
        new Map([
          ['a', 3],
          ['b', 1],
        ]).values(),
      ),
    ).toEqual({ min: 1, max: 3 });
  });

  it('a page number is at most MAX_PAGE (L18)', () => {
    expect(pageParam().parse(undefined)).toBe(1);
    expect(pageParam().parse(String(MAX_PAGE))).toBe(MAX_PAGE);
    expect(pageParam().safeParse(String(MAX_PAGE + 1)).success).toBe(false);
  });

  it('a rule filter over more than RULE_SCAN_MAX cases is refused before any is read (L9)', async () => {
    const tx = (n: number) => ({ countCases: () => Promise.resolve(n) }) as unknown as CasesTx;
    await expect(boundedScan(tx(RULE_SCAN_MAX), { projectId: 'p' })).resolves.toBeUndefined();
    await expect(boundedScan(tx(RULE_SCAN_MAX + 1), { projectId: 'p' })).rejects.toMatchObject({
      status: 422,
      response: { code: 'FILTER_TOO_BROAD', max: RULE_SCAN_MAX },
    });
  });
});
