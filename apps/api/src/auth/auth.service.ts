import { must, orgTheme, TERMS_VERSION } from '@wansurvey/schema';
import {
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ROLE_PERMISSIONS, twoStepRequired, type Permission } from '@wansurvey/schema';
import { AuditService, type AuditEntry } from '../audit/audit.service.js';
import type { AuthContext, MfaMethod } from '../common/auth-context.js';
import { randomToken, sha256Hex } from '../common/crypto.js';
import { CONFIG, type AppConfig } from '../config.js';
import { AUTH_REPO, type AuthRepo, type AuthTx } from './auth-repo.js';
import { AuthAccounts } from './auth-accounts.service.js';
import {
  hashPassword,
  invalidCredentials,
  linkInvalid,
  verifyPassword,
} from './auth-credentials.js';
import { AuthLockout } from './auth-lockout.service.js';
import { SsoConfigs } from './sso-config.js';
import { logoUrl } from '../tenants/org-logo.js';
import type { UserTenant } from '../db/common.js';
import { byCode } from '../common/sort.js';
import { Tenancy } from '../tenants/tenancy.js';
import { entraMfaRequired } from './sso-mfa.js';

export const MIN_PASSWORD_LENGTH = 10;

export interface ClientInfo {
  ip: string | null;
  userAgent: string | null;
}

export interface TenantSummary {
  id: string;
  slug: string;
  name: string;
}

export interface LoginResult {
  cookie: string;
  csrfToken: string;
  mfaState: AuthContext['mfaState'];
  tenant: TenantSummary;
  tenants: TenantSummary[];
}

const summary = (t: UserTenant): TenantSummary => ({ id: t.id, slug: t.slug, name: t.name });

@Injectable()
export class AuthService {
  constructor(
    @Inject(AUTH_REPO) private readonly repo: AuthRepo,
    private readonly audit: AuditService,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly ssoConfigs: SsoConfigs,
    private readonly tenancy: Tenancy,
    private readonly accounts: AuthAccounts,
    private readonly lockout: AuthLockout,
  ) {}

  /** The person's organisations that can be opened here: only the one in single-tenant mode. */
  private async openable(userId: string): Promise<UserTenant[]> {
    const all = await this.repo.userTenants(userId);
    if (!this.tenancy.single) return all;
    const only = await this.tenancy.tenantId();
    return all.filter((t) => t.id === only);
  }

  /**
   * Accounts are global; a session belongs to one organisation. Without `tenant`, the
   * organisation used last (or the only one) is opened.
   */
  async login(
    input: { email: string; password: string; tenant?: string },
    client: ClientInfo,
  ): Promise<LoginResult> {
    const found = await this.repo.userByEmail(input.email);
    const user = found && (await this.accounts.reachable(found.id)) ? found : null;
    // A locked account is not tried, so guesses during the lock tell nothing; it answers as a
    // wrong password would, after the same work (an address without an account never locks,
    // so any other answer would tell that one has). Its owner hears of the lock by e-mail.
    const lockedUntil = user ? await this.repo.lockedUntil(user.id) : null;
    const ok = await verifyPassword(lockedUntil ? null : user?.passwordHash, input.password);
    if (!user || !ok || user.status !== 'active') {
      if (user) {
        if (!ok && !lockedUntil) await this.lockout.countFailure(user.id);
        await this.accounts.auditEverywhere(user.id, {
          action: 'auth.login_failed',
          actorUserId: user.id,
          details: {
            email: input.email,
            reason: lockedUntil ? 'locked' : ok ? `status_${user.status}` : 'bad_password',
          },
          ...client,
        });
      }
      throw invalidCredentials();
    }
    // With a second factor the count starts again only after the code: otherwise signing in
    // again would reset it between guesses of the code.
    if (!user.totpEnabled) await this.repo.succeeded(user.id);
    const tenants = await this.openable(user.id);
    const [firstTenant] = tenants;
    if (!firstTenant) throw invalidCredentials();
    // Organisations that require Microsoft sign-in accept a password only from their owners.
    const enforced = new Set(
      (await this.ssoConfigs.enforced(tenants.map((t) => t.id))).map((e) => e.tenantId),
    );
    const passwordAllowed = async (t: UserTenant) =>
      !enforced.has(t.id) || (await this.isOwnerIn(t.id, user.id));
    let chosen: UserTenant | undefined;
    // Single-tenant mode: there is no organisation to choose (the one is the only one listed).
    if (input.tenant && !this.tenancy.single) {
      const wanted = input.tenant.toLowerCase();
      chosen = tenants.find((t) => t.slug === wanted || t.id === input.tenant);
      if (!chosen) {
        throw new ForbiddenException({
          code: 'NOT_A_MEMBER',
          message: 'You are not a member of that organisation',
        });
      }
      if (!(await passwordAllowed(chosen))) throw this.ssoRequired(chosen);
    } else {
      const usable: UserTenant[] = [];
      for (const t of tenants) if (await passwordAllowed(t)) usable.push(t);
      const [firstUsable] = usable;
      if (!firstUsable) throw this.ssoRequired(firstTenant);
      chosen = usable.find((t) => t.id === user.lastTenantId) ?? firstUsable;
    }
    const session = await this.openSession(chosen.id, user.id, {
      totpEnabled: user.totpEnabled,
      mfaVerifiedBy: null,
      authMethod: 'password',
      action: 'auth.login',
      client,
    });
    return { ...session, tenant: summary(chosen), tenants: tenants.map(summary) };
  }

