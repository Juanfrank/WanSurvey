import type { wizardEn } from './i18n.en.js';

export const wizardEs: typeof wizardEn = {
  title: 'Configuración',
  stepsLabel: 'Pasos de la configuración',
  stepOf: 'Paso {{n}} de {{total}}',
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
      'Las fechas y la meta del trabajo de campo, la base legal para contactar a las personas en cada modo, cuánto tiempo se guardan los datos personales y las reglas de limpieza de la muestra. Listo cuando las fechas están puestas y cada modo que la necesita tiene una base legal.',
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
  skip: 'Omitir este paso',
  confirmNext: 'Confirmar y seguir',
  continueUnconfirmed: 'Seguir sin confirmar',
  shareOut: {
    title: 'Repartir los casos ahora',
    hint: 'Reparte al azar los casos libres de «{{name}}» entre los entrevistadores que elija (todos o un equipo): verá cuántos recibe cada uno antes de que se mueva nada. Las reglas de abajo asignan los casos que lleguen después.',
    open: 'Repartir los casos libres…',
  },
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
  info: {
    org_wide:
      'Listo porque hay personas con ese rol en toda la organización: llegan a este proyecto sin agregarlas aquí. Agregue a alguien solo si debe trabajar únicamente en este proyecto.',
  },
  unsaved: {
    title: 'Cambios sin guardar',
    text: 'Este paso tiene cambios que aún no se guardaron. ¿Qué hacemos con ellos?',
    stay: 'Seguir editando',
    discard: 'Descartar cambios',
    save: 'Guardar y seguir',
    saveButton: 'Guardar ajustes',
    saved: 'Ajustes guardados.',
    nothing: 'No hay cambios que guardar.',
    pending: 'Hay cambios sin guardar.',
  },
  summary: {
    calling_one:
      'Al confirmar: se llama de {{from}} a {{to}}, con {{count}} intento por caso; sin respuesta, se vuelve a llamar a los {{retry}} minutos.',
    calling_other:
      'Al confirmar: se llama de {{from}} a {{to}}, con hasta {{count}} intentos por caso; sin respuesta, se vuelve a llamar a los {{retry}} minutos.',
    devices_one:
      'Al confirmar: ubicación {{gps}}; {{count}} dato personal llega a las tabletas para ubicar el hogar.',
    devices_other:
      'Al confirmar: ubicación {{gps}}; {{count}} datos personales llegan a las tabletas para ubicar el hogar.',
    gps: { off: 'no registrada', start_end: 'registrada al inicio y al final de cada entrevista' },
    paperOnce: 'Al confirmar: cada formulario en papel se digita una vez.',
    paperDouble:
      'Al confirmar: cada formulario en papel se digita dos veces, por personas distintas, y se resuelven las diferencias.',
    assignment: {
      assigned: 'Al confirmar: los casos los asigna un supervisor o las reglas de asignación.',
      pool: 'Al confirmar: los entrevistadores toman casos libres de una bolsa abierta.',
    },
    test: 'Al confirmar, deja constancia de que probó el cuestionario en la vista previa de cada modo.',
  },
  basics: {
    title: 'Zona horaria, idiomas y modos',
    help: 'Se pueden cambiar mientras el proyecto es un borrador. La lista de pasos sigue a los modos.',
    timezone: 'Zona horaria',
    languages: 'Idiomas',
    languagesHelp: 'El principal va primero: en él se escriben los textos antes de traducirlos.',
    languagesInvalid: 'Elija al menos un idioma.',
    main: 'principal',
    makeMain: 'Hacer principal',
    removeLanguage: 'Quitar {{name}}',
    addLanguage: '+ Agregar un idioma…',
    modes: 'Modos',
    modesRequired: 'Elija al menos un modo.',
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
    confirm: {
      title: '¿Abrir el trabajo de campo de {{name}}?',
      starts: 'Al abrirlo empieza el campo:',
      mode: {
        CATI: 'la cola de llamadas entrega casos a los entrevistadores;',
        CAPI: 'los dispositivos descargan sus casos y envían las entrevistas;',
        CAWI: 'los enlaces web y el enlace abierto abren la encuesta, y las difusiones se pueden enviar;',
        PAPI: 'se pueden digitar los formularios en papel.',
      },
      fixed:
        'Quedan como están: zona horaria {{timezone}}, idiomas {{languages}} y modos {{modes}}; la configuración ya no los cambia.',
      pending: 'Pendiente, sin impedir la apertura:',
    },
    pending: {
      unassigned_one: '{{count}} caso sin asignar: nadie lo trabaja hasta que se asigne.',
      unassigned_other: '{{count}} casos sin asignar: nadie los trabaja hasta que se asignen.',
      unsentWaves_one:
        '{{count}} difusión sin enviar: no sale ninguna invitación hasta pulsar «Enviar ahora».',
      unsentWaves_other:
        '{{count}} difusiones sin enviar: no sale ninguna invitación hasta pulsar «Enviar ahora».',
      startsLater:
        'Las fechas del proyecto ponen el inicio del campo el {{date}}; si lo abre ahora, se puede trabajar desde hoy.',
    },
    next: {
      title: 'Siguientes pasos',
      send_one: 'Enviar la difusión ({{count}} sin enviar)',
      send_other: 'Enviar las difusiones ({{count}} sin enviar)',
      assign_one: 'Asignar el caso sin asignar',
      assign_other: 'Asignar los {{count}} casos sin asignar',
      follow: 'Seguir el campo en la página del proyecto',
    },
  },
  banner: {
    text_one: 'Configuración: falta {{count}} paso antes de abrir el trabajo de campo.',
    text_other: 'Configuración: faltan {{count}} pasos antes de abrir el trabajo de campo.',
    link: 'Seguir con la configuración',
    ready:
      'Todo listo: falta abrir el trabajo de campo. Hasta entonces nadie puede hacer entrevistas.',
    open: 'Ir a abrir el trabajo de campo',
  },
  activate: {
    missing: 'Pasos de la configuración sin hacer:',
    confirm:
      'Estos pasos de la configuración no están hechos: {{steps}}. ¿Activar el proyecto de todos modos? El trabajo de campo empieza de inmediato, y la activación queda registrada en el registro de actividad.',
    confirmUnknown:
      'Puede que falten pasos de la configuración. ¿Activar el proyecto de todos modos? El trabajo de campo empieza de inmediato, y la activación queda registrada en el registro de actividad.',
  },
};
