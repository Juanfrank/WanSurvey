/** The installation wizard (key `setup`). */
export const setupEn = {
  title: 'Installation',
  intro:
    'This installation has no database settings yet (DATABASE_URL is not set). Give the names below, never a password: you get two SQL scripts to copy and run, and the settings to put in the environment.',
  alreadyDone: 'This installation is already configured.',
  notReady:
    'The database settings are set, but the database is not ready yet. The steps below show what is missing; this page checks again by itself and, when everything is ready, the application starts without a restart.',
  progress: 'Where the installation stands',
  checkAgain: 'Check again',
  checking: 'Checking…',
  checkedAt: 'Last checked at {{time}}',
  ready: 'Everything is ready: the application is starting.',
  steps: {
    server: 'The SQL Server answers',
    migrations: 'The owner applies the migrations (DATABASE_ADMIN_URL)',
    login: 'The application’s user can sign in (script 2 makes it)',
    tables: 'The application’s user can read the tables (scripts 1 and 2)',
  },
  state: { ok: 'Done', pending: 'Pending', blocked: 'Waiting for the step before' },
  reasons: {
    unreachable: 'The server cannot be reached: check the address, the port and the firewall.',
    login_failed:
      'The sign-in was refused: the user does not exist yet or the password is not the one in DATABASE_URL.',
    not_visible:
      'The tables cannot be seen: they are not made yet (script 1), or the user lacks permissions (script 2).',
    owner_login_failed:
      'The owner (DATABASE_ADMIN_URL) was refused: check its user, its password and that the database exists.',
    migration_failed: 'A migration failed: the details are in the application’s log.',
    other: 'The database answered with an error.',
  },
  signIn: 'Go to sign in',
  form: 'What your database administrator decided',
  server: 'SQL Server address',
  serverHint:
    'The address alone, for example sql.example.org or myserver.database.windows.net; with a port if it is not the default: sql.example.org:1434 (or sql.example.org,1434).',
  database: 'Database (it must already exist)',
  schema: 'Schema for the tables',
  schemaHint: 'For example survey.',
  schemaFinal:
    'The schema is final: once the scripts have run it cannot be changed. Check it with your database administrator now.',
  ownerUser: 'Owner',
  ownerHint: 'The login that runs script 1 and applies the migrations.',
  appUser: 'Application user',
  appHint: 'Reads and writes: the application signs in with it.',
  readonlyUser: 'Read-only user (optional)',
  readonlyHint: 'Reads only the analysis model (Power BI).',
  summary: 'The scripts are for: server {{server}}, database {{database}}, schema {{schema}}.',
  usersByDba: 'My database administrator makes the SQL users (script 2 only checks them)',
  generate: 'Get the scripts',
  generating: 'Generating…',
  results: 'Your scripts',
  step1: '1. Create the tables',
  step1Help:
    'Run it once as the owner of the database. It makes the schema and the whole structure (tables, views, procedures and the security policy) as plain CREATE statements, with no history of migrations, in one transaction; it refuses to run twice.',
  step2: '2. Create the users and the permissions',
  step2Help:
    'Run it after script 1, as the owner of the database. It can be run again (to change a password).',
  step2Vars:
    'Before running it, write the passwords you choose in the DECLARE lines at the top of the script: {{vars}}. On SQL Server it makes a server login for each user, so whoever runs it needs the server permission ALTER ANY LOGIN; without it, your database administrator makes the users (tick the box above). On Azure SQL Database they are contained users. It turns on no containment and changes no server setting.',
  step2Dba:
    'The users must already exist with the default schema {{schema}}: the script checks it and says what is missing.',
  runWith: 'Run it with',
  copy: 'Copy',
  copied: 'Copied',
  download: 'Download',
  step3: '3. Apply the newer migrations',
  step3Help:
    'Only because some migrations are newer than the structure of script 1. Run it after script 2, as the owner of the database. It has its own permissions and refuses to run twice. The ones it applies:',
  settingsTitle: '4. Settings to put in the environment',
  settingsHelp:
    'Replace <password> with the real password, keep the secret ones in a vault (Key Vault), and restart the application. It leaves this wizard when DATABASE_URL is set. DATABASE_ADMIN_URL is only for migrating: leave it out of the running application if you ran the scripts yourself.',
  lines: '{{n}} lines',
  error: 'Check the names and try again.',
};
