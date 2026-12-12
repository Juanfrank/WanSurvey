import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { createRemoteJWKSet, jwtVerify, type JWTPayload } from 'jose';
import { must } from '@wansurvey/schema';
import { uuidv7 } from 'uuidv7';
import { decryptField, encryptField, randomToken, sha256Hex } from '../common/crypto.js';
import { keysOf, SEALED } from '../common/keys.js';
import { SsoConfigs, type SsoConfig, type SsoStartConfig } from './sso-config.js';
import { CONFIG, SSO_CALLBACK_PATH, type AppConfig } from '../config.js';
import { MAILER, type Mailer } from '../mail/mailer.js';
import { parseSessionCookie } from './auth.guard.js';
import { AUTH_REPO, type AuthRepo, type AuthTx } from './auth-repo.js';
import { AuthService, type ClientInfo } from './auth.service.js';
import { isUniqueViolation, isUuid } from '../db/common.js';
import { Tenancy } from '../tenants/tenancy.js';
import { external } from '../common/log.js';
import { authContextClaims, entraMfaRequired, mfaProven } from './sso-mfa.js';

const STATE_TTL_MS = 10 * 60_000;

/** A failed Microsoft sign-in; `code` is passed to the web app as `?sso_error=`. */
export class SsoError extends Error {
  constructor(
    readonly code: string,
    readonly tenantId: string | null = null,
  ) {
    super(code);
    this.name = 'SsoError';
  }
}

/** What survives the round trip to Microsoft, kept in an encrypted httpOnly cookie. */
export interface SsoState {
  state: string;
  nonce: string;
  verifier: string;
  tenantId: string;
  entraTenantId: string;
  returnTo: string;
  exp: number;
  /**
   * A re-authentication of a session already open (`startReauth`): no new session; the person
   * proves again who they are and the session records when.
   */
  reauth?: { sessionId: string; userId: string; startedAt: number };
}

/** How far a clock may be from Microsoft's (as `jwtVerify` allows for the token's times). */
const CLOCK_TOLERANCE_MS = 120_000;

export interface EntraClaims extends JWTPayload {
  tid?: string;
  oid?: string;
  nonce?: string;
  email?: string;
  preferred_username?: string;
  /**
   * Optional claim "email domain owner verified" (added to the app registration): true when the
   * `email` claim's domain is verified in the directory.
   */
  xms_edov?: boolean | string | number;
  name?: string;
  given_name?: string;
  amr?: string[];
  /** The Conditional Access authentication contexts satisfied (asked for with `claims`). */
  acrs?: string | string[];
  /**
   * When the person last entered their credentials at Microsoft (seconds since the epoch): an
   * optional claim of the app registration, also sent when the request carries `max_age`.
   */
  auth_time?: number;
}

/** When the claims say the person authenticated (`auth_time`); null when they do not say. */
export function authTimeOf(claims: Pick<EntraClaims, 'auth_time'>, now = Date.now()): Date | null {
  const t = claims.auth_time;
  if (typeof t !== 'number' || !Number.isFinite(t)) return null;
  // Never later than now: a clock ahead of ours must not make the sign-in look fresher.
  return new Date(Math.min(t * 1000, now));
}

/** Only same-site relative paths, so a sign-in can never bounce the browser elsewhere. */
export function safeReturnTo(value: unknown): string {
  if (typeof value !== 'string' || !value.startsWith('/') || value.startsWith('//')) return '/';
  if (value.includes('\\') || /[\r\n]/.test(value)) return '/';
  return value.slice(0, 512);
}

const pkceChallenge = (verifier: string) =>
  createHash('sha256').update(verifier).digest('base64url');

/** How the address of an ID token was established (recorded when an identity is first linked). */
export type AddressSource = 'email_verified' | 'email_is_upn' | 'upn';

