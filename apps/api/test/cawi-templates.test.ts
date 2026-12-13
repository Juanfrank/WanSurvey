import { describe, expect, it } from 'vitest';
import {
  defaultTemplate,
  emptyFields,
  renderTemplate,
  templateProblems,
} from '../src/cawi/templates.js';

const vars = (sample: Record<string, unknown>) => ({
  case: sample,
  link: 'https://s.test/s/x',
  unsubscribe: 'https://s.test/u/x',
  senders: { project: 'Encuesta de Hogares', org: 'Instituto de Estadística' },
});

/** The wording of web-survey e-mails: placeholders, their fallbacks and who sends. */
describe('e-mail templates', () => {
  it('the default greets with a word of its own when the case has no first name', () => {
    const t = defaultTemplate('invitation', 'es');
    expect(renderTemplate(t, vars({ nombre: 'Rosa' })).body).toMatch(
      /^Estimado\(a\) participante:\n\nInstituto de Estadística le invita a participar en la encuesta «Encuesta de Hogares»\./,
    );
    expect(renderTemplate(t, vars({ first_name: 'Ana' })).body).toMatch(/^Estimado\(a\) Ana:/);
    expect(
      renderTemplate(defaultTemplate('reminder', 'en'), vars({ first_name: ' ' })).body,
    ).toMatch(/^Dear participant,\n\nA few days ago Instituto de Estadística invited you/);
    expect(emptyFields(t, {})).toEqual([]);
  });

  it('says which fields without a fallback a case has no value for', () => {
    const t = {
      subject: 'Hola {{case.first_name}}',
      body: '{{ case.city }} {{case.zone|su zona}}',
    };
    expect(emptyFields(t, { city: 'Lima' })).toEqual(['first_name']);
    expect(emptyFields(t, { first_name: '', city: null })).toEqual(['first_name', 'city']);
    expect(renderTemplate(t, vars({})).body).toBe(' su zona');
  });

  it('accepts the project and organisation names, and a fallback only for a sample field', () => {
    const ok = {
      subject: '{{project.name}}',
      body: '{{org.name}} {{case.x|y}} {{link}} {{unsubscribe}}',
    };
    expect(templateProblems(ok)).toEqual([]);
    expect(
      templateProblems({ subject: '{{org.name|x}}', body: '{{link}} {{unsubscribe}} {{foo}}' }),
    ).toEqual(['org.name|x', 'foo']);
  });
});
