import 'reflect-metadata';
import { describe, expect, it } from 'vitest';
import { GeoService } from '../src/geo/geo.service.js';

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
});
