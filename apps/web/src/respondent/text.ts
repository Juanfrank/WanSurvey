/**
 * Respondent pages speak the questionnaire's language, not the staff interface's (L44): a
 * small catalogue of their own, Spanish first.
 */
export const TEXT = {
  es: {
    loading: 'Cargando la encuesta…',
    notFound: 'Este enlace no es válido o ya no está disponible.',
    closed: 'Esta encuesta está cerrada.',
    unavailable: 'Esta encuesta no está disponible por ahora.',
    ended: 'Esta encuesta finalizó. ¡Gracias por su interés!',
    failed: 'No se pudo abrir la encuesta. Inténtelo de nuevo en unos minutos.',
    otherTab:
      'Esta encuesta está abierta en otra pestaña o ventana de este navegador. Ciérrela allí y continuará aquí.',
    linkExpired:
      'Este enlace venció y ya no abre la encuesta. Si aún desea responder, pida un enlace nuevo a quien se lo envió.',
    linkRevoked:
      'Este enlace fue anulado y ya no abre la encuesta. Si aún desea responder, pida un enlace nuevo a quien se lo envió.',
    projectClosed:
      'Esta encuesta ya cerró y no recibe más respuestas. ¡Gracias por su interés en participar!',
    projectNotOpen:
      'Esta encuesta todavía no está abierta. Vuelva a intentarlo más adelante. ¡Gracias por su interés!',
    openLinkFull:
      'Esta encuesta no recibe más respuestas por hoy. Vuelva a intentarlo mañana. ¡Gracias por su interés!',
    saving: 'Guardando…',
    saved: 'Respuestas guardadas',
    full: 'No se pueden guardar más respuestas con este enlace.',
    offline: 'Sin conexión: sus respuestas se guardan en este dispositivo.',
    notKept:
      'Este dispositivo no puede guardar sus respuestas: no cierre esta página hasta enviarlas.',
    send: 'Enviar mis respuestas',
    sending: 'Enviando…',
    sendFailed: 'No se pudieron enviar sus respuestas. Inténtelo de nuevo.',
    thanks: '¡Muchas gracias por responder la encuesta!',
    already: 'Usted ya respondió esta encuesta. ¡Gracias!',
    continue: 'Continuar',
    unsubscribeTitle: 'Dejar de recibir correos',
    unsubscribeText: 'No volveremos a escribir a {email} sobre esta encuesta.',
    unsubscribeButton: 'Confirmar',
    unsubscribed: 'Listo: no recibirá más correos sobre esta encuesta.',
    start: 'Empezar la encuesta',
    privacy: 'Política de privacidad',
  },
  en: {
    loading: 'Loading the survey…',
    notFound: 'This link is not valid or no longer available.',
    closed: 'This survey is closed.',
    unavailable: 'This survey is not available at the moment.',
    ended: 'This survey has ended. Thank you for your interest!',
    failed: 'The survey could not be opened. Please try again in a few minutes.',
    otherTab:
      'This survey is open in another tab or window of this browser. Close it there and it continues here.',
    linkExpired:
      'This link has expired and no longer opens the survey. If you still want to answer, ask whoever sent it for a new one.',
    linkRevoked:
      'This link was withdrawn and no longer opens the survey. If you still want to answer, ask whoever sent it for a new one.',
    projectClosed:
      'This survey has closed and no longer takes answers. Thank you for your interest in taking part!',
    projectNotOpen:
      'This survey is not open yet. Please try again later. Thank you for your interest!',
    openLinkFull:
      'This survey is not accepting more answers today. Please try again tomorrow. Thank you for your interest!',
    saving: 'Saving…',
    saved: 'Answers saved',
    full: 'No more answers can be saved with this link.',
    offline: 'No connection: your answers are kept on this device.',
    notKept: 'This device cannot keep your answers: do not close this page until you send them.',
    send: 'Send my answers',
    sending: 'Sending…',
    sendFailed: 'Your answers could not be sent. Please try again.',
    thanks: 'Thank you very much for taking part!',
    already: 'You have already answered this survey. Thank you!',
    continue: 'Continue',
    unsubscribeTitle: 'Stop receiving e-mails',
    unsubscribeText: 'We will not write to {email} about this survey again.',
    unsubscribeButton: 'Confirm',
    unsubscribed: 'Done: you will not receive more e-mails about this survey.',
    start: 'Start the survey',
    privacy: 'Privacy policy',
  },
};

export type RespondentText = (typeof TEXT)['es'];

/** The respondent page language this catalogue has for `lang` (Spanish when it has none). */
export const respondentLang = (lang: string): keyof typeof TEXT => {
  const base = lang.split('-')[0] ?? 'es';
  return base in TEXT ? (base as keyof typeof TEXT) : 'es';
};

export const respondentText = (lang: string): RespondentText => TEXT[respondentLang(lang)];