  async listTenants(ctx: AuthContext): Promise<TenantSummary[]> {
    return (await this.openable(ctx.userId)).map(summary);
  }

  /** Moves the user to another organisation: the current session ends and a new one starts. */
  async switchTenant(ctx: AuthContext, tenantId: string, client: ClientInfo): Promise<LoginResult> {
    this.tenancy.refuseIfSingle();
    const tenants = await this.repo.userTenants(ctx.userId);
    const target = tenants.find((t) => t.id === tenantId);
    if (!target) {
      throw new ForbiddenException({
        code: 'NOT_A_MEMBER',
        message: 'You are not a member of that organisation',
      });
    }
    // Microsoft only: a session from one organisation's directory opens another organisation
    // only through that one's directory (owners included: there is no password to fall back on).
    const adOnly = !this.config.LOCAL_LOGIN_ENABLED;
    const targetSso = adOnly ? await this.ssoConfigs.forTenant(target.id) : null;
    if (
      adOnly &&
      !(targetSso?.enabled && ctx.authMethod === 'sso' && ctx.idpTenant === targetSso.entraTenantId)
    )
      throw this.ssoRequired(target);
    const [enforced] = adOnly ? [] : await this.ssoConfigs.enforced([target.id]);
    if (
      !adOnly &&
      enforced &&
      !(ctx.authMethod === 'sso' && ctx.idpTenant === enforced.entraTenantId) &&
      !(await this.isOwnerIn(target.id, ctx.userId))
    ) {
      throw this.ssoRequired(target);
    }
    // A Microsoft session without proof of MFA opens no organisation where the person's roles
    // need it (ENTRA_REQUIRE_MFA), as signing in there would not.
    if (
      ctx.authMethod === 'sso' &&
      ctx.mfaMethod !== 'entra' &&
      entraMfaRequired(
        this.config.ENTRA_REQUIRE_MFA,
        await this.repo.inTenant(target.id, (t) => t.roles(ctx.userId)),
      )
    )
      throw new ForbiddenException({
        code: 'SSO_MFA_REQUIRED',
        message: `${target.name} needs multi-factor authentication with Microsoft for your role`,
      });
    const totpEnabled = await this.repo.inTenant(
      ctx.tenantId,
      async (t) => {
        const account = await t.account(ctx.userId);
        await t.revokeSession(ctx.sessionId);
        await this.audit.audited(t, ctx, {
          action: 'auth.tenant_switched',
          details: { to: target.id },
        });
        return must(account, "the signed-in user's account").totpEnabled;
      },
      ctx.userId,
    );
    const session = await this.openSession(target.id, ctx.userId, {
      totpEnabled,
      // Only a second factor actually verified carries over ('ok' may mean none was needed in
      // the organisation left): a code entered in this browser counts in every organisation;
      // Microsoft's own MFA only in the organisation whose directory performed it.
      mfaVerifiedBy:
        ctx.mfaState !== 'ok'
          ? null
          : ctx.mfaMethod === 'totp'
            ? 'totp'
            : ctx.mfaMethod === 'entra' &&
                ((!!enforced && ctx.idpTenant === enforced.entraTenantId) ||
                  (adOnly && ctx.idpTenant === targetSso?.entraTenantId))
              ? 'entra'
              : null,
      authMethod: ctx.authMethod === 'sso' ? 'sso' : 'password',
      idpTenant: ctx.idpTenant,
      // The same person in the same browser: when they last signed in carries over.
      authenticatedAt: ctx.authenticatedAt ?? null,
      action: 'auth.login',
      client,
    });
    return { ...session, tenant: summary(target), tenants: tenants.map(summary) };
  }

