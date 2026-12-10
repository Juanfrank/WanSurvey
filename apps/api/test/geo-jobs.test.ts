import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { GeocodeJobRow } from '../src/cases/cases-repo.js';
import { GEOCODE_STALE_MS, GeoService } from '../src/geo/geo.service.js';
import { GeocoderBusyError } from '../src/geo/geocoder.js';

/**
 * The repository's geocoding run, kept as the table keeps it: one row per project, taken by a
 * run, counted only while that run holds it. Two services over one store stand for two processes.
 */
function store() {
  const rows = new Map<string, GeocodeJobRow>();
  const saved: { id: string; point: unknown }[] = [];
  const tx = {
    geocodeJob: async (p: string) => rows.get(p) ?? null,
    claimGeocodeJob: async (p: string, runId: string, total: number, staleBefore: Date) => {
      const r = rows.get(p);
      if (r && !r.finishedAt && r.heartbeatAt > staleBefore) return false;
      const now = new Date();
      rows.set(p, {
        runId,
        total,
        done: 0,
        found: 0,
        notFound: 0,
        failed: 0,
        error: null,
        startedAt: now,
        heartbeatAt: now,
        finishedAt: null,
      });
      return true;
    },
    recordGeocode: async (
      p: string,
      runId: string,
      step: { found?: number; notFound?: number; failed?: number; error?: string },
      finished = false,
    ) => {
      const r = rows.get(p);
      if (!r || r.runId !== runId || r.finishedAt) return false;
      r.found += step.found ?? 0;
      r.notFound += step.notFound ?? 0;
      r.failed += step.failed ?? 0;
      r.done += (step.found ?? 0) + (step.notFound ?? 0) + (step.failed ?? 0);
      if (step.error !== undefined) r.error = step.error;
      r.heartbeatAt = new Date();
      if (finished) r.finishedAt = new Date();
      return true;
    },
    setGeocode: async (id: string, point: unknown) => {
      saved.push({ id, point });
    },
  };
  return {
    rows,
    saved,
    repo: { inTenant: async (_t: string, fn: (t: typeof tx) => unknown) => fn(tx) } as never,
  };
}

describe('geocoding runs', () => {
  it('wait and ask again when the geocoder is busy, instead of failing the address', async () => {
    vi.useFakeTimers();
    try {
      let refusals = 2;
      const s = store();
      const geo = new GeoService(s.repo, {
        name: 'stub',
        geocode: async () => {
          if (refusals-- > 0) throw new GeocoderBusyError();
          return { lat: 1, lng: 2, quality: 'house' };
        },
      } as never);
      expect(await geo.start('t', 'p', [{ id: 'c1', value: 'Lima' }])).toMatchObject({
        running: true,
        total: 1,
      });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await geo.status('t', 'p')).toMatchObject({
        running: false,
        done: 1,
        found: 1,
        failed: 0,
        error: null,
      });
      expect(s.saved).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('are one per project whatever process asks: a second start is refused, any process sees it', async () => {
    const s = store();
    let answer!: () => void;
    const slow = {
      name: 'stub',
      geocode: () => new Promise((ok) => (answer = () => ok(null))),
    } as never;
    const a = new GeoService(s.repo, slow);
    const b = new GeoService(s.repo, slow);
    expect(await a.start('t', 'p', [{ id: 'c1', value: 'Lima' }])).not.toBeNull();
    // Another process: refused, and it sees the run of the first.
    expect(await b.start('t', 'p', [{ id: 'c1', value: 'Lima' }])).toBeNull();
    expect(await b.status('t', 'p')).toMatchObject({ running: true, total: 1, done: 0 });
    answer();
    await vi.waitFor(async () => expect((await b.status('t', 'p'))?.running).toBe(false));
    expect(await b.status('t', 'p')).toMatchObject({ done: 1, notFound: 1 });
    // Once it is over, a new one may start.
    expect(await b.start('t', 'p', [])).not.toBeNull();
  });

  it('let a new run take over a run that went quiet; the old one stops without writing', async () => {
    const s = store();
    let answer!: () => void;
    const geo = new GeoService(s.repo, {
      name: 'stub',
      geocode: () => new Promise((ok) => (answer = () => ok({ lat: 1, lng: 2, quality: 'x' }))),
    } as never);
    await geo.start('t', 'p', [{ id: 'old', value: 'Lima' }]);
    // Its process died long ago, as far as anyone can tell.
    s.rows.get('p')!.heartbeatAt = new Date(Date.now() - GEOCODE_STALE_MS - 1000);
    expect(await geo.status('t', 'p')).toMatchObject({
      running: false,
      error: 'The run stopped before it finished',
    });
    const other = new GeoService(s.repo, {
      name: 'stub',
      geocode: async () => null,
    } as never);
    expect(await other.start('t', 'p', [{ id: 'new', value: 'Cusco' }])).not.toBeNull();
    await vi.waitFor(async () => expect((await other.status('t', 'p'))?.running).toBe(false));
    // The old run wakes up: it no longer holds the project and writes nothing.
    answer();
    await new Promise((r) => setTimeout(r, 10));
    expect(s.saved.map((x) => x.id)).toEqual(['new']);
    expect(await other.status('t', 'p')).toMatchObject({ total: 1, done: 1, notFound: 1 });
  });
});