/**
 * The address WanSurvey goes by for these claims, and how it can be trusted. The `email` claim is
 * whatever the directory's `mail` attribute holds (Microsoft does not verify it, and whoever can
 * edit that attribute could put an owner's address there), so it counts only when its domain is
 * verified for the directory (`xms_edov`, an optional claim) or it is the same as
 * `preferred_username`, the user principal name, which is unique in the directory and always of
 * one of its verified domains. Otherwise the UPN is the address. Null: neither is usable.
 */
export function addressOf(
  claims: Pick<EntraClaims, 'email' | 'preferred_username' | 'xms_edov'>,
): { address: string; source: AddressSource; unverifiedEmail: string | null } | null {
  const email = typeof claims.email === 'string' ? claims.email.trim().toLowerCase() : '';
  const upn =
    typeof claims.preferred_username === 'string'
      ? claims.preferred_username.trim().toLowerCase()
      : '';
  const edov = [true, 'true', 1, '1'].includes(claims.xms_edov as never);
  if (email.includes('@') && edov)
    return { address: email, source: 'email_verified', unverifiedEmail: null };
  if (email.includes('@') && email === upn)
    return { address: email, source: 'email_is_upn', unverifiedEmail: null };
  if (upn.includes('@'))
    return { address: upn, source: 'upn', unverifiedEmail: email.includes('@') ? email : null };
  return null;
}

/**
 * Microsoft Entra ID (Azure AD) sign-in: OpenID Connect authorization code flow with PKCE,
 * configured per organisation.
 */
@Injectable()
export class SsoService {
  private readonly logger = new Logger('SSO');
  private readonly jwks = new Map<string, ReturnType<typeof createRemoteJWKSet>>();

  constructor(
    private readonly auth: AuthService,
    @Inject(AUTH_REPO) private readonly repo: AuthRepo,
    private readonly configs: SsoConfigs,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(MAILER) private readonly mailer: Mailer,
    private readonly tenancy: Tenancy,
  ) {}

  get redirectUri(): string {
    return this.config.ENTRA_REDIRECT_URI ?? `${this.config.PUBLIC_URL}${SSO_CALLBACK_PATH}`;
  }

  private authority(entraTenantId: string): string {
    return `${this.config.ENTRA_AUTHORITY_HOST.replace(/\/$/, '')}/${encodeURIComponent(entraTenantId)}`;
  }

  /**
   * Builds the Microsoft authorize URL and the encrypted state cookie value. The organisation
   * comes from `org` or from the e-mail's domain; with neither, the person has to say which.
   * In single-tenant mode it is always the one (`org` and the e-mail are not needed, nor read).
   */
  async start(input: { org?: string; email?: string; returnTo?: string }) {
    // Public settings only (no secret): the authorize address needs the directory and client.
    let config: SsoStartConfig | null;
    if (this.tenancy.single) {
      const only = await this.tenancy.tenantId();
      config = only ? await this.configs.forTenant(only) : null;
    } else if (input.org) {
      config = await this.configs.startBySlug(input.org);
    } else if (input.email && input.email.includes('@')) {
      const found = await this.configs.startByDomain(
        input.email.slice(input.email.lastIndexOf('@') + 1).trim(),
      );
      if (found === 'ambiguous') throw new SsoError('choose_organisation');
      config = found;
    } else {
      throw new SsoError('choose_organisation');
    }
    if (!config || !config.enabled)
      throw new SsoError('sso_not_configured', config?.tenantId ?? null);

    const st: SsoState = {
      state: randomToken(24),
      nonce: randomToken(24),
      verifier: randomToken(48),
      tenantId: config.tenantId,
      entraTenantId: config.entraTenantId,
      returnTo: safeReturnTo(input.returnTo),
      exp: Date.now() + STATE_TTL_MS,
    };
    return this.authorize(config, st);
  }

