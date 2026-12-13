import type { cawiEn } from './i18n.en.js';

export const cawiEs: typeof cawiEn = {
  settings: {
    title: 'Envío',
    lawfulBasis: 'Base legal para escribir por correo a esta muestra',
    lawfulHelp:
      'No se envía nada hasta elegir una. Nunca se escribe a contactos que pidieron no recibir correos.',
    none: 'Sin declarar',
    bases: {
      consent: 'Consentimiento',
      legitimate_interest: 'Interés legítimo',
      contract: 'Contrato',
      public_task: 'Misión pública',
    },
    basisMeaning: {
      consent:
        'Las personas aceptaron antes que se les contactara para esto, por ejemplo al registrarse o en una encuesta anterior. Guarde la prueba.',
      legitimate_interest:
        'La institución tiene una razón justificada y las personas razonablemente lo esperarían, como una encuesta de satisfacción a sus propios usuarios. Pondérelo frente a sus derechos, por escrito.',
      contract: 'Contactarlas es parte de un contrato que tienen con la institución.',
      public_task:
        'Una ley o reglamento da a la institución una función que incluye la encuesta, como la estadística oficial o la investigación de un organismo público.',
    },
    basisGuideTitle: '¿Cuál elegir?',
    basisGuideIntro:
      'El motivo por el que el proyecto puede contactar a su muestra, uno por canal. Lo decide su área jurídica, de preferencia por escrito:',
    basisGuideNotice:
      'La base no reemplaza el aviso informativo al inicio del cuestionario: quién responde por los datos, para qué se usan, que participar es voluntario y cómo ejercer sus derechos.',
    basisGuideHint:
      'Lo habitual: la estadística oficial y la investigación pública se apoyan en la misión pública, si una ley se la da; los estudios de mercado o con fin comercial necesitan consentimiento, y en algunos países rigen las listas nacionales de «no llamar».',
    trackOpens: 'Medir cuándo se abre un correo (imagen invisible)',
    trackOpensHelp:
      'Apagado: el embudo no muestra aperturas, solo clics e inicios. Algunas leyes piden consentimiento para este tipo de medición; apáguelo si no lo necesita.',
    senderName: 'Nombre del remitente',
    senderHelp:
      'Así aparece quien envía en la bandeja de entrada. Si lo deja vacío, se usa el nombre de la organización: un correo de alguien desconocido parece correo no deseado.',
    completionMessage: 'Mensaje al terminar',
    completionHelp: 'Déjelo vacío para el agradecimiento por defecto en el idioma de la encuesta.',
    redirectUrl: 'Luego ir a (opcional)',
    saved: 'Guardado.',
  },
  templates: {
    title: 'Texto de los correos',
    kind: 'Correo',
    kinds: { invitation: 'Invitación', reminder: 'Recordatorio' },
    language: 'Idioma',
    subject: 'Asunto',
    body: 'Texto',
    help: 'Use {{case.<campo>}} para datos de la muestra, {{link}} para el enlace a la encuesta, {{unsubscribe}} para el enlace de baja, y {{project}} y {{org}} para los nombres del proyecto y de la organización. Si algún caso no tiene un dato, escriba después de | el texto que lo reemplaza: {{fallback}}.',
    preview: 'Vista previa',
    previewCase: 'Con los datos de',
    emptyFields_one:
      'El caso de ejemplo no tiene {{fields}}: su correo quedaría con un hueco. Escriba el texto que lo reemplaza después de |, por ejemplo {{example}}.',
    emptyFields_other:
      'El caso de ejemplo no tiene {{fields}}: su correo quedaría con huecos. Escriba el texto que los reemplaza después de |, por ejemplo {{example}}.',
    fallbackWord: 'participante',
    default: 'Texto por defecto',
    save: 'Guardar el texto',
    saved: 'Texto guardado.',
  },
  sms: {
    confirm:
      '¿Enviar “{{name}}” por SMS a {{recipients}} números? Unos {{estimatedSegments}} segmentos de mensaje (invitación y recordatorios), costo estimado {{estimatedCost}}.',
    confirmBig:
      'Esta ola escribe a más de {{confirmAbove}} números ({{recipients}}). ¿Seguro que desea enviarla?',
  },
  links: {
    channel: 'Cómo llega a las personas',
    channels: { email: 'Por correo electrónico', sms: 'Por SMS', links: 'Solo enlaces personales' },
    channelHints: {
      email: 'Cada caso con correo recibe su invitación y recordatorios.',
      sms: 'Cada celular recibe un mensaje corto con su enlace; tiene costo.',
      links: 'Un enlace por caso; no se envía nada, usted los reparte.',
    },
    channelTips: {
      sms: 'Cada caso con un celular (+código de país) recibe un mensaje corto con su enlace, dentro del horario de llamadas. Responder BAJA o STOP quita el número. Los mensajes cuestan: el costo se muestra antes de enviar.',
      links:
        'Un enlace por caso, tenga o no correo; no se envía nada. Repártalos por SMS, WhatsApp, carta…',
    },
    chip: 'Enlaces personales',
    make: 'Generar los enlaces de {{name}}',
    makeShort: 'Generar los enlaces',
    made_one: 'Se generó {{count}} enlace personal.',
    made_other: 'Se generaron {{count}} enlaces personales.',
    sentBy: {
      email:
        'Son los enlaces que se enviaron por correo. Uno revocado ya no abre la encuesta ni recibe recordatorios (ni se envía, si aún no salió); prorrogar su vencimiento le da más plazo a esa persona.',
      sms: 'Son los enlaces que se enviaron por SMS. Uno revocado ya no abre la encuesta ni recibe recordatorios (ni se envía, si aún no salió); prorrogar su vencimiento le da más plazo a esa persona.',
    },
    show: 'Enlaces',
    help: 'Cada enlace abre la encuesta solo para su caso. Los parámetros que agregue aquí van en todos los enlaces.',
    params: 'Otros parámetros para todos los enlaces (avanzado, opcional)',
    download: 'Descargar (CSV)',
    case: 'Caso',
    url: 'Enlace',
    statuses: {
      notStarted: 'Sin iniciar',
      started: 'Iniciada',
      completed: 'Completada',
      revoked: 'Revocado',
      expired: 'Vencido',
    },
    expires: 'Los enlaces vencen el (opcional)',
    expiresHelp:
      'Después de ese día los enlaces personales ya no abren la encuesta. Si lo deja vacío, vencen 180 días después de enviar la ola. Cada enlace se puede cambiar luego.',
    expireOn: 'Los enlaces vencen el {{day}}',
    expiresCol: 'Vence',
    expiresOne: 'Fecha de vencimiento del enlace de {{id}}',
    expirySet: 'El enlace de {{id}} vence el {{day}}.',
    expiryCleared: 'El enlace de {{id}} ya no vence.',
    revokeOne: 'Revocar el enlace de {{id}}',
    revokeConfirm:
      '¿Revocar el enlace de {{id}}? Ya no abrirá la encuesta; se conservan las respuestas que tenga.',
    revoked: 'Se revocó el enlace de {{id}}.',
    secretShort: 'Trate estos enlaces como contraseñas.',
    secret:
      'Quien tenga uno abre la encuesta de esa persona, con sus datos. Entregue cada uno solo a su persona; abrir esta lista y descargarla queda en la auditoría.',
    showOne: 'Mostrar el enlace de {{id}}',
    hideOne: 'Ocultar el enlace de {{id}}',
    copyOne: 'Copiar el enlace de {{id}}',
    copyFailed: 'No se pudo copiar el enlace: muéstrelo y cópielo a mano.',
    copiedOne: 'Se copió el enlace de {{id}}.',
    paramsOpen: 'Parámetros de los enlaces',
    actionsOne: 'Acciones del enlace de {{id}}',
    listOf: 'Enlaces personales de {{name}}',
    changeExpiry: 'Cambiar el vencimiento…',
    expiryTitle: 'Vencimiento del enlace de {{id}}',
    expiryEmpty: 'Déjelo vacío para que el enlace no venza.',
    noExpiry: 'Nunca',
    showMore: 'Mostrar 20 más (quedan {{count}})',
    shown: '{{shown}} de {{total}} enlaces',
  },
  waves: {
    title: 'Difusión',
    new: 'Nueva difusión',
    filter: 'Solo casos donde (opcional)',
    filterHelp: 'p. ej. case.region == 2',
    reminders: 'Recordatorios a los (días)',
    remindersHelp: 'Separados por comas, p. ej. 3, 7',
    bouncesToCati: 'Pasar a entrevista telefónica los casos cuyo correo rebota',
    create: 'Crear difusión',
    created: 'Difusión creada. Envíela cuando esté lista.',
    send: 'Enviar {{name}}',
    sendConfirm: 'Enviar ahora',
    confirmTitle: 'Enviar «{{name}}»',
    confirm_one: '«{{name}}» se enviará ahora por correo a {{count}} persona.',
    confirm_other: '«{{name}}» se enviará ahora por correo a {{count}} personas.',
    confirmSkipped_one:
      'Se omite {{count}} caso: {{noEmail}} sin correo, {{optedOut}} pidieron no recibir correos, {{suppressed}} en la lista de no enviar.',
    confirmSkipped_other:
      'Se omiten {{count}} casos: {{noEmail}} sin correo, {{optedOut}} pidieron no recibir correos, {{suppressed}} en la lista de no enviar.',
    confirmReminders_one: 'Quien no responda recibirá {{count}} recordatorio.',
    confirmReminders_other: 'Quien no responda recibirá {{count}} recordatorios.',
    confirmEmptyField_one:
      'Atención: {{count}} caso no tiene «{{field}}», que el texto del correo usa; en su correo quedará un hueco. Puede darle un texto de reemplazo en Ajustes del proyecto → Web.',
    confirmEmptyField_other:
      'Atención: {{count}} casos no tienen «{{field}}», que el texto del correo usa; en sus correos quedará un hueco. Puede darle un texto de reemplazo en Ajustes del proyecto → Web.',
    confirmFinal: 'Una vez enviada, la difusión no se puede deshacer.',
    queued_one: '{{count}} invitación en cola.',
    queued_other: '{{count}} invitaciones en cola.',
    skipped:
      'Omitidos: {{noEmail}} sin correo, {{optedOut}} pidieron no recibir correos, {{suppressed}} en la lista de no enviar.',
    status: { draft: 'Borrador', sending: 'Enviando', sent: 'Enviada' },
    none: 'Aún no hay difusiones.',
    funnel: 'Embudo de {{name}}',
    steps: {
      sent: 'Enviados',
      delivered: 'Entregados',
      opened: 'Abiertos (aproximado)',
      clicked: 'Con clic',
      started: 'Iniciados',
      completed: 'Completos',
      bounced: 'Rebotados',
    },
    reminderCount_one: '{{count}} recordatorio enviado',
    reminderCount_other: '{{count}} recordatorios enviados',
    ofTotal: '{{n}} de {{total}}',
  },
  builder: {
    title: 'Construir el enlace con preguntas ya respondidas',
    help: 'Las preguntas que aceptan un parámetro en el enlace se responden con él: la respuesta se registra, la pregunta no se muestra y la lógica la sigue. Sirve para segmentar (sede, grupo, panel) o para traer lo que ya se sabe de la persona.',
    helpTerm: 'preguntas que responde el enlace',
    loading: 'Leyendo el cuestionario…',
    notPublished: 'Publica primero el cuestionario: el enlace responde la versión publicada.',
    none: 'Ninguna pregunta de este cuestionario acepta un parámetro en el enlace.',
    noneTip:
      'En el diseñador, abre una pregunta → Lógica → Parámetro del enlace y ponle un nombre.',
    question: 'Pregunta {{n}}',
    value: 'Valor de ?{{param}}',
    pickValue: 'Elija un valor',
    textNote:
      'Texto libre, hasta {{max}} caracteres. Viaja en la dirección (historial del navegador, mensajes reenviados): no pongas datos personales sensibles; para datos de cada persona usa enlaces personales con la muestra.',
    add: 'Agregar una pregunta',
    pending: 'Lo completa otro sistema (la dirección termina en ?{{param}}=<{{param}}>)',
    pendingNote:
      'Lo que va entre < > es un marcador: el sistema que reparte el enlace lo cambia por cada valor (ya codificado para URL) antes de enviar a la persona.',
    result: 'Enlace',
    copyOf: 'Copiar el enlace de {{name}}',
    shortTitle: 'Enlace corto, sin datos en la dirección',
    shortHelp:
      'Crea un enlace que ya guarda estas respuestas de nuestro lado: quien responde solo ve una dirección corta. Cada vez que lo pulsas se crea un enlace nuevo. Un sistema externo puede hacer lo mismo enviando las respuestas como JSON normal (ver la API).',
    shortMake: 'Crear enlace corto',
    shortError: 'No se pudo crear el enlace.',
    copied: 'Copiado.',
    test: 'Probarlo',
    hidden:
      'La persona no ve estas preguntas; un valor que la pregunta no acepta se ignora y la pregunta se hace.',
    problems: {
      notAnOption:
        'No es una de las respuestas de la pregunta: la encuesta lo ignoraría y preguntaría.',
      outOfRange: 'Fuera de la escala de la pregunta: la encuesta lo ignoraría y preguntaría.',
      notANumber: 'Tiene que ser un número.',
      tooLong: 'Más largo de lo que admite la pregunta.',
      notADate: 'Escriba la fecha como AAAA-MM-DD.',
      badFormat:
        'No tiene el formato que pide la pregunta: la encuesta lo ignoraría y preguntaría.',
    },
    segmentTitle: 'Un enlace por segmento',
    segmentHelp:
      'Hace un enlace por cada respuesta de una pregunta (los demás parámetros de arriba van en todos), para dar a cada grupo el suyo.',
    segmentBy: 'Segmentar por',
    segmentNone: 'No segmentar',
    segment: 'Segmento',
  },
  openLink: {
    title: 'Enlace abierto',
    help: 'Cualquiera con el enlace puede responder una vez por navegador; las respuestas no van ligadas a un caso.',
    active: 'Enlace abierto activo',
    url: 'Enlace',
  },
  suppressions: {
    title: 'Lista de no enviar ({{count}})',
    reasons: { hard_bounce: 'rebotó', complaint: 'queja', unsubscribe: 'se dio de baja' },
  },
};
