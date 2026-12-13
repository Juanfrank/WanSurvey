import { describe, expect, it } from 'vitest';
import { emptyFieldsIn, fillTemplate } from '../src/cawi/templateText.js';

const senders = { project: 'Encuesta de Hogares', org: 'Instituto de Estadística' };

/** The e-mail preview fills the wording as the server does and finds the gaps a case would leave. */
describe('e-mail wording preview', () => {
  it('fills sample fields, their fallbacks, the senders and masks the links', () => {
    expect(
      fillTemplate(
        'Estimado(a) {{case.first_name|participante}}: {{org.name}} · {{project.name}} {{link}}',
        { nombre: 'Rosa' },
        senders,
      ),
    ).toBe(
      'Estimado(a) participante: Instituto de Estadística · Encuesta de Hogares https://…/s/••••••',
    );
    expect(fillTemplate('Hola {{ case.first_name }}', { first_name: 'Ana' }, senders)).toBe(
      'Hola Ana',
    );
  });

  it('names the fields used without a fallback that the case has no value for', () => {
    const text = 'Hola {{case.first_name}} de {{case.city}} {{case.zone|su zona}}';
    expect(emptyFieldsIn(text, { city: 'Lima' })).toEqual(['first_name']);
    expect(emptyFieldsIn(text, { first_name: 'Ana', city: 'Lima' })).toEqual([]);
  });
});
