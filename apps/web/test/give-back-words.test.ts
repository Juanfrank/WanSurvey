import { describe, expect, it } from 'vitest';
import { catalogue } from '../src/i18n-catalogue.js';

/** Every leaf of a catalogue, as [dotted key, text]. */
function leaves(o: unknown, prefix = ''): [string, string][] {
  if (typeof o === 'string') return [[prefix, o]];
  if (!o || typeof o !== 'object') return [];
  return Object.entries(o).flatMap(([k, v]) => leaves(v, prefix ? `${prefix}.${k}` : k));
}

describe('"devolver" has one meaning', () => {
  it('in Spanish it is only an interview sent back to whoever did it (review)', () => {
    const uses = leaves(catalogue.es)
      .filter(([, text]) => /devolv|devuelv|devuelt/i.test(text))
      .map(([key]) => key);
    // A case leaving a device is "quitar del dispositivo"; a case back to the pool is "liberar".
    for (const key of [
      'device.returnCase',
      'device.leave.clear',
      'cases.detail.release',
      'cati.skip',
      'apiError.NOT_RELEASABLE',
    ])
      expect(uses, key).not.toContain(key);
    const other = uses.filter(
      (k) =>
        !/return|review|interviews_approve|reject|keys|openInterviews|closeWarn|reopen|PATH_INCOMPLETE|NO_INTERVIEWER/i.test(
          k,
        ),
    );
    expect(other).toEqual([]);
  });
});
