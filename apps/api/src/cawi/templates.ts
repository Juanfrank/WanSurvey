import { must } from '@wansurvey/schema';

/** E-mail kinds a project can word. */
export const TEMPLATE_KINDS = ['invitation', 'reminder'] as const;
export type TemplateKind = (typeof TEMPLATE_KINDS)[number];

export interface Template {
  subject: string;
  body: string;
}

/**
 * Wording used until the project writes its own (W7): Spanish first, English available. It says
 * who runs the survey (the project and the organisation), and the greeting falls back to a word
 * of its own when the case has no first name: "Estimado(a) :" reads as a broken mail merge.
 */
export const DEFAULT_TEMPLATES: Record<string, Record<TemplateKind, Template>> = {
  es: {
    invitation: {
      subject: 'Le invitamos a responder una encuesta',
      body: [
        'Estimado(a) {{case.first_name|participante}}:',
        '',
        '{{org.name}} le invita a participar en la encuesta «{{project.name}}». Responderla toma pocos minutos y sus respuestas son confidenciales.',
        '',
        'Para empezar, abra este enlace:',
        '{{link}}',
        '',
        'Puede interrumpirla y continuar más tarde con el mismo enlace.',
        '',
        'Muchas gracias.',
        '',
        'Si no desea recibir más correos sobre esta encuesta: {{unsubscribe}}',
      ].join('\n'),
    },
    reminder: {
      subject: 'Recordatorio: su opinión es importante',
      body: [
        'Estimado(a) {{case.first_name|participante}}:',
        '',
        'Hace unos días {{org.name}} le invitó a responder la encuesta «{{project.name}}». Si aún no ha podido hacerlo, todavía está a tiempo:',
        '{{link}}',
        '',
        'Si ya empezó, el enlace le lleva a donde se quedó.',
        '',
        'Muchas gracias.',
        '',
        'Si no desea recibir más correos sobre esta encuesta: {{unsubscribe}}',
      ].join('\n'),
    },
  },
  en: {
    invitation: {
      subject: 'You are invited to take part in a survey',
      body: [
        'Dear {{case.first_name|participant}},',
        '',
        '{{org.name}} invites you to take part in the survey “{{project.name}}”. It takes a few minutes and your answers are confidential.',
        '',
        'To start, open this link:',
        '{{link}}',
        '',
        'You can stop and continue later with the same link.',
        '',
        'Thank you.',
        '',
        'To stop receiving e-mails about this survey: {{unsubscribe}}',
      ].join('\n'),
    },
    reminder: {
      subject: 'Reminder: your opinion matters',
      body: [
        'Dear {{case.first_name|participant}},',
        '',
        'A few days ago {{org.name}} invited you to take part in the survey “{{project.name}}”. If you have not had the chance yet, there is still time:',
        '{{link}}',
        '',
        'If you already started, the link takes you back to where you left off.',
        '',
        'Thank you.',
        '',
        'To stop receiving e-mails about this survey: {{unsubscribe}}',
      ].join('\n'),
    },
  },
};

export const defaultTemplate = (kind: TemplateKind, language: string): Template =>
  (DEFAULT_TEMPLATES[language] ?? must(DEFAULT_TEMPLATES.es, 'the Spanish default templates'))[
    kind
  ];

/** Who runs the survey, for `{{project.name}}` and `{{org.name}}`. */
export interface TemplateSenders {
  project: string;
  org: string;
}

/**
 * A placeholder: a name (`link`, `case.first_name`, `project.name`) and, for a case field, the
 * text used when the case has none (`{{case.first_name|participante}}`).
 */
const PLACEHOLDER = /\{\{\s*([a-zA-Z_][\w.]*)\s*(?:\|([^{}]*))?\}\}/g;

const blank = (v: unknown) => v === null || v === undefined || String(v).trim() === '';

/**
 * Fills `{{case.field}}` (or its fallback after `|` when the case has no value), `{{link}}`,
 * `{{unsubscribe}}`, `{{project.name}}` and `{{org.name}}`. Unknown or empty fields without a
 * fallback become empty text; nothing else is interpreted (the body is plain text).
 */
export function renderTemplate(
  t: Template,
  vars: {
    case: Record<string, unknown>;
    link: string;
    unsubscribe: string;
    senders: TemplateSenders;
  },
): Template {
  const fill = (s: string) =>
    s.replace(PLACEHOLDER, (_m, name: string, fallback: string | undefined) => {
      if (name === 'link') return vars.link;
      if (name === 'unsubscribe') return vars.unsubscribe;
      if (name === 'project.name') return vars.senders.project;
      if (name === 'org.name') return vars.senders.org;
      if (name.startsWith('case.')) {
        const v = vars.case[name.slice(5)];
        return blank(v) ? (fallback?.trim() ?? '') : String(v);
      }
      return '';
    });
  return { subject: fill(t.subject).replace(/\s+/g, ' ').trim(), body: fill(t.body) };
}

/**
 * The case fields a template uses with no fallback that this case has no value for: its e-mail
 * would read "Estimado(a) :". Said before a wave is sent, with how many cases.
 */
export function emptyFields(t: Template, sample: Record<string, unknown>): string[] {
  const out = new Set<string>();
  for (const m of `${t.subject}\n${t.body}`.matchAll(PLACEHOLDER)) {
    const name = must(m[1], 'the name of a {{…}} variable');
    if (name.startsWith('case.') && m[2] === undefined && blank(sample[name.slice(5)]))
      out.add(name.slice(5));
  }
  return [...out];
}

const KNOWN = new Set(['link', 'unsubscribe', 'project.name', 'org.name']);

/** Variables a template may use, for the editor's check. */
export function templateProblems(t: Template): string[] {
  const out: string[] = [];
  for (const m of `${t.subject}\n${t.body}`.matchAll(/\{\{([^{}]*)\}\}/g)) {
    const inside = must(m[1], 'the inside of a {{…}} variable');
    const bar = inside.indexOf('|');
    const name = (bar < 0 ? inside : inside.slice(0, bar)).trim();
    // A fallback is only for a case field: the others always have a value.
    const ok =
      bar < 0
        ? KNOWN.has(name) || /^case\.[a-zA-Z_]\w*$/.test(name)
        : /^case\.[a-zA-Z_]\w*$/.test(name);
    if (!ok) out.push(inside.trim());
  }
  if (!/\{\{\s*link\s*\}\}/.test(t.body)) out.push('missing:link');
  if (!/\{\{\s*unsubscribe\s*\}\}/.test(t.body)) out.push('missing:unsubscribe');
  return out;
}
