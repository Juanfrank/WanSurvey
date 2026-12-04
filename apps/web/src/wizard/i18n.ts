/** The project setup wizard (key `wizard`, ADR 0003). */
export const wizardEn = {
  title: 'Setup',
  intro:
    'Follow the steps in the order the work happens. Each step uses the same editor as the project’s tabs; you can leave and come back at any time.',
  stepsLabel: 'Setup steps',
  stepOf: 'Step {{n}} of {{total}}',
  showSteps: 'Show the steps',
  steps: {
    settings: 'Settings',
    members: 'Members',
    questionnaire: 'Questionnaire',
    sample: 'Sample',
    web: 'Web',
    calling: 'Calling rules',
    assignment: 'Assignment',
    devices: 'Devices',
    paper: 'Paper',
    test: 'Test',
    open: 'Open fieldwork',
  },
  /** What each step is about and when it is done. */
  help: {
    settings:
      'The fieldwork dates and target, the legal basis for contacting people in each mode, how long personal data is kept, and the cleaning rules. Done when the dates are set and every mode that needs one has a legal basis.',
    members:
      'The people of the project and their roles. Done when each mode has someone to do the fieldwork: an interviewer for phone and face-to-face, a clerk for paper; the web needs none.',
    questionnaire:
      'Create or import the questionnaire, then publish it from the designer (with approval if the project asks for it). Done when a published version covers the project’s modes.',
    sample:
      'The frame and the selection, or an import. Done when the questionnaire has cases. With a web open link only, it can be skipped.',
    web: 'Contacts or an open link, the invitation and reminder waves, and the quotas. Done when there is a wave or an enabled open link. Nothing is sent before fieldwork opens.',
    calling:
      'The calling hours, the attempts and the early-exit reasons. They all have a value already: check them and confirm.',
    assignment:
      'Whether cases are assigned to people or taken from a shared pool, and the assignment rules. Done in pool mode or when every open case has someone; it can also be confirmed or skipped.',
    devices:
      'What an interviewer downloads to a device, and the GPS and audio settings. They all have a value already: check them and confirm.',
    paper:
      'The printed form, double keying and scanning. They all have a value already: check them and confirm.',
    test: 'Run a test interview in the preview, in each mode the questionnaire is fielded in, then confirm. Test answers are not kept as data.',
    open: 'While the project is a draft nothing reaches respondents or the field. Opening fieldwork makes it active.',
  },
  states: {
    done: 'Done',
    todo: 'To do',
    skipped: 'Skipped',
    not_needed: 'Not needed',
  },
  optional: 'Optional',
  missingTitle: 'Still missing',
  missing: {
    dates: 'The fieldwork dates',
    target: 'The target number of interviews',
    legal_basis: 'A legal basis for each mode that needs one',
    basis_phone: 'The legal basis for telephone calls',
    basis_visit: 'The legal basis for face-to-face visits',
    basis_web: 'The legal basis for web invitations',
    members: 'Someone to do the fieldwork',
    interviewer: 'An interviewer in the project',
    clerk: 'A data-entry clerk in the project',
    questionnaire: 'A questionnaire',
    published: 'A published, active version',
    modes: 'A version that covers the project’s modes',
    cases: 'Cases for the questionnaire',
    unassigned: 'Open cases with nobody assigned',
    wave_or_link: 'A web wave or an enabled open link',
    confirm: 'A confirmation',
    confirmation: 'A confirmation',
    steps: 'Required steps that are not done',
    other: 'Something is still missing',
  },
  back: 'Back',
  continue: 'Continue',
  confirm: 'Confirm',
  skip: 'Skip this step',
  undoConfirm: 'Undo the confirmation',
  undoSkip: 'Undo the skip',
  confirmed: '“{{step}}” is confirmed.',
  skipped: '“{{step}}” is skipped.',
  undone: '“{{step}}” is to do again.',
  statusFailed: 'The state of the steps could not be loaded.',
  toProject: 'Go to the project',
  noPermission: 'You cannot do this step. It needs {{who}}, for example: {{roles}}.',
  who: {
    projects_update: 'a person who can change the project’s settings',
    questionnaires_edit: 'a person who can design questionnaires',
    cases_import: 'a person who can load samples',
    cawi_waves: 'a person who can send web surveys',
    cases_assign: 'a person who can assign cases',
    questionnaires_read: 'a person who can see the questionnaires',
  },
  needsQuestionnaire:
    'This step works on the project’s first questionnaire, and there is none yet.',
  toQuestionnaire: 'Go to the questionnaire step',
  firstQuestionnaire: 'Questionnaire: {{name}}',
  questionnaireHint:
    'Creating a questionnaire opens the designer; publish it there, then come back to this page from the project (the “Setup” banner).',
  printForms: 'Print the paper forms',
  testIn: 'Test in {{mode}}',
  testHint:
    'Each link opens the questionnaire’s preview in that mode. Go through the interview as a respondent would, then come back and confirm.',
  basics: {
    title: 'Time zone, languages and modes',
    help: 'They can be changed while the project is a draft. The list of steps follows the modes.',
    timezone: 'Time zone',
    languages: 'Languages',
    languagesHelp: 'Language codes separated by commas, the main one first (for example: es, en).',
    languagesInvalid: 'Write language codes such as es or en, separated by commas.',
    modes: 'Modes',
    modesRequired: 'Choose at least one mode.',
    save: 'Save',
    saved: 'Saved.',
    fixed: 'Time zone {{timezone}} · languages {{languages}} · modes {{modes}}.',
    fixedHelp: 'Fieldwork has opened: these stay as they are.',
  },
  open: {
    ready: 'Every required step is done: fieldwork can open.',
    notReady: 'Fieldwork can open when these steps are done:',
    button: 'Open fieldwork',
    opened: 'Fieldwork is open: the project is active.',
    already: 'The project is {{status}}: fieldwork is not a draft any more.',
  },
  banner: {
    text_one: 'Setup: {{count}} step left before fieldwork opens.',
    text_other: 'Setup: {{count}} steps left before fieldwork opens.',
    link: 'Continue the setup',
  },
  activate: {
    missing: 'Setup steps not done yet:',
    confirm:
      'These setup steps are not done: {{steps}}. Activate the project anyway? Fieldwork starts at once, and the activation is recorded in the activity log.',
    confirmUnknown:
      'Some setup steps may not be done. Activate the project anyway? Fieldwork starts at once, and the activation is recorded in the activity log.',
  },
};

