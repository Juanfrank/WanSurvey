import type { setupEn } from './i18n.en.js';

export const setupEs: typeof setupEn = {
  title: 'Instalación',
  intro:
    'Esta instalación aún no tiene los ajustes de la base de datos (DATABASE_URL no está definida). Indique los nombres de abajo, nunca una contraseña: recibirá dos scripts SQL para copiar y ejecutar, y los ajustes que debe poner en el entorno.',
  alreadyDone: 'Esta instalación ya está configurada.',
  notReady:
    'Los ajustes de la base de datos están definidos, pero la base aún no está lista. Los pasos de abajo muestran qué falta; esta página vuelve a comprobar sola y, cuando todo esté listo, la aplicación arranca sin reiniciar.',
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
  serverHint:
    'Solo la dirección, por ejemplo sql.ejemplo.org o miservidor.database.windows.net; con puerto si no es el predeterminado: sql.ejemplo.org:1434 (o sql.ejemplo.org,1434).',
  database: 'Base de datos (debe existir ya)',
  schema: 'Esquema de las tablas',
  schemaHint: 'Por ejemplo survey.',
  schemaFinal:
    'El esquema es definitivo: una vez ejecutados los scripts no se puede cambiar. Confírmelo ahora con su administrador de base de datos.',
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
    'Ejecútelo una vez como propietario de la base. Crea el esquema y toda la estructura (tablas, vistas, procedimientos y la política de seguridad) con sentencias CREATE simples, sin el historial de migraciones, en una transacción; se niega a ejecutarse dos veces.',
  step2: '2. Crear los usuarios y los permisos',
  step2Help:
    'Ejecútelo después del script 1, como propietario de la base. Se puede ejecutar de nuevo (para cambiar una contraseña).',
  step2Vars:
    'Antes de ejecutarlo, escriba las contraseñas que elija en las líneas DECLARE del inicio del script: {{vars}}. En SQL Server crea un login de servidor por usuario, así que quien lo ejecute necesita el permiso de servidor ALTER ANY LOGIN; si no lo tiene, su administrador de base de datos crea los usuarios (marque la casilla de arriba). En Azure SQL Database son usuarios contenidos. No activa ninguna contención ni cambia ningún ajuste del servidor.',
  step2Dba:
    'Los usuarios deben existir ya con el esquema predeterminado {{schema}}: el script lo verifica y dice qué falta.',
  runWith: 'Ejecútelo con',
  copy: 'Copiar',
  copied: 'Copiado',
  download: 'Descargar',
  step3: '3. Aplicar las migraciones más nuevas',
  step3Help:
    'Solo porque hay migraciones más nuevas que la estructura del script 1. Ejecútelo después del script 2, como propietario de la base. Trae sus propios permisos y se niega a ejecutarse dos veces. Las que aplica:',
  settingsTitle: '4. Ajustes para el entorno',
  settingsHelp:
    'Reemplace <password> por la contraseña real, guarde los secretos en una bóveda (Key Vault) y reinicie la aplicación. Sale de este asistente cuando DATABASE_URL está definida. DATABASE_ADMIN_URL es solo para migrar: no la ponga en la aplicación en ejecución si usted ejecutó los scripts.',
  lines: '{{n}} líneas',
  error: 'Revise los nombres e intente de nuevo.',
};
