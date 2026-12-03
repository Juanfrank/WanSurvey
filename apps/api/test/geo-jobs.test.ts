import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import { GeoService } from '../src/geo/geo.service.js';
import { GeocoderBusyError } from '../src/geo/geocoder.js';

/** The background geocoding jobs, as kept in the API process. */
describe('geocoding jobs', () => {
  it('belong to an organisation: the same project id elsewhere sees none', async () => {
    const geo = new GeoService(
      { inTenant: async () => undefined } as never,
      { name: 'stub', geocode: async () => null } as never,
    );
    const project = '0190c1a2-0000-7000-8000-000000000001';
    geo.start('0190c1a2-0000-7000-8000-00000000000a', project, [{ id: 'c1', value: 'Lima' }]);
    expect(geo.status('0190C1A2-0000-7000-8000-00000000000A', project)).toMatchObject({
      total: 1,
    });
    expect(geo.status('0190c1a2-0000-7000-8000-00000000000b', project)).toBeNull();
  });

  it('wait and ask again when the geocoder is busy, instead of failing the address', async () => {
    vi.useFakeTimers();
    try {
      let refusals = 2;
      const saved: unknown[] = [];
      const geo = new GeoService(
        {
          inTenant: async (_t: string, fn: (r: unknown) => unknown) =>
            fn({ setGeocode: (_id: string, p: unknown) => saved.push(p) }),
        } as never,
        {
          name: 'stub',
          geocode: async () => {
            if (refusals-- > 0) throw new GeocoderBusyError();
            return { lat: 1, lng: 2, quality: 'house' };
          },
        } as never,
      );
      const job = geo.start('t', 'p', [{ id: 'c1', value: 'Lima' }]);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(job).toMatchObject({ running: false, found: 1, failed: 0 });
      expect(saved).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});
