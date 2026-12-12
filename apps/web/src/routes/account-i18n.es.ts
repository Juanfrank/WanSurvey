import type { accountEn } from './account-i18n.en.js';

export const accountEs: typeof accountEn = {
  title: 'Su cuenta',
  open: 'Su cuenta y sesiones',
  sessions: {
    title: 'Dónde tiene la sesión abierta',
    intro:
      'Sus sesiones en esta organización. Si ve una que no reconoce, ciérrela y avise a su administrador.',
    device: '{{browser}} en {{os}}',
    unknownBrowser: 'Navegador desconocido',
    unknownOs: 'sistema desconocido',
    thisOne: 'Esta sesión',
    signedIn: 'Ingresó {{when}}',
    lastSeen: 'Último uso {{when}}',
    microsoft: 'Con Microsoft',
    password: 'Con contraseña',
    signOut: 'Cerrar sesión',
    signOutNamed: 'Cerrar la sesión de {{device}}',
    signOutOthers: 'Cerrar las demás sesiones',
    confirmOthersTitle: '¿Cerrar las demás sesiones?',
    confirmOthers:
      'Todas sus otras sesiones en esta organización terminan ahora: esos dispositivos vuelven a la página de ingreso. Esta sigue abierta.',
    confirmOne:
      'La sesión de {{device}} termina ahora: ese dispositivo vuelve a la página de ingreso.',
    confirmThis: 'Es la sesión que está usando: se cerrará aquí.',
    none: 'No hay otras sesiones.',
    othersEnded_one: 'Terminó {{count}} sesión más.',
    othersEnded_other: 'Terminaron {{count}} sesiones más.',
    ended: 'Sesión terminada.',
  },
  reauth: {
    title: 'Confirme que es usted',
    intro: 'Es una acción delicada: vuelva a ingresar para continuar.',
    password: 'Contraseña',
    code: 'Código de verificación',
    submit: 'Confirmar',
    microsoftIntro:
      'Es una acción delicada: vuelva a ingresar con su cuenta de Microsoft. Se abre una ventana para eso; la acción continúa cuando termine.',
    microsoft: 'Continuar con Microsoft',
    waiting: 'Esperando la ventana de Microsoft… Termine de ingresar allí.',
    done: 'Listo. Puede cerrar esta ventana.',
    failed: 'No se pudo volver a ingresar. Puede cerrar esta ventana e intentarlo de nuevo.',
    errors: {
      reauth_not_fresh:
        'Microsoft no volvió a pedir sus credenciales. Inténtelo de nuevo; si sigue pasando, pida a su administrador que agregue la notificación auth_time al registro de la aplicación WanSurvey.',
      reauth_wrong_account: 'Ingresó con otra cuenta de Microsoft que la de esta sesión.',
      reauth_session_changed:
        'Su sesión cambió mientras tanto. Recargue la página e inténtelo de nuevo.',
      mfa_required:
        'Microsoft no informó la autenticación multifactor que su rol necesita. Pida a su organización que la exija.',
      generic: 'No se pudo volver a ingresar. Inténtelo de nuevo.',
    },
  },
};