  /**
   * Starts a session in one organisation. TOTP is skipped when it was already entered in this
   * browser, or when Microsoft reports that it performed MFA (`mfaVerifiedBy`).
   */
  async openSession(
    tenantId: string,
    userId: string,
    opts: {
      totpEnabled: boolean;
      mfaVerifiedBy: MfaMethod | null;
      authMethod: 'password' | 'sso';
      idpTenant?: string | null;
      authenticatedAt?: Date | null;
      action: AuditEntry['action'];
      client: ClientInfo;
    },
  ) {
    return this.repo.inTenant(
      tenantId,
      (t) => this.openSessionIn(t, tenantId, userId, opts),
      userId,
    );
  }

  /**
   * The same, in a transaction already open in the organisation with the account as its user.
   * `roles` and `lastTenantId`, when the caller read them already, spare two statements.
   */
  async openSessionIn(
    t: AuthTx,
    tenantId: string,
    userId: string,
    opts: {
      totpEnabled: boolean;
      mfaVerifiedBy: MfaMethod | null;
      authMethod: 'password' | 'sso';
      idpTenant?: string | null;
      /**
       * When the person proved who they are: Microsoft's `auth_time`, or what a switch of
       * organisation carries over. Left out (a password sign-in): now, once nothing more is asked.
       */
      authenticatedAt?: Date | null;
      action: AuditEntry['action'];
      client: ClientInfo;
      roles?: string[];
      lastTenantId?: string | null;
    },
  ) {
    // A password sign-in needs a second factor (every account; only owners and administrators
    // where the server relaxes it for development and tests). Microsoft's sign-in does not: the
    // directory applies its own MFA. Someone who set up TOTP still enters it ('pending').
    const everyone = this.config.PASSWORD_2FA_REQUIRED;
    const needs2fa =
      opts.authMethod === 'password' &&
      (everyone || twoStepRequired(opts.roles ?? (await t.roles(userId)), everyone));
    // Without password sign-in the app's own code is not used at all (Microsoft's MFA is), even
    // by someone who set it up while passwords were on.
    const mfaState: AuthContext['mfaState'] = opts.mfaVerifiedBy
      ? 'ok'
      : opts.totpEnabled && this.config.LOCAL_LOGIN_ENABLED
        ? 'pending'
        : needs2fa
          ? 'enroll'
          : 'ok';
    const token = randomToken();
    const csrfToken = randomToken(24);
    // A sign-in that still waits for a code has not proven the person yet: the code sets it.
    const authenticatedAt =
      mfaState !== 'ok'
        ? null
        : opts.authenticatedAt === undefined
          ? new Date()
          : opts.authenticatedAt;
    await t.openSession(
      {
        tenantId,
        userId,
        tokenHash: sha256Hex(token),
        csrfToken,
        mfaState,
        mfaMethod: opts.mfaVerifiedBy,
        authMethod: opts.authMethod,
        idpTenant: opts.idpTenant ?? null,
        ip: opts.client.ip,
        userAgent: opts.client.userAgent,
        expiresAt: new Date(Date.now() + this.config.SESSION_ABSOLUTE_HOURS * 3600_000),
        authenticatedAt,
      },
      opts.lastTenantId ?? null,
    );
    await t.audit({
      action: opts.action,
      actorUserId: userId,
      details: { mfaState, method: opts.authMethod },
      ...opts.client,
    });
    return { cookie: `${tenantId}.${token}`, csrfToken, mfaState };
  }

