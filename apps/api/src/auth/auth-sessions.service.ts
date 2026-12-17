import {
  BadRequestException,
  Inject,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { decryptField, totpStep } from '../common/crypto.js';
import { keysOf, SEALED } from '../common/keys.js';
import { describeDevice } from '../common/user-agent.js';
import { CONFIG, type AppConfig } from '../config.js';
import { AUTH_REPO, type AuthRepo } from './auth-repo.js';
import { verifyPassword } from './auth-credentials.js';
import { AuthLockout } from './auth-lockout.service.js';
import { InstallationSettings } from '../settings/installation-settings.service.js';

/**
 * The person's own sessions (OWASP ASVS 5.0, 7.5.2): the list of where they are signed in, in the
 * organisation of this session, and ending one or all the others. And signing in again within a
 * session for a sensitive action (`RequireRecentAuth`) with a password; Microsoft sessions do it
 * through Microsoft (`SsoService.startReauth`).
 */
@Injectable()
export class AuthSessions {
  constructor(
    @Inject(AUTH_REPO) private readonly repo: AuthRepo,
    private readonly audit: AuditService,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly lockout: AuthLockout,
    private readonly installation: InstallationSettings,
  ) {}

  /** The live sessions, newest use first; never the token or its hash. */
  async list(ctx: AuthContext) {
    const rows = await this.repo.inTenant(ctx.tenantId, (t) =>
      t.ownSessions(ctx.userId, new Date(), this.installation.get().sessionIdleMinutes * 60_000),
    );
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      lastSeenAt: r.lastSeenAt,
      method: r.authMethod === 'sso' ? ('microsoft' as const) : ('password' as const),
      device: describeDevice(r.userAgent),
      current: r.id === ctx.sessionId,
    }));
  }

  /** Ends one of the person's sessions; 404 when they have no live one by that id. */
  async revoke(ctx: AuthContext, id: string) {
    await this.repo.inTenant(
      ctx.tenantId,
      async (t) => {
        if (!(await t.revokeOwnSession(ctx.userId, id)))
          throw new NotFoundException({ code: 'NOT_FOUND', message: 'No such session' });
        await this.audit.audited(t, ctx, {
          action: 'auth.session_revoked',
          targetType: 'session',
          targetId: id,
          details: { current: id === ctx.sessionId },
        });
      },
      ctx.userId,
    );
    return { current: id === ctx.sessionId };
  }

  /** Ends every session of the person here but this one ("sign out everywhere else"). */
  async revokeOthers(ctx: AuthContext) {
    const revoked = await this.repo.inTenant(
      ctx.tenantId,
      async (t) => {
        const n = await t.revokeOtherSessions(ctx.userId, ctx.sessionId);
        await this.audit.audited(t, ctx, {
          action: 'auth.other_sessions_revoked',
          targetType: 'user',
          targetId: ctx.userId,
          details: { revoked: n },
        });
        return n;
      },
      ctx.userId,
    );
    return { revoked };
  }

  /**
   * The person enters their password again (and their code, when they have one) in a session
   * opened with a password: the session then counts as just signed in. Wrong answers count
   * towards the account's lock as at sign-in.
   */
  async reauthenticate(ctx: AuthContext, input: { password: string; code?: string }) {
    if (ctx.authMethod !== 'password')
      throw new BadRequestException({
        code: 'REAUTH_WITH_MICROSOFT',
        message: 'This session signed in with Microsoft: sign in again with Microsoft',
      });
    // Counted before it is checked, in one statement (see `AuthLockout.attempt`).
    const attempt = await this.lockout.attempt(ctx.userId);
    const failure = await this.repo.inTenant(
      ctx.tenantId,
      async (t) => {
        const c = await t.credentials(ctx.userId);
        const passwordOk =
          (await verifyPassword(c?.passwordHash, input.password)) && c?.status === 'active';
        // The app's own code only while password sign-in is on (as at sign-in).
        const needsCode = !!c?.totpEnabled && this.config.LOCAL_LOGIN_ENABLED;
        const code = input.code || undefined;
        const codeOk =
          !needsCode ||
          (code !== undefined &&
            passwordOk &&
            (await t.acceptTotp(ctx.userId, (secretEnc) =>
              totpStep(decryptField(secretEnc, keysOf(this.config), SEALED.totp(ctx.userId)), code),
            )));
        const reason = !passwordOk ? 'reauth_bad_password' : !codeOk ? 'reauth_bad_code' : null;
        if (reason) {
          await this.audit.audited(t, ctx, {
            action: 'auth.login_failed',
            targetType: 'user',
            targetId: ctx.userId,
            details: { reason },
          });
          return reason;
        }
        await t.authenticated(ctx.sessionId, new Date());
        await this.audit.audited(t, ctx, {
          action: 'auth.reauthenticated',
          targetType: 'user',
          targetId: ctx.userId,
          details: { method: 'password' },
        });
        return null;
      },
      ctx.userId,
    );
    if (failure) {
      await this.lockout.lockedBy(ctx.userId, attempt);
      throw new UnauthorizedException(
        failure === 'reauth_bad_code'
          ? { code: 'INVALID_CODE', message: 'Invalid code' }
          : { code: 'INVALID_CREDENTIALS', message: 'That is not your password' },
      );
    }
    await this.repo.succeeded(ctx.userId);
  }
}
