import type { Role } from '@wansurvey/schema';

/**
 * The names of the roles as the interface shows them (`team.roleNames` in the web's
 * translations), for the invitation e-mail, which the server writes without the interface.
 */
const ROLE_NAMES: Record<'es' | 'en', Record<Role, string>> = {
  es: {
    owner: 'Propietario',
    admin: 'Administrador',
    project_manager: 'Gerente de proyecto',
    supervisor: 'Supervisor',
    reviewer: 'Revisor',
    interviewer: 'Entrevistador',
    client_viewer: 'Cliente (solo lectura)',
  },
  en: {
    owner: 'Owner',
    admin: 'Administrator',
    project_manager: 'Project manager',
    supervisor: 'Supervisor',
    reviewer: 'Reviewer',
    interviewer: 'Interviewer',
    client_viewer: 'Client (read-only)',
  },
};

/**
 * The language of an organisation's e-mails to its people: Spanish unless the organisation works
 * in English (its default language, the one its new projects start in). The invitee has no
 * language of their own yet: they have never signed in.
 */
export const mailLanguage = (defaultLanguage: string | null | undefined): 'es' | 'en' =>
  defaultLanguage?.toLowerCase().startsWith('en') ? 'en' : 'es';

export interface InvitationFacts {
  language: 'es' | 'en';
  /** The organisation's name, as its people know it. */
  organisation: string;
  /** Who invited (null: an integration key, no person). */
  inviter: string | null;
  /** The invitee's name; their address when nobody gave one. */
  invitee: string;
  inviteeEmail: string;
  /** Each role given, with the project it is for (null: the whole organisation). */
  roles: { role: Role; project: string | null }[];
  link: string;
  /** The account exists already: it confirms with its password, it does not choose one. */
  existingAccount: boolean;
  /** Access is by Microsoft sign-in (no passwords in this installation). */
  microsoft: boolean;
  /** How long the link lasts. */
  days: number;
}

/**
 * The invitation e-mail, in the organisation's language: who invites, to which organisation, with
 * which role and in which project, then the link and how long it lasts. A message that says only
 * "you have been invited to WanSurvey" reads as spam to someone who has never heard of it.
 */
export function invitationMail(f: InvitationFacts): { subject: string; text: string } {
  const es = f.language === 'es';
  const names = ROLE_NAMES[f.language];
  const roleLine = (r: InvitationFacts['roles'][number]) =>
    r.project
      ? es
        ? `${names[r.role]} en el proyecto «${r.project}»`
        : `${names[r.role]} in the project “${r.project}”`
      : es
        ? `${names[r.role]} en toda la organización`
        : `${names[r.role]} across the organisation`;
  // Named by the address until someone gives a name: then the greeting has no name.
  const named = f.invitee.trim() && f.invitee.trim().toLowerCase() !== f.inviteeEmail.toLowerCase();
  const greeting = es
    ? named
      ? `Hola, ${f.invitee}:`
      : 'Hola:'
    : named
      ? `Hello ${f.invitee},`
      : 'Hello,';
  const who = f.inviter
    ? es
      ? `${f.inviter} le invitó a ${f.organisation} en WanSurvey, la aplicación de encuestas de la organización.`
      : `${f.inviter} has invited you to ${f.organisation} on WanSurvey, the organisation’s survey application.`
    : es
      ? `${f.organisation} le invitó a WanSurvey, su aplicación de encuestas.`
      : `${f.organisation} has invited you to WanSurvey, its survey application.`;
  const roles = f.roles.length
    ? [
        es
          ? f.roles.length === 1
            ? 'Su rol:'
            : 'Sus roles:'
          : f.roles.length === 1
            ? 'Your role:'
            : 'Your roles:',
        ...f.roles.map((r) => `- ${roleLine(r)}`),
      ]
    : [];
  const how = f.microsoft
    ? es
      ? `Para aceptar, abra este enlace y elija «Ingresar con Microsoft» con su cuenta de trabajo (${f.inviteeEmail}):`
      : `To accept, open this link and choose “Sign in with Microsoft” with your work account (${f.inviteeEmail}):`
    : f.existingAccount
      ? es
        ? `Ya tiene una cuenta de WanSurvey (${f.inviteeEmail}). Para aceptar, abra este enlace y confirme con su contraseña antes de ${f.days} días:`
        : `You already have a WanSurvey account (${f.inviteeEmail}). To accept, open this link and confirm with your password within ${f.days} days:`
      : es
        ? `Para aceptar, abra este enlace antes de ${f.days} días y elija su contraseña:`
        : `To accept, open this link within ${f.days} days and choose your password:`;
  const notYou = es
    ? `Si no esperaba esta invitación, puede ignorar este correo${f.inviter ? ` o escribir a ${f.inviter}` : ''}.`
    : `If you did not expect this invitation, you can ignore this e-mail${f.inviter ? ` or write to ${f.inviter}` : ''}.`;
  const subject = es
    ? f.existingAccount
      ? `Le agregaron a ${f.organisation} en WanSurvey`
      : `Invitación a ${f.organisation} en WanSurvey`
    : f.existingAccount
      ? `You have been added to ${f.organisation} on WanSurvey`
      : `Invitation to ${f.organisation} on WanSurvey`;
  const text = [
    greeting,
    '',
    who,
    ...(roles.length ? ['', ...roles] : []),
    '',
    how,
    f.link,
    '',
    notYou,
  ].join('\n');
  return { subject, text };
}
