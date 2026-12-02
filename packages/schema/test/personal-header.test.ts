import { describe, expect, it } from 'vitest';
import { headerLooksPersonal } from '../src/sampling.js';

describe('a sample column that looks personal from its header', () => {
  it('names, contacts, identity numbers and addresses, in Spanish and English', () => {
    for (const h of [
      'Nombre',
      'Apellidos',
      'first_name',
      'Last Name',
      'Surname',
      'Teléfono',
      'Tel',
      'Teléfono móvil',
      'Celular',
      'Mobile phone',
      'WhatsApp',
      'E-mail',
      'Correo electrónico',
      'mail',
      'DNI',
      'Cédula',
      'Nº de documento',
      'Documento de identidad',
      'CI',
      'RUT',
      'NIT',
      'Passport number',
      'National ID',
      'Fecha de nacimiento',
      'Date of birth',
      'DOB',
      'Dirección',
      'Domicilio',
      'Street address',
      'Calle',
      'Código postal',
      'ZIP',
      'Latitud',
      'lng',
    ])
      expect(headerLooksPersonal(h), h).toBe(true);
  });

  it('not what describes the unit without identifying it', () => {
    for (const h of [
      'Región',
      'Ciudad',
      'Provincia',
      'Edad',
      'Sexo',
      'Estrato',
      'Segment',
      'Zipped',
      'Relation',
      'Total',
      'Category',
      'Cluster',
      'Hotel',
    ])
      expect(headerLooksPersonal(h), h).toBe(false);
  });
});