  private async isOwnerIn(tenantId: string, userId: string): Promise<boolean> {
    const roles = await this.repo.inTenant(tenantId, (t) => t.roles(userId));
    return roles.includes('owner');
  }

  private ssoRequired(t: { slug: string; name: string }) {
    return new ForbiddenException({
      code: 'SSO_REQUIRED',
      message: `${t.name} requires signing in with Microsoft`,
      ssoStartUrl: `${this.config.PUBLIC_URL}/api/v1/auth/sso/start?org=${encodeURIComponent(t.slug)}`,
    });
  }

  async logout(ctx: AuthContext): Promise<void> {
    await this.repo.inTenant(ctx.tenantId, async (t) => {
      await t.revokeSession(ctx.sessionId);
      await this.audit.audited(t, ctx, { action: 'auth.logout' });
    });
  }

  async me(ctx: AuthContext) {
    // Before the second factor the password alone has been proven: such a session learns only
    // what the sign-in pages need (which step comes next, and the token to send the code with),
    // nothing about the person's organisations, roles or permissions. The shape stays the same
    // (empty lists), so a page that reads it before moving on to the code step does not break.
    if (ctx.mfaState !== 'ok')
      return {
        user: null,
        tenantId: ctx.tenantId,
        tenants: [],
        singleTenant: this.tenancy.single,
        access: { state: 'ok' as const, message: null },
        mfaState: ctx.mfaState,
        authMethod: ctx.authMethod,
        csrfToken: ctx.csrfToken,
        memberships: [],
        permissions: [],
      };
    const account = await this.repo.inTenant(
      ctx.tenantId,
      (t) => t.account(ctx.userId),
      ctx.userId,
    );
    const user = account && {
      id: ctx.userId,
      email: account.email,
      name: account.name,
      firstName: account.firstName,
      languages: account.languages,
      totpEnabled: account.totpEnabled,
      idCode: account.idCode,
      phoneExtension: account.phoneExtension,
    };
    // The terms every person accepts before working: the current version and whether theirs is it.
    const terms = {
      version: TERMS_VERSION,
      acceptedVersion: account?.termsVersion ?? null,
      accepted: account?.termsVersion === TERMS_VERSION,
    };
    const permissions = new Set<Permission>();
    for (const m of ctx.memberships)
      if (m.projectId === null)
        (m.permissions ?? ROLE_PERMISSIONS[m.role]).forEach((p) => permissions.add(p));
    const tenants = await this.listTenants(ctx);
    const orgName = tenants.find((t) => t.id === ctx.tenantId)?.name ?? 'this organisation';
    // The organisation's look, for everyone who works in it (no permission to read the
    // organisation is needed for that).
    const { branding, formatLocale, logo } = await this.repo.inTenant(ctx.tenantId, async (t) => ({
      branding: await t.branding(),
      formatLocale: await t.formatLocale(),
      logo: await t.orgLogo(),
    }));
    const theme = orgTheme(branding);
    return {
      user,
      terms,
      tenantId: ctx.tenantId,
      tenants,
      // SINGLE_TENANT: the web app leaves out what is about several organisations.
      singleTenant: this.tenancy.single,
      theme,
      // The organisation's logo (the side panel draws it as its theme's `appLogo` says).
      orgLogo: logo ? { url: logoUrl('tenant/logo', logo.updatedAt), alt: logo.alt } : null,
      // How dates and numbers are written in this organisation (null: as the interface language).
      formatLocale,
      // People created by a first Microsoft sign-in have no role until an admin assigns one.
      access:
        // Roles only in closed projects are roles all the same (they come back on reopening).
        (ctx.heldGrants ?? ctx.memberships).length === 0
          ? {
              state: 'no_role' as const,
              message: `Your account is active, but no role has been assigned to you in ${orgName} yet. An administrator of ${orgName} has been notified and needs to give you access before you can work here.`,
            }
          : { state: 'ok' as const, message: null },
      mfaState: ctx.mfaState,
      // How this session signed in: a Microsoft one has its directory's MFA, not the app's code.
      authMethod: ctx.authMethod,
      csrfToken: ctx.csrfToken,
      memberships: ctx.memberships,
      permissions: [...permissions].sort(byCode),
    };
  }

