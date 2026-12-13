import { describe, expect, it } from 'vitest';
import { invitationMail, mailLanguage } from '../src/users/invitation-mail.js';

const base = {
  language: 'es' as const,
  organisation: 'Instituto de Estadística',
  inviter: 'Marta Díaz',
  invitee: 'Ana Torres',
  inviteeEmail: 'ana@example.org',
  roles: [{ role: 'interviewer' as const, project: 'Encuesta de Hogares' }],
  link: 'https://survey.example.org/accept-invitation?token=abc',
  existingAccount: false,
  microsoft: false,
  days: 7,
};

/** The invitation e-mail says who invites, to which organisation, as what and where. */
describe('invitation e-mail', () => {
  it('is written in the organisation’s language, Spanish by default', () => {
    expect(mailLanguage(undefined)).toBe('es');
    expect(mailLanguage('es-PE')).toBe('es');
    expect(mailLanguage('en-GB')).toBe('en');
    expect(mailLanguage('pt')).toBe('es');
  });

  it('names the organisation, who invites, the role and the project', () => {
    const m = invitationMail(base);
    expect(m.subject).toBe('Invitación a Instituto de Estadística en WanSurvey');
    expect(m.text).toBe(
      [
        'Hola, Ana Torres:',
        '',
        'Marta Díaz le invitó a Instituto de Estadística en WanSurvey, la aplicación de encuestas de la organización.',
        '',
        'Su rol:',
        '- Entrevistador en el proyecto «Encuesta de Hogares»',
        '',
        'Para aceptar, abra este enlace antes de 7 días y elija su contraseña:',
        base.link,
        '',
        'Si no esperaba esta invitación, puede ignorar este correo o escribir a Marta Díaz.',
      ].join('\n'),
    );
  });

  it('in English, for an existing account, with roles across the organisation', () => {
    const m = invitationMail({
      ...base,
      language: 'en',
      existingAccount: true,
      roles: [
        { role: 'supervisor', project: null },
        { role: 'reviewer', project: 'Panel' },
      ],
    });
    expect(m.subject).toBe('You have been added to Instituto de Estadística on WanSurvey');
    expect(m.text).toContain('Marta Díaz has invited you to Instituto de Estadística');
    expect(m.text).toContain(
      'Your roles:\n- Supervisor across the organisation\n- Reviewer in the project “Panel”',
    );
    expect(m.text).toContain('confirm with your password within 7 days');
  });

  it('greets without a name when only the address is known, and says how to sign in with Microsoft', () => {
    const m = invitationMail({
      ...base,
      inviter: null,
      invitee: 'ana@example.org',
      microsoft: true,
    });
    expect(m.text.startsWith('Hola:\n')).toBe(true);
    expect(m.text).toContain('Instituto de Estadística le invitó a WanSurvey');
    expect(m.text).toContain('«Ingresar con Microsoft» con su cuenta de trabajo (ana@example.org)');
    expect(m.text).not.toContain('escribir a');
  });
});