  /**
   * Sends the person signed in with Microsoft back to Microsoft to sign in again, for a sensitive
   * action (`RequireRecentAuth`): `prompt=login` and `max_age=0` ask Microsoft to take their
   * credentials again rather than use its own session, and the callback checks that the token's
   * `auth_time` is after this moment (the browser could drop those parameters on the way).
   */
  async startReauth(
    ctx: { tenantId: string; userId: string; sessionId: string; email: string },
    idpTenant: string | null,
    returnTo?: string,
  ) {
    const config = await this.configs.forTenant(ctx.tenantId);
    // Only through the directory that opened the session.
    if (!config?.enabled || !idpTenant || config.entraTenantId !== idpTenant)
      throw new SsoError('sso_not_configured', ctx.tenantId);
    const now = Date.now();
    const st: SsoState = {
      state: randomToken(24),
      nonce: randomToken(24),
      verifier: randomToken(48),
      tenantId: config.tenantId,
      entraTenantId: config.entraTenantId,
      returnTo: safeReturnTo(returnTo),
      exp: now + STATE_TTL_MS,
      reauth: { sessionId: ctx.sessionId, userId: ctx.userId, startedAt: now },
    };
    return this.authorize(config, st, { prompt: 'login', max_age: '0', login_hint: ctx.email });
  }

  /** The authorize URL of a state, and the encrypted cookie that carries the state. */
  private authorize(config: SsoStartConfig, st: SsoState, extra: Record<string, string> = {}) {
    const url = new URL(`${this.authority(config.entraTenantId)}/oauth2/v2.0/authorize`);
    const claims = authContextClaims(this.config.ENTRA_AUTH_CONTEXT);
    url.search = new URLSearchParams({
      client_id: config.clientId,
      response_type: 'code',
      response_mode: 'query',
      redirect_uri: this.redirectUri,
      scope: 'openid profile email',
      state: st.state,
      nonce: st.nonce,
      code_challenge: pkceChallenge(st.verifier),
      code_challenge_method: 'S256',
      ...(claims ? { claims } : {}),
      ...extra,
    }).toString();
    return {
      url: url.toString(),
      cookie: encryptField(JSON.stringify(st), keysOf(this.config), SEALED.ssoState),
    };
  }

  readState(cookie: unknown, state: unknown): SsoState {
    if (typeof cookie !== 'string' || typeof state !== 'string')
      throw new SsoError('invalid_state');
    let st: SsoState;
    try {
      st = JSON.parse(decryptField(cookie, keysOf(this.config), SEALED.ssoState)) as SsoState;
    } catch {
      throw new SsoError('invalid_state');
    }
    if (
      st.state !== state ||
      st.exp < Date.now() ||
      !isUuid(st.tenantId) ||
      (st.reauth !== undefined && (!isUuid(st.reauth.sessionId) || !isUuid(st.reauth.userId)))
    ) {
      throw new SsoError('invalid_state', isUuid(st.tenantId) ? st.tenantId : null);
    }
    return st;
  }

  /**
   * The account signed in in this browser with its password and second factor, if any: the
   * only proof that lets a Microsoft identity join an account of several organisations.
   */
  async signedInUser(cookie: unknown): Promise<string | null> {
    const parsed = parseSessionCookie(cookie);
    if (!parsed || !(await this.tenancy.allows(parsed.tenantId))) return null;
    return this.repo.inTenant(parsed.tenantId, (t) =>
      t.passwordSessionUser(
        sha256Hex(parsed.token),
        new Date(),
        this.config.SESSION_IDLE_MINUTES * 60_000,
      ),
    );
  }

