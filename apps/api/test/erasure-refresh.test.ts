import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { JobsService } from '../src/jobs/jobs.service.js';
import { ERASURE_REFRESH_WINDOW_MS, PrivacyService } from '../src/privacy/privacy.service.js';

/**
 * The refresh of the analysis model after an erasure (I4): erasures close together share one
 * refresh that starts after all of them, and one that comes while a refresh runs (which may have
 * read the tables already) gets a refresh of its own, never swallowed by a job id already used.
 */
describe('refresh of the analysis model after an erasure', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const make = () => {
    const { REDIS_URL: _redis, ...env } = process.env;
    const jobs = new JobsService(loadConfig(env), 'api');
    const privacy = new PrivacyService(
      null as never,
      null as never,
      null as never,
      null as never,
      jobs,
      null as never,
    );
    return { jobs, privacy };
  };

  it('with Redis: erasures in one window share a refresh after them; a later one gets its own', async () => {
    const { jobs, privacy } = make();
    vi.spyOn(jobs, 'inline', 'get').mockReturnValue(false);
    const offered = vi.spyOn(jobs, 'offer').mockResolvedValue(true);
    const t0 =
      Math.ceil(Date.UTC(2026, 11, 3, 10) / ERASURE_REFRESH_WINDOW_MS) * ERASURE_REFRESH_WINDOW_MS;
    // Two erasures 9 s apart, in one window: one id, and the refresh starts after the second.
    const at = [t0, t0 + 9000, t0 + ERASURE_REFRESH_WINDOW_MS, t0 + 7 * 86_400_000];
    for (const now of at) await privacy.refreshAnalysis(now);
    const opts = offered.mock.calls.map((c) => {
      expect(c.slice(0, 2)).toEqual(['bi.refresh', { force: true }]);
      return c[2]!;
    });
    expect(opts[0]!.jobId).toBe(opts[1]!.jobId);
    expect(t0 + opts[0]!.delayMs!).toBeGreaterThan(at[1]!);
    expect(t0 + opts[0]!.delayMs!).toBe(at[1]! + opts[1]!.delayMs!);
    // One made once that refresh may have started: an id of its own (BullMQ ignores an id it
    // still keeps, a running job's or a failed one's for a week).
    expect(new Set(opts.map((o) => o.jobId)).size).toBe(3);
    for (const [k, o] of opts.entries()) {
      expect(o.delayMs).toBeGreaterThan(0);
      // Each starts after the end of its window, so after every erasure that shares it.
      expect(Math.floor((at[k]! + o.delayMs!) / ERASURE_REFRESH_WINDOW_MS)).toBeGreaterThan(
        Math.floor(at[k]! / ERASURE_REFRESH_WINDOW_MS),
      );
    }
    expect(at[2]! + opts[2]!.delayMs!).toBeGreaterThan(t0 + opts[0]!.delayMs!);
  });

  it('without Redis: runs at once, and again for an erasure made while it runs', async () => {
    vi.useFakeTimers();
    const { jobs, privacy } = make();
    const starts: number[] = [];
    const releases: (() => void)[] = [];
    jobs.register('bi.refresh', async (d) => {
      expect(d).toEqual({ force: true });
      starts.push(Date.now());
      await new Promise<void>((r) => releases.push(r));
    });

    await privacy.refreshAnalysis();
    await vi.advanceTimersByTimeAsync(10);
    expect(starts).toHaveLength(1);
    // A second erasure while the first refresh runs (it may have read the tables already).
    await vi.advanceTimersByTimeAsync(1000);
    const second = Date.now();
    await privacy.refreshAnalysis();
    releases[0]!();
    await vi.advanceTimersByTimeAsync(10);
    expect(starts).toHaveLength(2);
    expect(starts[1]).toBeGreaterThanOrEqual(second);
    releases[1]!();
    await vi.advanceTimersByTimeAsync(10);
  });
});