export type WizardCatalogue = typeof wizardEn;

export const wizardEs: WizardCatalogue = {
  title: 'Configuración',
  intro:
    'Siga los pasos en el orden en que se hace el trabajo. Cada paso usa el mismo editor que las pestañas del proyecto; puede salir y volver cuando quiera.',
  stepsLabel: 'Pasos de la configuración',
  stepOf: 'Paso {{n}} de {{total}}',
  showSteps: 'Mostrar los pasos',
  steps: {
    settings: 'Ajustes',
    members: 'Miembros',
    questionnaire: 'Cuestionario',
    sample: 'Muestra',
    web: 'Web',
    calling: 'Reglas de llamada',
    assignment: 'Asignación',
    devices: 'Dispositivos',
    paper: 'Papel',
    test: 'Prueba',
    open: 'Abrir el trabajo de campo',
  },
  help: {
    settings:
      'Las fechas y la meta del trabajo de campo, la base legal para contactar a las personas en cada modo, cuánto tiempo se guardan los datos personales y las reglas de depuración. Listo cuando las fechas están puestas y cada modo que la necesita tiene una base legal.',
    members:
      'Las personas del proyecto y sus roles. Listo cuando cada modo tiene quién haga el trabajo de campo: un entrevistador para teléfono y presencial, un digitador para papel; la web no necesita a nadie.',
    questionnaire:
      'Cree o importe el cuestionario y publíquelo desde el diseñador (con aprobación si el proyecto la pide). Listo cuando una versión publicada cubre los modos del proyecto.',
    sample:
      'El marco y la selección, o una importación. Listo cuando el cuestionario tiene casos. Con solo un enlace abierto web, se puede omitir.',
    web: 'Contactos o un enlace abierto, las difusiones de invitación y recordatorio, y las cuotas. Listo cuando hay una difusión o un enlace abierto activo. No se envía nada antes de abrir el trabajo de campo.',
    calling:
      'El horario de llamadas, los intentos y los motivos de salida anticipada. Ya tienen un valor: revíselos y confírmelos.',
    assignment:
      'Si los casos se asignan a personas o se toman de una bolsa común, y las reglas de asignación. Listo en modo bolsa o cuando cada caso abierto tiene a alguien; también se puede confirmar u omitir.',
    devices:
      'Lo que un entrevistador descarga en un dispositivo, y los ajustes de GPS y audio. Ya tienen un valor: revíselos y confírmelos.',
    paper:
      'El formulario impreso, la doble digitación y el escaneo. Ya tienen un valor: revíselos y confírmelos.',
    test: 'Haga una entrevista de prueba en la vista previa, en cada modo en que se aplica el cuestionario, y luego confirme. Las respuestas de prueba no se guardan como datos.',
    open: 'Mientras el proyecto es un borrador, nada llega a los encuestados ni al campo. Abrir el trabajo de campo lo vuelve activo.',
  },
  states: {
    done: 'Listo',
    todo: 'Pendiente',
    skipped: 'Omitido',
    not_needed: 'No necesario',
  },
  optional: 'Opcional',
  missingTitle: 'Aún falta',
  missing: {
    dates: 'Las fechas del trabajo de campo',
    target: 'La meta de entrevistas',
    legal_basis: 'Una base legal para cada modo que la necesita',
    basis_phone: 'La base legal para las llamadas telefónicas',
    basis_visit: 'La base legal para las visitas presenciales',
    basis_web: 'La base legal para las invitaciones web',
    members: 'Alguien que haga el trabajo de campo',
    interviewer: 'Un entrevistador en el proyecto',
    clerk: 'Un digitador en el proyecto',
    questionnaire: 'Un cuestionario',
    published: 'Una versión publicada y activa',
    modes: 'Una versión que cubra los modos del proyecto',
    cases: 'Casos para el cuestionario',
    unassigned: 'Casos abiertos sin nadie asignado',
    wave_or_link: 'Una difusión web o un enlace abierto activo',
    confirm: 'Una confirmación',
    confirmation: 'Una confirmación',
    steps: 'Pasos obligatorios sin hacer',
    other: 'Aún falta algo',
  },
  back: 'Atrás',
  continue: 'Continuar',
  confirm: 'Confirmar',
  skip: 'Omitir este paso',
  undoConfirm: 'Deshacer la confirmación',
  undoSkip: 'Deshacer la omisión',
  confirmed: '«{{step}}» está confirmado.',
  skipped: '«{{step}}» está omitido.',
  undone: '«{{step}}» vuelve a estar pendiente.',
  statusFailed: 'No se pudo cargar el estado de los pasos.',
  toProject: 'Ir al proyecto',
  noPermission: 'Usted no puede hacer este paso. Necesita {{who}}, por ejemplo: {{roles}}.',
  who: {
    projects_update: 'una persona que pueda cambiar los ajustes del proyecto',
    questionnaires_edit: 'una persona que pueda diseñar cuestionarios',
    cases_import: 'una persona que pueda cargar muestras',
    cawi_waves: 'una persona que pueda enviar encuestas web',
    cases_assign: 'una persona que pueda asignar casos',
    questionnaires_read: 'una persona que pueda ver los cuestionarios',
  },
  needsQuestionnaire:
    'Este paso trabaja sobre el primer cuestionario del proyecto, y todavía no hay ninguno.',
  toQuestionnaire: 'Ir al paso del cuestionario',
  firstQuestionnaire: 'Cuestionario: {{name}}',
  questionnaireHint:
    'Crear un cuestionario abre el diseñador; publíquelo allí y vuelva a esta página desde el proyecto (el aviso «Configuración»).',
  printForms: 'Imprimir los formularios en papel',
  testIn: 'Probar en {{mode}}',
  testHint:
    'Cada enlace abre la vista previa del cuestionario en ese modo. Recorra la entrevista como lo haría un encuestado, luego vuelva y confirme.',
  basics: {
    title: 'Zona horaria, idiomas y modos',
    help: 'Se pueden cambiar mientras el proyecto es un borrador. La lista de pasos sigue a los modos.',
    timezone: 'Zona horaria',
    languages: 'Idiomas',
    languagesHelp:
      'Códigos de idioma separados por comas, el principal primero (por ejemplo: es, en).',
    languagesInvalid: 'Escriba códigos de idioma como es o en, separados por comas.',
    modes: 'Modos',
    modesRequired: 'Elija al menos un modo.',
    save: 'Guardar',
    saved: 'Guardado.',
    fixed: 'Zona horaria {{timezone}} · idiomas {{languages}} · modos {{modes}}.',
    fixedHelp: 'El trabajo de campo ya se abrió: estos datos quedan como están.',
  },
  open: {
    ready: 'Todos los pasos obligatorios están listos: el trabajo de campo puede abrirse.',
    notReady: 'El trabajo de campo podrá abrirse cuando estos pasos estén listos:',
    button: 'Abrir el trabajo de campo',
    opened: 'El trabajo de campo está abierto: el proyecto está activo.',
    already: 'El proyecto está {{status}}: el trabajo de campo ya no es un borrador.',
  },
  banner: {
    text_one: 'Configuración: falta {{count}} paso antes de abrir el trabajo de campo.',
    text_other: 'Configuración: faltan {{count}} pasos antes de abrir el trabajo de campo.',
    link: 'Seguir con la configuración',
  },
  activate: {
    missing: 'Pasos de la configuración sin hacer:',
    confirm:
      'Estos pasos de la configuración no están hechos: {{steps}}. ¿Activar el proyecto de todos modos? El trabajo de campo empieza de inmediato, y la activación queda registrada en el registro de actividad.',
    confirmUnknown:
      'Puede que falten pasos de la configuración. ¿Activar el proyecto de todos modos? El trabajo de campo empieza de inmediato, y la activación queda registrada en el registro de actividad.',
  },
};