  /**
   * Completes the sign-in: code exchange, token checks, account resolution, session.
   * `signedInUser` is asked only when a Microsoft identity is to be linked to an account.
   */
  async callback(
    st: SsoState,
    code: string,
    client: ClientInfo,
    signedInUser: () => Promise<string | null> = async () => null,
  ): Promise<{ cookie: string; csrfToken: string; mfaState: string; returnTo: string }> {
    // A sign-in started for an organisation this installation keeps closed (single-tenant mode,
    // a state cookie from before) ends as a stale one, saying nothing of that organisation.
    if (!(await this.tenancy.allows(st.tenantId))) throw new SsoError('invalid_state');
    const fail = (c: string) => new SsoError(c, st.tenantId);
    const config = await this.configs.forTenant(st.tenantId);
    if (
      !config ||
      !config.enabled ||
      !config.clientSecret ||
      config.entraTenantId !== st.entraTenantId
    ) {
      throw fail('sso_not_configured');
    }
    const claims = await this.redeem(
      config.entraTenantId,
      config.clientId,
      config.clientSecret,
      code,
      st,
      (refused) => this.configs.renewedSecret(config, refused),
    );
    if (st.reauth) throw fail('invalid_state'); // re-authentication goes through `reauthenticate`
    try {
      return await this.signIn(st, config, claims, client, signedInUser);
    } catch (e) {
      // Two first sign-ins of one person at once (two tabs, a double click): the one that lost
      // the race to create the account, identity or membership finds them made by the other.
      if (!isUniqueViolation(e)) throw e;
      return this.signIn(st, config, claims, client, signedInUser);
    }
  }

  /**
   * Completes a re-authentication (`startReauth`): the browser's session must be the one that
   * started it, Microsoft's account the one linked to its person, and the token's `auth_time`
   * after the start; the person's roles still get no session without proof of MFA where
   * ENTRA_REQUIRE_MFA asks for it. Then the session records when they signed in.
   */
  async reauthenticate(
    st: SsoState,
    code: string,
    sessionCookie: unknown,
    client: ClientInfo,
  ): Promise<{ returnTo: string }> {
    const fail = (c: string) => new SsoError(c, st.tenantId);
    const reauth = st.reauth;
    if (!reauth || !(await this.tenancy.allows(st.tenantId))) throw fail('invalid_state');
    const cookie = parseSessionCookie(sessionCookie);
    if (!cookie || cookie.tenantId !== st.tenantId) throw fail('reauth_session_changed');
    const session = await this.repo.session(
      st.tenantId,
      sha256Hex(cookie.token),
      new Date(),
      this.config.SESSION_IDLE_MINUTES * 60_000,
      60_000,
    );
    if (!session || session.id !== reauth.sessionId || session.userId !== reauth.userId)
      throw fail('reauth_session_changed');
    const config = await this.configs.forTenant(st.tenantId);
    if (
      !config?.enabled ||
      !config.clientSecret ||
      config.entraTenantId !== st.entraTenantId ||
      session.idpTenant !== config.entraTenantId
    )
      throw fail('sso_not_configured');
    const claims = await this.redeem(
      config.entraTenantId,
      config.clientId,
      config.clientSecret,
      code,
      st,
      (refused) => this.configs.renewedSecret(config, refused),
    );
    const at = authTimeOf(claims);
    // No `auth_time`, or one from before this started: Microsoft did not take the credentials
    // again (its own session answered), so nothing new is proven.
    if (!at || at.getTime() < reauth.startedAt - CLOCK_TOLERANCE_MS) throw fail('reauth_not_fresh');
    const issuer = claims.iss;
    const subject = claims.oid;
    if (issuer === undefined || subject === undefined) throw fail('invalid_token');
    await this.repo.inTenant(
      st.tenantId,
      async (t) => {
        const linked = await t.linked(issuer, subject);
        if (linked?.userId !== reauth.userId) throw fail('reauth_wrong_account');
        if (
          !mfaProven(claims, this.config.ENTRA_AUTH_CONTEXT) &&
          entraMfaRequired(this.config.ENTRA_REQUIRE_MFA, linked.roles)
        )
          throw fail('mfa_required');
        await t.authenticated(reauth.sessionId, at);
        await t.audit({
          action: 'auth.reauthenticated',
          actorUserId: reauth.userId,
          targetType: 'user',
          targetId: reauth.userId,
          details: { method: 'sso' },
          ...client,
        });
      },
      reauth.userId,
    );
    return { returnTo: st.returnTo };
  }

