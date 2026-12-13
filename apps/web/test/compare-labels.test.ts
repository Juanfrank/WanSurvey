import i18next from 'i18next';
import { describe, expect, it } from 'vitest';
import { compareFieldLabel } from '../src/designer/compareLabels.js';
import { designerEs } from '../src/designer/i18n.es.js';

/** The fields of a version comparison read in words, not as paths. */
describe('compared fields', () => {
  it('names each step of the path and the language in the interface language', async () => {
    const t = i18next.createInstance();
    await t.init({ lng: 'es', resources: { es: { translation: { designer: designerEs } } } });
    const label = (c: Parameters<typeof compareFieldLabel>[1]) => compareFieldLabel(t.t, c, 'es');
    expect(
      label({ kind: 'text', field: 'options[3].label', lang: 'en', before: 'EN', after: '' }),
    ).toBe('Opción 3 · etiqueta · inglés');
    expect(label({ kind: 'text', field: 'text', lang: 'es', before: 'a', after: 'b' })).toBe(
      'Texto · español',
    );
    expect(label({ kind: 'logic', field: 'skips[1].when', before: null, after: 'A == 1' })).toBe(
      'Salto 1 · condición',
    );
    // A field with no name of its own still reads.
    expect(label({ kind: 'value', field: 'newThing', before: null, after: '1' })).toBe('NewThing');
  });
});
