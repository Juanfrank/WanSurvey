import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mssqlAuthentication, parseMssqlUrl } from '../src/db/mssql/connection.js';
import { runMssqlMigrations } from '../src/db/mssql/migrate.js';

const HOST = 'wansurvey-sql.database.windows.net';

describe('the database URL', () => {
  it('signs in with the SQL user and password by default', () => {
    const c = parseMssqlUrl(`mssql://wansurvey_app:p%40ss@${HOST}:1433/wansurvey`);
    expect(c.server).toBe(HOST);
    expect(c.authentication).toEqual({
      type: 'default',
      options: { userName: 'wansurvey_app', password: 'p@ss' },
    });
    expect(c.options).toMatchObject({ port: 1433, database: 'wansurvey', encrypt: true });
    expect(mssqlAuthentication(`mssql://u:p@${HOST}/db?authentication=sql`)).toBe('sql');
  });

  it('signs in with whoever is signed in where it runs (az login), for the migrations', () => {
    const c = parseMssqlUrl(
      `mssql://dbo@${HOST}/wansurvey?authentication=azure-active-directory-default`,
      {},
    );
    expect(c.authentication).toEqual({
      type: 'azure-active-directory-default',
      options: { clientId: undefined },
    });
  });

  it('refuses a password with Microsoft Entra, and an unknown way of signing in', () => {
    expect(() =>
      parseMssqlUrl(`mssql://wansurvey_app:secret@${HOST}/w?authentication=managed-identity`),
    ).toThrow(/holds no password/);
    expect(() => parseMssqlUrl(`mssql://u:p@${HOST}/w?authentication=ntlm`)).toThrow(
      /authentication=ntlm is not one of sql, managed-identity/,
    );
  });

  it('leaves the users of Microsoft Entra to the DBA: the migrations do not try to make one', async () => {
    // Refused before any connection (the owner's address goes nowhere).
    await expect(
      runMssqlMigrations(
        'mssql://sa:x@127.0.0.1:1/w',
        `mssql://wansurvey_app@${HOST}/wansurvey?authentication=managed-identity`,
        { manageUsers: true },
      ),
    ).rejects.toThrow(/08-entra-app-user\.sql.*DATABASE_MANAGE_USERS=false/);
  });
});

/** The App Service identity endpoint, as the database sign-in calls it. */
describe('the database sign-in with the app’s managed identity', () => {
  const calls: URL[] = [];
  const server = createServer((req, res) => {
    calls.push(new URL(req.url ?? '/', 'http://x'));
    res.setHeader('content-type', 'application/json');
    res.end(
      JSON.stringify({
        access_token: `sql-token-${calls.length}`,
        expires_on: String(Math.floor(Date.now() / 1000) + 3600),
      }),
    );
  });
  let env: NodeJS.ProcessEnv;
  beforeAll(async () => {
    await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
    env = {
      IDENTITY_ENDPOINT: `http://127.0.0.1:${(server.address() as AddressInfo).port}/msi/token`,
      IDENTITY_HEADER: 'h',
      AZURE_CLIENT_ID: 'client-of-the-app',
    };
  });
  afterAll(() => {
    server.close();
  });

  it('asks the identity (clientId=, else AZURE_CLIENT_ID) for a token of Azure SQL, once', async () => {
    const c = parseMssqlUrl(
      `mssql://wansurvey_app@${HOST}:1433/wansurvey?authentication=managed-identity`,
      env,
    );
    expect(c.authentication?.type).toBe('token-credential');
    const credential = (
      c.authentication as {
        options: { credential: { getToken(s: string[]): Promise<{ token: string }> } };
      }
    ).options.credential;
    // What tedious asks for at each sign-in of the pool's connections.
    const scope = ['https://database.windows.net/.default'];
    expect((await credential.getToken(scope)).token).toBe('sql-token-1');
    expect((await credential.getToken(scope)).token).toBe('sql-token-1');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.searchParams.get('resource')).toBe('https://database.windows.net/');
    expect(calls[0]!.searchParams.get('client_id')).toBe('client-of-the-app');

    const other = parseMssqlUrl(
      `mssql://wansurvey_app@${HOST}/w?authentication=managed-identity&clientId=another`,
      env,
    );
    await (
      other.authentication as {
        options: { credential: { getToken(s: string[]): Promise<unknown> } };
      }
    ).options.credential.getToken(scope);
    expect(calls[1]!.searchParams.get('client_id')).toBe('another');
  });
});