  // --- two-factor (per account, valid in every organisation) ----------------------

  /** Records that the person accepted the terms of use and confidentiality (current version only). */
  async acceptTerms(ctx: AuthContext, version: number) {
    if (version !== TERMS_VERSION)
      throw new ConflictException({
        code: 'TERMS_VERSION',
        message: 'The terms changed: read the current version before accepting',
      });
    await this.repo.inTenant(
      ctx.tenantId,
      async (t) => {
        await t.acceptTerms(ctx.userId, version);
        await this.audit.audited(t, ctx, { action: 'user.terms_accepted', details: { version } });
      },
      ctx.userId,
    );
    return { version, accepted: true };
  }

  // --- invitations and password reset -------------------------------------------

  /**
   * New people choose their password here. Someone who already has an account confirms with
   * their existing password instead, which links their account to the organisation.
   */
  async acceptInvitation(input: { token: string; password: string }, client: ClientInfo) {
    const token = await this.accounts.peekToken(input.token, 'invitation');
    if (!token.tenantId) throw linkInvalid();
    const tenantId = token.tenantId;
    const user = await this.repo.inUser(token.userId, (t) => t.credentials(token.userId));
    if (!user || user.status === 'disabled') throw linkInvalid();
    let newHash: string | null = null;
    if (user.status === 'pending') {
      // The link of a new account is also shown to whoever invited (to pass on by other means),
      // so it may be in their hands. Choosing the password of an account that another
      // organisation has invited too would let them into what that organisation gives it: such an
      // account chooses its password through a reset link, which goes only to its mailbox.
      const elsewhere = (await this.repo.userTenants(token.userId, true, true)).some(
        (t) => t.id !== tenantId,
      );
      if (elsewhere)
        throw new ConflictException({
          code: 'PASSWORD_BY_EMAIL',
          message:
            'Choose your password with "Forgot your password?" first, then open this link again',
        });
      newHash = await hashPassword(input.password);
    } else {
      // An existing account's password: counted as a sign-in attempt (the account's lock applies),
      // and a wrong one uses the link up, so the link cannot be used to keep guessing.
      const attempt = await this.lockout.attempt(token.userId);
      if (!(await verifyPassword(user.passwordHash, input.password))) {
        await this.repo.inTenant(
          tenantId,
          async (t) => {
            await t.useToken(input.token);
            await t.audit({
              action: 'auth.login_failed',
              actorUserId: token.userId,
              targetType: 'user',
              targetId: token.userId,
              details: { reason: 'invitation_bad_password' },
              ...client,
            });
          },
          token.userId,
        );
        await this.lockout.lockedBy(token.userId, attempt);
        throw new UnauthorizedException({
          code: 'INVALID_CREDENTIALS',
          message:
            'That is not the password of your existing account; this link no longer works: ask for a new one',
        });
      }
      await this.repo.succeeded(token.userId);
    }
    await this.repo.inTenant(
      tenantId,
      async (t) => {
        if (!(await t.useToken(input.token))) throw linkInvalid();
        // As checked above (another request may have changed it since).
        const now = await t.credentials(token.userId);
        if (!now || now.status !== user.status) throw linkInvalid();
        if (newHash) await t.setPassword(token.userId, newHash, true);
        if (!(await t.activateMember(token.userId))) throw linkInvalid();
        await t.audit({
          action: 'user.invitation_accepted',
          actorUserId: token.userId,
          targetType: 'user',
          targetId: token.userId,
          ...client,
        });
      },
      token.userId,
    );
  }
}
