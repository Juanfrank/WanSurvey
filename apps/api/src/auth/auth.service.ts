import { must, orgTheme, TERMS_VERSION } from '@wansurvey/schema';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  UnauthorizedException,
  type OnModuleInit,
} from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import { hash, verify } from '@node-rs/argon2';
import { createHmac, randomUUID } from 'node:crypto';
import { ROLE_PERMISSIONS, twoStepRequired, type Permission } from '@wansurvey/schema';
import { AuditService, type AuditEntry } from '../audit/audit.service.js';
import type { AuthContext, MfaMethod } from '../common/auth-context.js';
import {
  decryptField,
  encryptField,
  generateTotpSecret,
  otpauthUrl,
  randomToken,
  sha256Hex,
  totpStep,
} from '../common/crypto.js';
import { keysOf, limitKey, SEALED } from '../common/keys.js';
import { CONFIG, type AppConfig } from '../config.js';
import { AUTH_REPO, type AuthRepo, type AuthTx, type TokenPurpose } from './auth-repo.js';
import { SsoConfigs } from './sso-config.js';
import { logoUrl } from '../tenants/org-logo.js';
import { MAILER, type Mailer } from '../mail/mailer.js';
import { isUuid, type UserTenant } from '../db/common.js';
import { byCode } from '../common/sort.js';
import { Tenancy } from '../tenants/tenancy.js';
import { JobsService } from '../jobs/jobs.service.js';
import { Once } from '../common/throttle.js';

/** The background job that sends a password reset link (see `forgotPassword`). */
const RESET_JOB = 'auth.password_reset_mail';
/** Reset links one address can ask for in an hour (L8); the ones past it are dropped quietly. */
const FORGOT_PER_HOUR = 3;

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

// A real Argon2id hash, verified when the e-mail is unknown so timing does not reveal accounts.
let dummyHash: Promise<string> | null = null;

export function hashPassword(password: string): Promise<string> {
  return hash(password, { algorithm: 2 /* Argon2id */ });
}

async function verifyPassword(hashed: string | null | undefined, password: string) {
  const target = hashed ?? (await (dummyHash ??= hashPassword('not-a-real-password')));
  const ok = await verify(target, password).catch(() => false);
  return ok && !!hashed;
}

const summary = (t: UserTenant): TenantSummary => ({ id: t.id, slug: t.slug, name: t.name });

const invalidCredentials = () =>
  new UnauthorizedException({
    code: 'INVALID_CREDENTIALS',
    message: 'Invalid e-mail or password',
  });

/**
 * The account is locked after too many failed passwords or codes (from any address). Said only
 * after the password was right (at the code step): at sign-in it would tell that an address
 * has an account.
 */
const accountLocked = (until: Date) =>
  new HttpException(
    {
      statusCode: 429,
      code: 'ACCOUNT_LOCKED',
      message: 'Too many failed attempts. Try again later.',
      retryAfter: Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000)),
    },
    HttpStatus.TOO_MANY_REQUESTS,
  );

const linkInvalid = () =>
  new BadRequestException({ code: 'LINK_INVALID', message: 'Invalid or expired link' });

@Injectable()
export class AuthService implements OnModuleInit {
  private readonly logger = new Logger('Auth');

  constructor(
    @Inject(AUTH_REPO) private readonly repo: AuthRepo,
    private readonly audit: AuditService,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(MAILER) private readonly mailer: Mailer,
    private readonly ssoConfigs: SsoConfigs,
    private readonly tenancy: Tenancy,
    private readonly jobs: JobsService,
    @Inject(ThrottlerStorage) private readonly throttle: ThrottlerStorage,
  ) {
    this.notices = new Once(throttle);
  }

  /** Lock notices sent lately, one a day per account (`notifyLocked`). */
  private readonly notices: Once;

  onModuleInit() {
    this.jobs.register(RESET_JOB, (d) =>
      this.sendResetLink(
        String(d.email),
        {
          ip: typeof d.ip === 'string' ? d.ip : null,
          userAgent: typeof d.userAgent === 'string' ? d.userAgent : null,
        },
        typeof d.request === 'string' ? d.request : null,
      ),
    );
  }

  /** The person's organisations that can be opened here: only the one in single-tenant mode. */
  private async openable(userId: string): Promise<UserTenant[]> {
    const all = await this.repo.userTenants(userId);
    if (!this.tenancy.single) return all;
    const only = await this.tenancy.tenantId();
    return all.filter((t) => t.id === only);
  }

