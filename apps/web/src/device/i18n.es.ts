import type { deviceEn } from './i18n.en.js';

export const deviceEs: typeof deviceEn = {
  title: 'Mi dispositivo',
  link: 'Mi dispositivo',
  team: {
    title: 'Casos en dispositivos',
    who: 'Encuestador',
    cases: 'Casos en el dispositivo',
    devices_one: 'en {{count}} dispositivo',
    devices_other: 'en {{count}} dispositivos',
    lastSync: 'Última sincronización',
    stale: 'Más de un día sin sincronizar',
    none: 'Ningún encuestador tiene casos en un dispositivo.',
    devicesOf: 'Dispositivos de {{name}}',
    device: 'Dispositivos',
    deviceCases_one: '{{count}} caso',
    deviceCases_other: '{{count}} casos',
    revoke: 'Marcar como perdido',
    revokeTitle: '¿Marcar este dispositivo como perdido?',
    revokeBody:
      'Úselo para un dispositivo perdido, robado o entregado sin limpiar. La próxima vez que se conecte borrará todo lo que guarda para trabajar sin conexión y cerrará la sesión, y desde ahora no podrá enviar ni recibir trabajo. Las entrevistas que tenga sin enviar se pierden. Sus {{count}} casos de aquí se liberan ahora, para que otro dispositivo los tome.',
    revokeConfirm: 'Marcar como perdido',
    revoked: 'Marcado como perdido',
    revokedDone: 'El dispositivo se marcó como perdido; se liberaron {{count}} casos.',
  },
  online: 'En línea',
  offline: 'Sin conexión',
  lastSync: 'Última sincronización: {{time}}',
  never: 'Aún sin sincronizar',
  syncNow: 'Sincronizar ahora',
  syncing: 'Sincronizando…',
  syncedNothing: 'Sincronizado: no quedaba nada por enviar.',
  syncedSent_one: 'Sincronizado: se envió {{count}} entrevista.',
  syncedSent_other: 'Sincronizado: se enviaron {{count}} entrevistas.',
  syncedCleared_one:
    '{{count}} caso terminado se quitó de este dispositivo: ya está guardado en el servidor y no necesita nada más aquí.',
  syncedCleared_other:
    '{{count}} casos terminados se quitaron de este dispositivo: ya están guardados en el servidor y no necesitan nada más aquí.',
  syncFailed: 'No se pudo sincronizar ahora; todo queda en este dispositivo.',
  toSend_one: '{{count}} por enviar',
  toSend_other: '{{count}} por enviar',
  casesHere_one: '{{count}} caso en el dispositivo',
  casesHere_other: '{{count}} casos en el dispositivo',
  indicatorTitle: 'Conexión y entrevistas de este dispositivo aún sin enviar',
  statusTitle: 'Sincronización',
  toSendLabel_one: 'entrevista por enviar',
  toSendLabel_other: 'entrevistas por enviar',
  syncUnavailable: 'Disponible cuando vuelva la conexión.',
  stale:
    'La última sincronización fue {{age}}. Conéctese para enviar su trabajo y recibir los cambios.',
  privacyShort: 'Estos casos contienen datos personales.',
  privacy:
    'Si pierde el equipo o se lo roban, avise de inmediato a su supervisor. Al cerrar sesión puede quitarlos de este dispositivo.',
  priority: 'Prioridad',
  due: 'Vence',
  overdue: 'Plazo vencido ({{date}}): termínelo o consulte a su supervisor',
  noDue: 'Sin plazo',
  revoked: {
    title: 'Este dispositivo se marcó como perdido',
    body: 'Su organización marcó este dispositivo como perdido o revocado. Se está borrando todo lo que guardaba para trabajar sin conexión: casos descargados, respuestas y grabaciones, incluidas las entrevistas que aún no se habían enviado. Ese trabajo se pierde y no se puede recuperar desde este dispositivo.',
    wiping: 'Borrando los datos sin conexión…',
    wiped: 'Se borraron los datos sin conexión y se cerró la sesión.',
    signIn: 'Ir a iniciar sesión',
    help: 'Si es un error, consulte a su supervisor antes de volver a usar este dispositivo.',
  },
  offlineTooLong: {
    title: 'Inicie sesión de nuevo',
    body_one:
      'Este dispositivo lleva más de {{count}} día sin conectarse con el servidor. Para proteger los datos que guarda, conéctese a internet e inicie sesión de nuevo. Las entrevistas sin enviar se quedan en el dispositivo.',
    body_other:
      'Este dispositivo lleva más de {{count}} días sin conectarse con el servidor. Para proteger los datos que guarda, conéctese a internet e inicie sesión de nuevo. Las entrevistas sin enviar se quedan en el dispositivo.',
    retry: 'Intentar de nuevo',
  },
  leave: {
    title: 'Antes de cerrar sesión',
    unsent_one:
      '{{count}} entrevista de este dispositivo aún no se ha enviado. Se queda aquí y se enviará la próxima vez que abra WanSurvey con conexión. No borre los datos del navegador mientras tanto.',
    unsent_other:
      '{{count}} entrevistas de este dispositivo aún no se han enviado. Se quedan aquí y se enviarán la próxima vez que abra WanSurvey con conexión. No borre los datos del navegador mientras tanto.',
    recordings:
      'Hay grabaciones de entrevistas de este dispositivo que aún no se han subido. Se quedan aquí y se suben al abrir de nuevo la entrevista con conexión.',
    cases_one: 'Este dispositivo guarda {{count}} caso descargado, con datos personales.',
    cases_other: 'Este dispositivo guarda {{count}} casos descargados, con datos personales.',
    clearHelp:
      'Si no va a seguir trabajando en este dispositivo, quítelos de él: quedan otra vez disponibles para el proyecto.',
    offlineHelp: 'Para quitarlos de este dispositivo hace falta conexión.',
    clear: 'Quitarlos del dispositivo y cerrar sesión',
    keep: 'Conservarlos y cerrar sesión',
    signOutAnyway: 'Cerrar sesión y conservarlo aquí',
    clearing: 'Borrando…',
  },
  guide: {
    title: 'Cómo instalar y cuidar WanSurvey en la tableta',
    intro:
      'Para tabletas Android con Chrome. Instalada, WanSurvey se abre desde su ícono, funciona sin conexión y el navegador conserva los casos y las entrevistas hasta que se envían.',
    install: {
      title: 'Instalar (una vez por tableta)',
      1: 'Abra Chrome, entre a la dirección de WanSurvey de su organización e inicie sesión con su cuenta.',
      2: 'Entre al proyecto y luego a Mi dispositivo.',
      3: 'Pulse «Instalar la aplicación», arriba a la derecha, y confirme. Si no aparece, use el menú de Chrome (⋮) › «Instalar aplicación» o «Añadir a la pantalla principal». Si tampoco está, la aplicación ya está instalada: busque su ícono.',
      4: 'Cierre Chrome y abra WanSurvey desde el ícono: se abre a pantalla completa, sin barra de direcciones.',
      5: 'Si en Mi dispositivo aparece «Datos sin conexión no protegidos», pulse «Permitir el almacenamiento».',
      6: 'Descargue sus casos en «Descargar casos». Los casos descargados antes de instalar también aparecen en la aplicación.',
    },
    permissions: {
      title: 'Permisos que puede pedir',
      1: 'Ubicación: si el proyecto registra dónde empieza y termina la entrevista. Permítala.',
      2: 'Micrófono: si el proyecto graba entrevistas. Permítalo.',
    },
    care: {
      title: 'Para no perder entrevistas',
      1: 'No borre los datos de Chrome (Ajustes › Aplicaciones › Chrome › Almacenamiento) ni los del sitio de WanSurvey: se borrarían los casos y las entrevistas que no se han enviado.',
      2: 'No desinstale la aplicación mientras tenga entrevistas por enviar. Antes de cambiar de tableta, sincronice y quite los casos de este dispositivo.',
      3: 'Sincronice cada vez que tenga conexión: así se envían las entrevistas y sus casos pasan a la versión vigente del cuestionario.',
      4: 'Mantenga Chrome actualizado desde Play Store.',
    },
    updates: {
      title: 'Actualizaciones de WanSurvey',
      1: 'No hace falta reinstalar: con conexión aparece «Hay una versión nueva de WanSurvey lista». Pulse «Actualizar ahora» cuando no esté en una entrevista (el aviso nunca sale durante una).',
      2: 'Después de actualizar, pulse «Sincronizar ahora».',
    },
    other:
      'En iPad o iPhone: use Safari › Compartir › «Añadir a la pantalla de inicio», y hágalo antes de descargar casos.',
  },
  install: 'Instalar la aplicación',
  storage: {
    title: 'Datos sin conexión no protegidos',
    unprotected:
      'Este navegador no se ha comprometido a conservar los datos de este sitio: puede borrar los casos descargados y las entrevistas aún no enviadas cuando al dispositivo le falte espacio, o tras unos días sin abrir WanSurvey.',
    whatToDo:
      'Instale la aplicación (Instalar la aplicación, o Añadir a la pantalla de inicio en el menú del navegador) y permita el almacenamiento cuando el navegador lo pregunte. Mientras tanto, sincronice a menudo.',
    allow: 'Permitir el almacenamiento',
    refused:
      'El navegador no aceptó proteger los datos. Instale la aplicación y vuelva a intentarlo.',
    protected: 'Datos sin conexión protegidos: el navegador los conserva hasta que se envían.',
    usage: 'Se usan {{used}} de {{quota}} disponibles.',
    confirmTitle: '¿Descargar en un dispositivo no protegido?',
    downloadAnyway: 'Descargar de todos modos',
  },
  download: 'Descargar casos',
  downloadHelp:
    'Los casos descargados se pueden entrevistar sin conexión. Cada caso está en un solo dispositivo a la vez.',
  downloadSelected: 'Descargar los seleccionados',
  downloaded_one: '{{count}} caso descargado.',
  downloaded_other: '{{count}} casos descargados.',
  refused: '{{id}}: {{reason}}',
  noneToDownload: 'No hay más casos para descargar.',
  needsConnection: 'Conéctese para descargar casos.',
  select: 'Descargar el caso {{id}}',
  onDevice: 'En este dispositivo',
  casesTable: 'Casos en este dispositivo',
  empty: 'No hay casos en este dispositivo.',
  case: 'Caso',
  place: 'Lugar',
  state: 'Estado',
  status: {
    ready: 'Listo',
    started: 'En curso',
    queued: 'Por enviar',
    done: 'Enviado',
  },
  start: 'Iniciar entrevista',
  caseActions: 'Más acciones del caso {{id}}',
  casesUpdated_one:
    '{{count}} caso sin empezar pasó a la versión {{version}} del cuestionario: las entrevistas nuevas usan esa versión.',
  casesUpdated_other:
    '{{count}} casos sin empezar pasaron a la versión {{version}} del cuestionario: las entrevistas nuevas usan esa versión.',
  casesUpdatedAny_one: '{{count}} caso sin empezar pasó a la versión vigente del cuestionario.',
  casesUpdatedAny_other:
    '{{count}} casos sin empezar pasaron a la versión vigente del cuestionario.',
  visitsSent_one: '{{count}} visita sin entrevista enviada.',
  visitsSent_other: '{{count}} visitas sin entrevista enviadas.',
  visitsWaiting_one: '{{count}} visita por enviar',
  visitsWaiting_other: '{{count}} visitas por enviar',
  visit: {
    record: 'Visita sin entrevista: {{id}}',
    title: 'Visita sin entrevista · {{id}}',
    intro:
      'Anote lo que pasó en la puerta. Se guarda en este dispositivo, con o sin conexión, y se envía en la próxima sincronización.',
    what: '¿Qué pasó?',
    outcomes: {
      nobody_home: 'No hay nadie en casa',
      respondent_away: 'La persona no está (atendió otra persona)',
      appointment: 'Me pidieron volver: cita',
      refusal: 'Rechazó la entrevista',
      language_barrier: 'No hablamos el mismo idioma',
      address_not_found: 'No encontré la dirección',
      not_a_dwelling: 'No es una vivienda, o no vive nadie',
    },
    closes: 'Cierra el caso',
    closesHelp:
      'Los resultados marcados «Cierra el caso» lo terminan: se envía y sale de este dispositivo. Los demás lo dejan para otra visita, hasta {{max}} visitas.',
    closesHelpNoMax:
      'Los resultados marcados «Cierra el caso» lo terminan: se envía y sale de este dispositivo. Los demás lo dejan para otra visita.',
    when: 'Fecha y hora de la cita',
    whenOptional: 'Cuándo volver (opcional)',
    note: 'Nota (opcional)',
    noteHelp:
      'Por ejemplo: «Portón gris, tocar dos veces». No anote aquí respuestas de la persona.',
    save: 'Guardar la visita',
    saved: 'Visita a {{id}} guardada en este dispositivo; se envía en la próxima sincronización.',
    timeRequired: 'Elija la fecha y la hora acordadas.',
    timePast: 'Esa hora ya pasó.',
    column: 'Visitas',
    count_one: '{{count}} visita',
    count_other: '{{count}} visitas',
    last: 'Última: {{outcome}} ({{date}})',
    appointmentAt: 'Cita: {{date}}',
    unsent: 'por enviar',
    earlier: 'Visitas hasta ahora',
    none: 'Aún no hay visitas.',
  },
  returnCase: 'Quitar {{id}} de este dispositivo',
  elsewhere: 'en un dispositivo',
  notice: {
    queued: 'Entrevista guardada en este dispositivo. Se enviará en la próxima sincronización.',
  },
  offlineCopy: 'Copia del dispositivo',
  gpsOn: 'Se registra la ubicación al inicio y al final',
  gpsTitle: 'Ubicación',
  problems: {
    NOT_THIS_DEVICE: 'Este caso ya no está en este dispositivo; consulte a su supervisor.',
    PATH_MISMATCH: 'El servidor encontró otro recorrido; un supervisor lo revisará.',
    CASE_IN_PROGRESS: 'Este caso se inició en otro lugar.',
    CASE_CLOSED: 'Este caso ya terminó.',
    OTHER_QUESTIONNAIRE: 'Este caso pertenece a otro cuestionario; consulte a su supervisor.',
    QUESTIONNAIRE_DISABLED: 'El cuestionario está deshabilitado; consulte a su supervisor.',
    QUESTIONNAIRE_COMPLETED: 'El cuestionario está completo; consulte a su supervisor.',
    STALE_STATE:
      'Esta entrevista se cambió en otro lugar; ábrala de nuevo para ver la última versión.',
    PROJECT_CLOSED:
      'El proyecto se cerró después de iniciar esta entrevista: se queda en este dispositivo hasta que se reabra el proyecto.',
    PROJECT_NOT_OPEN:
      'El proyecto aún no está abierto: esta entrevista se queda en este dispositivo hasta que se abra el proyecto.',
    NOT_FOUND: 'El servidor ya no tiene este caso o esta entrevista; consulte a su supervisor.',
  },
  closed: {
    title: 'Proyecto cerrado',
    removed_one:
      '{{name}} se cerró. Como todo se había enviado, su {{count}} caso y sus respuestas se borraron de este dispositivo el {{date}}.',
    removed_other:
      '{{name}} se cerró. Como todo se había enviado, sus {{count}} casos y sus respuestas se borraron de este dispositivo el {{date}}.',
    removedNone:
      '{{name}} se cerró. Como todo se había enviado, lo que este dispositivo guardaba de él se borró el {{date}}.',
    kept_one:
      '{{name}} se cerró y {{count}} entrevista no se pudo enviar: se queda en este dispositivo. No borre los datos de este navegador. Avise a quien administra el proyecto: si lo reabre, se enviará en la próxima sincronización.',
    kept_other:
      '{{name}} se cerró y {{count}} entrevistas no se pudieron enviar: se quedan en este dispositivo. No borre los datos de este navegador. Avise a quien administra el proyecto: si lo reabre, se enviarán en la próxima sincronización.',
    unnamed: 'Un proyecto',
  },
  reasons: {
    CHECKED_OUT_ELSEWHERE: 'en otro dispositivo',
    CASE_CLOSED: 'terminado',
    NOT_FOUND: 'no es suyo',
    ON_THE_PHONE: 'se está llamando ahora',
    NO_CONTACT: 'en la lista de no contacto',
    IN_PROGRESS_OTHER_MODE: 'entrevista en curso en otro modo',
    NO_PUBLISHED_VERSION: 'no hay cuestionario en uso',
    QUESTIONNAIRE_DISABLED: 'cuestionario deshabilitado',
    QUESTIONNAIRE_COMPLETED: 'cuestionario completado',
  },
};