  /** Finds or creates the account of verified claims and opens its session. */
  private async signIn(
    st: SsoState,
    config: SsoConfig,
    claims: EntraClaims,
    client: ClientInfo,
    signedInUser: () => Promise<string | null>,
  ): Promise<{ cookie: string; csrfToken: string; mfaState: string; returnTo: string }> {
    const fail = (c: string) => new SsoError(c, st.tenantId);
    const found = addressOf(claims);
    const email = found?.address ?? '';
    const domain = email.includes('@') ? email.slice(email.lastIndexOf('@') + 1) : '';

    // Both checked when the token was verified (the issuer by jwtVerify, the object id after).
    const issuer = claims.iss;
    const subject = claims.oid;
    if (issuer === undefined || subject === undefined) throw fail('invalid_token');
    // Trust Microsoft's MFA: skip WanSurvey's TOTP when the token says MFA was performed.
    const mfa = mfaProven(claims, this.config.ENTRA_AUTH_CONTEXT);
    // Without that proof, the roles ENTRA_REQUIRE_MFA names get no session: known only now that
    // the account is found, so checked here and again once its membership is settled.
    const mfaMissing = (roles: readonly string[]) =>
      !mfa && entraMfaRequired(this.config.ENTRA_REQUIRE_MFA, roles);
    const authenticatedAt = authTimeOf(claims);

    // The usual case, every morning: an identity already linked, to an active account that is
    // an active member here.
    // The person's name as the directory has it, for an account still named by its address.
    const directoryName = claims.name?.trim() || null;
    const named = async (t: AuthTx, userId: string) => {
      if (directoryName && directoryName.toLowerCase() !== email)
        await t.nameFromDirectory(userId, directoryName, claims.given_name?.trim() || null);
    };

    const linked = await this.repo.inTenant(st.tenantId, (t) => t.linked(issuer, subject));
    if (linked && linked.userStatus === 'active' && linked.memberStatus === 'active') {
      if (mfaMissing(linked.roles)) throw fail('mfa_required');
      const quick = await this.repo.inTenant(
        st.tenantId,
        async (t) => {
          await named(t, linked.userId);
          return this.auth.openSessionIn(t, st.tenantId, linked.userId, {
            totpEnabled: linked.totpEnabled,
            mfaVerifiedBy: mfa ? 'entra' : null,
            authMethod: 'sso',
            idpTenant: config.entraTenantId,
            authenticatedAt,
            action: 'auth.login',
            client,
            roles: linked.roles,
            lastTenantId: linked.lastTenantId,
          });
        },
        linked.userId,
      );
      return { ...quick, returnTo: st.returnTo };
    }
    const identityUser = await this.repo.identityUser(issuer, subject);
    const identity = identityUser ? { userId: identityUser } : null;
    // A first sign-in goes by a trustworthy address only (see `addressOf`).
    if (!identity && !found) throw fail('email_not_verified');
    if (!identity && !config.allowedDomains.includes(domain)) throw fail('domain_not_allowed');
    const existingId = identity?.userId ?? (await this.repo.userByEmail(email))?.id ?? null;
    // The directory's unverified `email` names an account of WanSurvey that its UPN does not:
    // it is not linked by that address (that would be the takeover the check is for), nor is a
    // second account made for the same person. An administrator configures `xms_edov` or
    // invites the UPN (docs/sso-entra.md).
    if (
      !identity &&
      !existingId &&
      found?.unverifiedEmail &&
      (await this.repo.userByEmail(found.unverifiedEmail))
    )
      throw fail('email_not_verified');
    // An e-mail address in a token proves nothing about an account elsewhere: whoever runs
    // this organisation's directory can put any address there (the claim is not verified,
    // and a domain nobody claimed in WanSurvey may still be the address of someone in another
    // organisation). A Microsoft identity is linked to an existing account by e-mail only when
    // that account belongs to this organisation alone, when its owner is signed in with it in
    // this browser (password and second factor), or when the directory is the deployment's
    // own (ENTRA_*), run by those who run this installation. Otherwise: with passwords, they
    // sign in with theirs first; without, an administrator has to add them.
    if (
      !identity &&
      existingId &&
      !config.fromDeployment &&
      (await signedInUser()) !== existingId
    ) {
      // Every membership, closed organisations included (single-tenant mode): one hidden here
      // must not let a new identity into an account it would reach once the mode is off.
      const elsewhere = (await this.repo.userTenants(existingId, true, true)).filter(
        (t) => t.id !== st.tenantId,
      );
      if (elsewhere.length) throw fail('link_required');
    }
    const userId = existingId ?? uuidv7();

    const outcome = await this.repo.inTenant(
      st.tenantId,
      async (t) => {
        let accountCreated = false;
        const memberStatus = existingId ? await t.memberStatus(userId) : null;
        const member = memberStatus === null ? null : { status: memberStatus };
        // An identity linked elsewhere (another organisation on the same directory) joins this
        // one only with an address of its domains, as a new identity would.
        if (!member && !config.allowedDomains.includes(domain)) throw fail('domain_not_allowed');
        // The account and membership are then created by an administrator: the organisation's
        // choice, unless the deployment (ENTRA_AUTO_PROVISION=false) forbids it for all.
        if (!member && !(this.config.ENTRA_AUTO_PROVISION && config.autoProvision))
          throw fail('not_provisioned');
        if (!existingId) {
          await t.createSsoAccount({
            id: userId,
            email,
            name: claims.name ?? email,
            firstName: claims.given_name ?? null,
          });
          accountCreated = true;
        } else {
          const u = await t.credentials(userId);
          if (!u || u.status === 'disabled') throw fail('account_disabled');
          // Microsoft has proven who they are, so an invited account without a password is usable.
          if (u.status === 'pending') await t.activateAccount(userId);
          await named(t, userId);
        }
        if (!identity) {
          await t.linkIdentity(userId, issuer, subject);
          if (existingId) {
            await t.audit({
              action: 'user.identity_linked',
              actorUserId: userId,
              targetType: 'user',
              targetId: userId,
              // How the identity was matched to the account (an address of the directory's that
              // WanSurvey trusts: see `addressOf`), for whoever reviews first links.
              details: {
                provider: 'entra',
                email,
                matchedBy: found?.source ?? 'identity',
                oid: subject,
                issuer,
              },
              ...client,
            });
          }
        }
        let provisioned = false;
        if (!member) {
          // First Microsoft sign-in: a member with no role, waiting for an administrator.
          await t.addMember(userId);
          await t.audit({
            action: 'user.provisioned_sso',
            actorUserId: userId,
            targetType: 'user',
            targetId: userId,
            details: {
              email,
              accountCreated,
              ...(identity ? {} : { identityLinked: true, matchedBy: found?.source, oid: subject }),
            },
            ...client,
          });
          provisioned = true;
        } else if (member.status === 'deactivated') {
          throw fail('membership_deactivated');
        } else if (member.status === 'invited') {
          await t.activateMember(userId);
          await t.audit({
            action: 'user.invitation_accepted',
            actorUserId: userId,
            targetType: 'user',
            targetId: userId,
            details: { method: 'sso' },
            ...client,
          });
        }
        // The roles are known now: without proof of MFA, those that need it are refused (and
        // what this sign-in did above, an invitation accepted or an identity linked, undone).
        if (mfaMissing(await t.roles(userId))) throw fail('mfa_required');
        const u = must(await t.credentials(userId), 'the row of the user signing in');
        return { provisioned, totpEnabled: u.totpEnabled };
      },
      userId,
    );

    const session = await this.auth.openSession(st.tenantId, userId, {
      totpEnabled: outcome.totpEnabled,
      mfaVerifiedBy: mfa ? 'entra' : null,
      authMethod: 'sso',
      idpTenant: config.entraTenantId,
      authenticatedAt,
      action: 'auth.login',
      client,
    });
    // The session is open: a mail server that fails must not turn the sign-in into an error.
    if (outcome.provisioned)
      await this.notifyAdmins(st.tenantId, email, claims.name ?? email).catch((e: unknown) =>
        this.logger.error(`Could not tell the administrators about ${email}: ${String(e)}`),
      );
    return { ...session, returnTo: st.returnTo };
  }

