import { describe, expect, it } from 'vitest';
import { suggestMapping } from '../src/cases/sample-mapping.js';

const personal = (headers: string[]) =>
  Object.fromEntries(
    suggestMapping(headers).columns.map((c, i) => [
      headers[i],
      c.kind === 'sample' ? c.pii : c.kind,
    ]),
  );

describe('suggested mapping: personal columns', () => {
  it('suggests names, dates of birth, document numbers and postcodes as personal', () => {
    expect(
      personal([
        'first_name',
        'Fecha de nacimiento',
        'DOB',
        'Cédula',
        'documento_identidad',
        'national_id',
        'RUT',
        'zip',
        'codigo_postal',
        'calle',
      ]),
    ).toEqual({
      first_name: true,
      'Fecha de nacimiento': true,
      DOB: true,
      Cédula: true,
      documento_identidad: true,
      national_id: true,
      RUT: true,
      zip: true,
      codigo_postal: true,
      calle: true,
    });
  });

  it('leaves analysis variables and look-alike words alone', () => {
    // Age, city and region drive eligibility, strata and quotas: the person decides.
    expect(personal(['age', 'city', 'region', 'zipped', 'trust_level', 'language'])).toEqual({
      age: false,
      city: false,
      region: false,
      zipped: false,
      trust_level: false,
      language: false,
    });
  });

  it('ticks beforehand the columns a contact is not made from: messaging, ID and position', () => {
    expect(personal(['WhatsApp', 'CI', 'Nº documento', 'Latitud', 'Ciudad', 'Estrato'])).toEqual({
      WhatsApp: true,
      CI: true,
      'Nº documento': true,
      Latitud: true,
      Ciudad: false,
      Estrato: false,
    });
  });
});

describe('suggested mapping: the case id', () => {
  const idOf = (headers: string[], sample: string[][] = []) =>
    headers[suggestMapping(headers, sample).columns.findIndex((c) => c.kind === 'externalId')];

  it('knows ids named after the household or the dwelling', () => {
    expect(idOf(['id_hogar', 'jefe', 'ciudad'])).toBe('id_hogar');
    expect(idOf(['ciudad', 'hogar_id'])).toBe('hogar_id');
    expect(idOf(['N° vivienda', 'ciudad'])).toBe('N° vivienda');
    expect(idOf(['Folio', 'ciudad'])).toBe('Folio');
    // A person's own number is personal data, not the case's id.
    expect(idOf(['national_id', 'ciudad'])).toBeUndefined();
  });

  it('proposes the first column of distinct values when none is named as an id', () => {
    const sample = [
      ['Lima', 'H-1', 'x'],
      ['Lima', 'H-2', 'x'],
      ['Cusco', 'H-3', 'y'],
    ];
    expect(idOf(['ciudad', 'vivienda', 'tipo'], sample)).toBe('vivienda');
    // Not with a value missing, nor with one repeated.
    const gaps = [
      ['Lima', 'H-1'],
      ['Lima', ''],
    ];
    expect(idOf(['ciudad', 'vivienda'], gaps)).toBeUndefined();
  });
});
