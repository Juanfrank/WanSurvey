import type { setupEn } from './i18n.en.js';

export const setupEs: typeof setupEn = {
  title: 'Instalación',
  intro:
    'Falta DATABASE_URL. Indique los nombres de abajo (nunca una contraseña) para obtener los scripts SQL y los ajustes del entorno.',
  alreadyDone: 'Esta instalación ya está configurada.',
  notReady:
    'La base de datos aún no está lista. Esta página comprueba sola y la aplicación arranca, sin reiniciar, cuando todo esté listo.',
  progress: 'En qué punto está la instalación',
  checkAgain: 'Comprobar de nuevo',
  checking: 'Comprobando…',
  checkedAt: 'Última comprobación: {{time}}',
  ready: 'Todo está listo: la aplicación está arrancando.',
  steps: {
    server: 'El servidor SQL responde',
    migrations: 'El propietario aplica las migraciones (DATABASE_ADMIN_URL)',
    login: 'El usuario de la aplicación puede ingresar (el script 2 lo crea)',
    tables: 'El usuario de la aplicación puede leer las tablas (scripts 1 y 2)',
  },
  state: { ok: 'Hecho', pending: 'Pendiente', blocked: 'Espera el paso anterior' },
  reasons: {
    unreachable: 'No se puede llegar al servidor: revise la dirección, el puerto y el firewall.',
    login_failed:
      'Se rechazó el ingreso: el usuario aún no existe o la contraseña no es la de DATABASE_URL.',
    not_visible:
      'No se ven las tablas: aún no están creadas (script 1) o al usuario le faltan permisos (script 2).',
    owner_login_failed:
      'Se rechazó al propietario (DATABASE_ADMIN_URL): revise su usuario, su contraseña y que la base exista.',
    migration_failed: 'Falló una migración: el detalle está en el registro de la aplicación.',
    other: 'La base de datos respondió con un error.',
  },
  signIn: 'Ir a ingresar',
  form: 'Lo que decidió su administrador de base de datos',
  server: 'Dirección del servidor SQL',
  serverHint: 'Por ejemplo sql.ejemplo.org; con otro puerto: sql.ejemplo.org:1434 (o ,1434).',
  database: 'Base de datos (debe existir ya)',
  schema: 'Esquema de las tablas',
  schemaHint: 'Por ejemplo survey.',
  schemaFinal: 'El esquema no se puede cambiar después de ejecutar los scripts: confírmelo ahora.',
  ownerUser: 'Propietario',
  ownerHint: 'El login que ejecuta el script 1 y aplica las migraciones.',
  appUser: 'Usuario de la aplicación',
  appHint: 'Lee y escribe: la aplicación ingresa con él.',
  readonlyUser: 'Usuario de solo lectura (opcional)',
  readonlyHint: 'Lee solo el modelo de análisis (Power BI).',
  summary: 'Los scripts son para: servidor {{server}}, base {{database}}, esquema {{schema}}.',
  usersByDba:
    'Mi administrador de base de datos crea los usuarios SQL (el script 2 solo los verifica)',
  generate: 'Obtener los scripts',
  generating: 'Generando…',
  results: 'Sus scripts',
  step1: '1. Crear las tablas',
  step1Help:
    'Ejecútelo una vez como propietario de la base: crea el esquema y toda la estructura en una transacción.',
  step2: '2. Crear los usuarios y los permisos',
  step2Help:
    'Ejecútelo después del script 1, como propietario. Se puede repetir (para cambiar una contraseña).',
  step2Vars:
    'Antes, escriba las contraseñas en las líneas DECLARE del inicio: {{vars}}. En SQL Server necesita el permiso ALTER ANY LOGIN (si no, marque la casilla de arriba); en Azure SQL Database crea usuarios contenidos.',
  step2Dba:
    'Los usuarios deben existir con el esquema predeterminado {{schema}}; el script lo verifica.',
  runWith: 'Ejecútelo con',
  copy: 'Copiar',
  copied: 'Copiado',
  download: 'Descargar',
  step3: '3. Aplicar las migraciones más nuevas',
  step3Help: 'Ejecútelo después del script 2, como propietario, una sola vez. Aplica:',
  settingsTitle: '4. Ajustes para el entorno',
  settingsHelp:
    'Reemplace <password>, guarde los secretos en una bóveda (Key Vault) y reinicie la aplicación. Si ejecutó los scripts usted, omita DATABASE_ADMIN_URL.',
  lines: '{{n}} líneas',
  error: 'Revise los nombres e intente de nuevo.',
};