  /** Exchanges the code at the token endpoint and verifies the ID token. */
  private async redeem(
    entraTenantId: string,
    clientId: string,
    clientSecret: string,
    code: string,
    st: SsoState,
    renewSecret: (refused: string) => Promise<string | null> = async () => null,
  ): Promise<EntraClaims> {
    const authority = this.authority(entraTenantId);
    const exchange = async (secret: string) => {
      const done = external('entra', 'token');
      try {
        const res = await fetch(`${authority}/oauth2/v2.0/token`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({
            client_id: clientId,
            client_secret: secret,
            grant_type: 'authorization_code',
            code,
            redirect_uri: this.redirectUri,
            code_verifier: st.verifier,
            scope: 'openid profile email',
          }),
          signal: AbortSignal.timeout(10_000),
        });
        done(res.status);
        const body = (await res.json().catch(() => ({}))) as {
          id_token?: string;
          error?: string;
        };
        return { status: res.status, ok: res.ok, idToken: body.id_token, error: body.error };
      } catch (e) {
        done('error', e);
        throw new SsoError('token_exchange_failed', st.tenantId);
      }
    };
    let answer = await exchange(clientSecret);
    // The client secret refused: rotated in Key Vault since this process read it? Read it again
    // and try once more (the code is not spent by a refused client).
    if (answer.error === 'invalid_client') {
      const renewed = await renewSecret(clientSecret).catch((e: unknown) => {
        this.logger.warn(`Could not read the client secret again: ${String(e)}`);
        return null;
      });
      if (renewed) {
        this.logger.log('The client secret was refused: trying the one Key Vault holds now');
        answer = await exchange(renewed);
      }
    }
    if (!answer.ok || !answer.idToken) {
      this.logger.warn(
        `Token exchange failed (${answer.status}): ${answer.error ?? 'no id_token'}`,
      );
      throw new SsoError('token_exchange_failed', st.tenantId);
    }
    const idToken = answer.idToken;

