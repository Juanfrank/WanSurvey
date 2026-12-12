import { must } from '@wansurvey/schema';
import { external } from './log.js';

/**
 * The app's managed identity, as a token credential (for the Storage SDK, Key Vault and the
 * database's Microsoft Entra sign-in): tokens from App Service's identity endpoint
 * (IDENTITY_ENDPOINT, IDENTITY_HEADER), or from the instance metadata service elsewhere in Azure;
 * each kept, per resource, until five minutes before it expires. (What @azure/identity's
 * ManagedIdentityCredential does, without its MSAL dependency.)
 */
export class ManagedIdentity {
  private readonly cached = new Map<string, { token: string; expiresOnTimestamp: number }>();

  constructor(
    private readonly clientId?: string,
    private readonly env: NodeJS.ProcessEnv = process.env,
  ) {}

  async getToken(scopes: string | string[]) {
    const scope = Array.isArray(scopes) ? must(scopes[0], 'a scope to ask a token for') : scopes;
    const resource = scope.replace(/\/\.default$/, '/');
    const kept = this.cached.get(resource);
    if (kept && kept.expiresOnTimestamp - Date.now() > 5 * 60_000) return kept;
    const endpoint = this.env.IDENTITY_ENDPOINT;
    const url = new URL(endpoint ?? 'http://169.254.169.254/metadata/identity/oauth2/token');
    url.searchParams.set('resource', resource);
    url.searchParams.set('api-version', endpoint ? '2019-08-01' : '2018-02-01');
    if (this.clientId) url.searchParams.set('client_id', this.clientId);
    const done = external('managed-identity', 'token');
    const res = await fetch(url, {
      headers: endpoint
        ? { 'X-IDENTITY-HEADER': this.env.IDENTITY_HEADER ?? '' }
        : { Metadata: 'true' },
      signal: AbortSignal.timeout(10_000),
    }).catch((e: unknown) => {
      done('error', e);
      throw e;
    });
    done(res.status);
    if (!res.ok) throw new Error(`Managed identity token: HTTP ${res.status}`);
    const body = (await res.json()) as { access_token: string; expires_on: string | number };
    const token = { token: body.access_token, expiresOnTimestamp: Number(body.expires_on) * 1000 };
    this.cached.set(resource, token);
    return token;
  }
}