  /**
   * Single-tenant mode: an account with no membership (of any status) in the served organisation
   * is, here, no account at all: no sign-in, no lock or its notice, no reset e-mail. Accounts are
   * global, but one only of closed organisations must not be reached through this installation.
   */
  private async reachable(userId: string): Promise<boolean> {
    if (!this.tenancy.single) return true;
    // Fenced: lists only the served organisation.
    return (await this.repo.userTenants(userId, true)).length > 0;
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
    const user = found && (await this.reachable(found.id)) ? found : null;
    // A locked account is not tried, so guesses during the lock tell nothing; it answers as a
    // wrong password would, after the same work (an address without an account never locks,
    // so any other answer would tell that one has). Its owner hears of the lock by e-mail.
    const lockedUntil = user ? await this.repo.lockedUntil(user.id) : null;
    const ok = await verifyPassword(lockedUntil ? null : user?.passwordHash, input.password);
    if (!user || !ok || user.status !== 'active') {
      if (user) {
        if (!ok && !lockedUntil) await this.countFailure(user.id);
        await this.auditEverywhere(user.id, {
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
    const totpEnabled = await this.repo.inTenant(
      ctx.tenantId,
      async (t) => {
        const account = await t.account(ctx.userId);
        await t.revokeSession(ctx.sessionId);
        await t.audit(
          this.audit.fromContext(ctx, {
            action: 'auth.tenant_switched',
            details: { to: target.id },
          }),
        );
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

  /** Records an account-level event in every organisation the user belongs to. */
  private async auditEverywhere(userId: string, entry: AuditEntry) {
    for (const t of await this.repo.userTenants(userId, true)) {
      await this.repo.inTenant(t.id, (x) => x.audit(entry));
    }
  }

  async logout(ctx: AuthContext): Promise<void> {
    await this.repo.inTenant(ctx.tenantId, async (t) => {
      await t.revokeSession(ctx.sessionId);
      await t.audit(this.audit.fromContext(ctx, { action: 'auth.logout' }));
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
        await t.audit(
          this.audit.fromContext(ctx, { action: 'user.terms_accepted', details: { version } }),
        );
      },
      ctx.userId,
    );
    return { version, accepted: true };
  }

  async setupTotp(ctx: AuthContext) {
    return this.repo.inTenant(
      ctx.tenantId,
      async (t) => {
        const user = must(await t.credentials(ctx.userId), "the signed-in user's credentials");
        if (user.totpEnabled)
          throw new ConflictException({
            code: 'TWOFA_ENABLED',
            message: 'Two-factor authentication is already enabled',
          });
        const secret = generateTotpSecret();
        await t.setTotpSecret(
          ctx.userId,
          encryptField(secret, keysOf(this.config), SEALED.totp(ctx.userId)),
        );
        return { secret, otpauthUrl: otpauthUrl(secret, user.email) };
      },
      ctx.userId,
    );
  }

  async enableTotp(ctx: AuthContext, code: string) {
    await this.repo.inTenant(
      ctx.tenantId,
      async (t) => {
        const user = must(await t.credentials(ctx.userId), "the signed-in user's credentials");
        if (user.totpEnabled)
          throw new ConflictException({
            code: 'TWOFA_ENABLED',
            message: 'Two-factor authentication is already enabled',
          });
        if (!user.totpSecretEnc)
          throw new BadRequestException({
            code: 'SETUP_NOT_STARTED',
            message: 'Start the setup first',
          });
        const secret = decryptField(
          user.totpSecretEnc,
          keysOf(this.config),
          SEALED.totp(ctx.userId),
        );
        const step = totpStep(secret, code);
        if (step === null)
          throw new UnauthorizedException({ code: 'INVALID_CODE', message: 'Invalid code' });
        await t.enableTotp(ctx.userId, step);
        await t.setMfa(ctx.sessionId, 'ok', 'totp');
        await t.audit(
          this.audit.fromContext(ctx, {
            action: 'auth.mfa_enabled',
            targetType: 'user',
            targetId: ctx.userId,
          }),
        );
      },
      ctx.userId,
    );
  }

  async verifyTotp(ctx: AuthContext, code: string) {
    if (ctx.mfaState !== 'pending')
      throw new BadRequestException({
        code: 'NO_CODE_EXPECTED',
        message: 'No code is expected for this session',
      });
    // Per account, not only per session: someone who knows the password can open as many
    // sessions as they like, each with its own quota of codes.
    const hits = await this.throttle.increment(
      `2fa:${ctx.userId}`,
      60_000,
      this.config.LOGIN_RATE_LIMIT,
      0,
      'account',
    );
    if (hits.totalHits > this.config.LOGIN_RATE_LIMIT)
      throw new HttpException(
        {
          statusCode: 429,
          code: 'TOO_MANY_ATTEMPTS',
          message: 'Too many codes in a short time. Wait a minute and try again.',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    // Counted before the code is checked, in one statement: codes sent at the same moment cannot
    // all be checked before the lock (see `attempt`).
    const attempt = await this.attempt(ctx.userId);
    const ok = await this.repo.inTenant(
      ctx.tenantId,
      async (t) => {
        const valid = await t.acceptTotp(ctx.userId, (secretEnc) =>
          totpStep(decryptField(secretEnc, keysOf(this.config), SEALED.totp(ctx.userId)), code),
        );
        if (valid) await t.setMfa(ctx.sessionId, 'ok', 'totp');
        await t.audit(
          this.audit.fromContext(ctx, { action: valid ? 'auth.mfa_verified' : 'auth.mfa_failed' }),
        );
        return valid;
      },
      ctx.userId,
    );
    if (!ok) {
      await this.lockedBy(ctx.userId, attempt);
      throw new UnauthorizedException({ code: 'INVALID_CODE', message: 'Invalid code' });
    }
    await this.repo.succeeded(ctx.userId);
  }

  /**
   * Counts an attempt (a code, or the password of an invitation to an existing account) BEFORE
   * it is checked, atomically in the database; refuses it without checking when the account is
   * already locked. The count is cleared by `succeeded` when the answer is right.
   */
  private async attempt(userId: string): Promise<{ locksAt: Date | null }> {
    if (!this.config.LOGIN_LOCK_AFTER) return { locksAt: null };
    const r = await this.repo.attempt(
      userId,
      this.config.LOGIN_LOCK_AFTER,
      this.config.LOGIN_LOCK_MINUTES * 60,
    );
    if (r.lockedUntil) throw accountLocked(r.lockedUntil);
    return { locksAt: r.locksAt };
  }

  /** A wrong answer that was the last one allowed: the owner hears of the lock. */
  private async lockedBy(userId: string, attempt: { locksAt: Date | null }) {
    if (attempt.locksAt)
      await this.notifyLocked(userId, attempt.locksAt).catch((e: unknown) =>
        this.logger.error(`Could not send the lock notice of ${userId}: ${String(e)}`),
      );
  }

  /**
   * A failed password or code; enough in a row lock the account (LOGIN_LOCK_AFTER), and its
   * owner is told: sign-in then refuses even the right password without saying why.
   */
  private async countFailure(userId: string) {
    if (!this.config.LOGIN_LOCK_AFTER) return;
    const until = await this.repo.failed(
      userId,
      this.config.LOGIN_LOCK_AFTER,
      this.config.LOGIN_LOCK_MINUTES * 60,
    );
    if (until)
      await this.notifyLocked(userId, until).catch((e: unknown) =>
        this.logger.error(`Could not send the lock notice of ${userId}: ${String(e)}`),
      );
  }

  private async notifyLocked(userId: string, until: Date) {
    // At most one notice a day per account (L8): anyone who knows the address can lock it again
    // every LOGIN_LOCK_MINUTES. Claimed where the rate limits are (Redis when configured), and
    // given back when the notice could not be sent, so a later lock that day still tells.
    const key = `lock-notice:${userId}`;
    if (!(await this.notices.claim(key, 86_400_000))) return;
    try {
      const row = await this.repo.contactOf(userId);
      if (!row) return;
      await this.mailer.send({
        to: row.email,
        subject: 'Your WanSurvey account is locked for a while',
        text: `Hello ${row.name},\n\nThere were ${this.config.LOGIN_LOCK_AFTER} failed attempts in a row to sign in to your WanSurvey account, so it is locked until ${until.toISOString().slice(0, 16).replace('T', ' ')} UTC. Until then even the right password is refused.\n\nIf it was not you, someone may be guessing your password: choose a new one once the lock ends, and tell your administrator.`,
        idempotencyKey: `locked:${userId}:${until.getTime()}`,
      });
    } catch (e) {
      await this.notices.release(key);
      throw e;
    }
  }

  // --- invitations and password reset -------------------------------------------

  /** Looks a token up without using it, to learn whose and which organisation's it is. */
  private async peekToken(raw: string, purpose: TokenPurpose) {
    const row = await this.repo.peekToken(raw, purpose);
    if (!row || !isUuid(row.userId)) throw linkInvalid();
    return row;
  }

  /**
   * New people choose their password here. Someone who already has an account confirms with
   * their existing password instead, which links their account to the organisation.
   */
  async acceptInvitation(input: { token: string; password: string }, client: ClientInfo) {
    const token = await this.peekToken(input.token, 'invitation');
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
      const attempt = await this.attempt(token.userId);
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
        await this.lockedBy(token.userId, attempt);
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

  /**
   * Always the same quick answer: whether the address has an account, and the work and e-mail
   * that follow when it has, happen in a background job (`sendResetLink`), so neither the answer
   * nor its timing tells which addresses have accounts. (The job carries the address only until
   * it runs.)
   */
  async forgotPassword(input: { email: string }, client: ClientInfo) {
    // At most FORGOT_PER_HOUR a hour per address, whoever asks from wherever (L8): more would
    // fill a mailbox. The ones past it are dropped without a word, with the same answer.
    const hits = await this.throttle.increment(
      `forgot:${limitKey(input.email, keysOf(this.config))}`,
      3_600_000,
      FORGOT_PER_HOUR,
      0,
      'forgot',
    );
    if (hits.totalHits > FORGOT_PER_HOUR) return;
    await this.jobs.offer(RESET_JOB, {
      email: input.email,
      ip: client.ip,
      userAgent: client.userAgent,
      // The request's identity: the job's link is derived from it (see `resetTokenOf`).
      request: randomUUID(),
    });
  }

  /**
   * The reset token of one request: a keyed hash of the request's id, so a retry of its job
   * (the mail server failed after the token was stored) sends the same link instead of a new one
   * that voids the first e-mail's (I3). Only the server can make it; the job carries the id only.
   */
  private resetTokenOf(request: string) {
    const key = (this.resetKey ??= Buffer.from(
      keysOf(this.config).derive('wansurvey-password-reset'),
    ));
    return createHmac('sha256', key).update(request).digest('base64url');
  }
  private resetKey: Buffer | null = null;

  /**
   * The reset link, for an active account (or one still pending, which chooses its first
   * password this way when an invitation link cannot be trusted with it). A new link replaces
   * any earlier one still unused. A retry of the same request sends the link it made already,
   * and nothing if that link has been used (or has expired) since.
   */
  private async sendResetLink(email: string, client: ClientInfo, request: string | null = null) {
    const user = await this.repo.userByEmail(email);
    if (!user || !['active', 'pending'].includes(user.status) || !(await this.reachable(user.id)))
      return;
    const derived = request ? this.resetTokenOf(request) : undefined;
    const token = await this.repo.inUser(user.id, async (t) => {
      const state = derived ? await t.tokenState(derived) : null;
      if (state === 'spent') return null;
      const row = must(await t.credentials(user.id), 'the row of the user asking for a reset link');
      if (state === 'live' && derived) return { raw: derived, email: row.email, issued: false };
      await t.voidTokens(user.id, 'password_reset');
      const raw = await t.issueToken({
        tenantId: null,
        userId: user.id,
        purpose: 'password_reset',
        ttlHours: 2,
        ...(derived ? { raw: derived } : {}),
      });
      return { raw, email: row.email, issued: true };
    });
    if (!token) return;
    if (token.issued)
      await this.auditEverywhere(user.id, {
        action: 'auth.password_reset_requested',
        targetType: 'user',
        targetId: user.id,
        ...client,
      });
    await this.mailer.send({
      to: token.email,
      subject: 'Reset your WanSurvey password',
      text: `Use this link within 2 hours to choose a new password:\n${this.config.PUBLIC_URL}/reset-password?token=${encodeURIComponent(token.raw)}`,
      idempotencyKey: `reset:${sha256Hex(token.raw)}`,
    });
  }

  /** A new password ends every session of the account, in every organisation. */
  async resetPassword(input: { token: string; password: string }, client: ClientInfo) {
    const token = await this.peekToken(input.token, 'password_reset');
    if (!(await this.reachable(token.userId))) throw linkInvalid();
    const passwordHash = await hashPassword(input.password);
    await this.repo.inUser(token.userId, async (t) => {
      if (!(await t.useToken(input.token))) throw linkInvalid();
      const user = await t.credentials(token.userId);
      if (!user || !['active', 'pending'].includes(user.status))
        throw new ForbiddenException({
          code: 'ACCOUNT_INACTIVE',
          message: 'Account is not active',
        });
      // A pending account (invited, never signed in) becomes active with its first password.
      await t.setPassword(token.userId, passwordHash, user.status === 'pending');
      // Any other reset link still out there stops working with this one.
      await t.voidTokens(token.userId, 'password_reset');
    });
    await this.repo.revokeEverywhere(token.userId);
    await this.auditEverywhere(token.userId, {
      action: 'auth.password_reset',
      actorUserId: token.userId,
      targetType: 'user',
      targetId: token.userId,
      ...client,
    });
  }
}