    const keysUrl = `${authority}/discovery/v2.0/keys`;
    let jwks = this.jwks.get(keysUrl);
    if (!jwks) {
      jwks = createRemoteJWKSet(new URL(keysUrl));
      this.jwks.set(keysUrl, jwks);
    }
    let claims: EntraClaims;
    try {
      ({ payload: claims } = await jwtVerify<EntraClaims>(idToken, jwks, {
        issuer: `${authority}/v2.0`,
        audience: clientId,
        algorithms: ['RS256'],
        clockTolerance: 120,
      }));
    } catch {
      throw new SsoError('invalid_token', st.tenantId);
    }
    if (
      claims.nonce !== st.nonce ||
      claims.tid !== entraTenantId ||
      typeof claims.oid !== 'string'
    ) {
      throw new SsoError('invalid_token', st.tenantId);
    }
    return claims;
  }

  private async notifyAdmins(tenantId: string, email: string, name: string) {
    const admins = await this.repo.inTenant(tenantId, (t) => t.adminEmails());
    for (const a of admins) {
      await this.mailer.send({
        to: a,
        subject: `${name} is waiting for access to WanSurvey`,
        text: `${name} (${email}) signed in with Microsoft and has no role yet.\nAssign a role in WanSurvey under Users to give them access.`,
        idempotencyKey: `sso-pending:${tenantId}:${email}:${a}`,
      });
    }
  }

  async recordFailure(tenantId: string | null, code: string, client: ClientInfo) {
    // A closed organisation (single-tenant mode) records nothing: its data is left as it was.
    if (!tenantId || !(await this.tenancy.allows(tenantId))) return;
    await this.repo.inTenant(tenantId, (t) =>
      t.audit({ action: 'auth.sso_failed', details: { code }, ...client }),
    );
  }
}
