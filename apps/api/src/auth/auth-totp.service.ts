import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import { must } from '@wansurvey/schema';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import {
  decryptField,
  encryptField,
  generateTotpSecret,
  otpauthUrl,
  totpStep,
} from '../common/crypto.js';
import { keysOf, SEALED } from '../common/keys.js';
import { CONFIG, type AppConfig } from '../config.js';
import { limitOrThrow } from '../common/errors.js';
import { AUTH_REPO, type AuthRepo } from './auth-repo.js';
import { AuthLockout } from './auth-lockout.service.js';

/** The second factor: set-up of the authenticator app, and the code asked after the password. */
@Injectable()
export class AuthTotp {
  constructor(
    @Inject(AUTH_REPO) private readonly repo: AuthRepo,
    private readonly audit: AuditService,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(ThrottlerStorage) private readonly throttle: ThrottlerStorage,
    private readonly lockout: AuthLockout,
  ) {}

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
        // Enrolling to finish a sign-in completes it (the password was just entered); turned on
        // later, from the menu, it proves nothing new about who is at the keyboard.
        await t.setMfa(
          ctx.sessionId,
          'ok',
          'totp',
          ctx.mfaState === 'enroll' ? new Date() : undefined,
        );
        await this.audit.audited(t, ctx, {
          action: 'auth.mfa_enabled',
          targetType: 'user',
          targetId: ctx.userId,
        });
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
    limitOrThrow(hits.totalHits > this.config.LOGIN_RATE_LIMIT, {
      statusCode: 429,
      code: 'TOO_MANY_ATTEMPTS',
      message: 'Too many codes in a short time. Wait a minute and try again.',
    });
    // Counted before the code is checked, in one statement: codes sent at the same moment cannot
    // all be checked before the lock (see `attempt`).
    const attempt = await this.lockout.attempt(ctx.userId);
    const ok = await this.repo.inTenant(
      ctx.tenantId,
      async (t) => {
        const valid = await t.acceptTotp(ctx.userId, (secretEnc) =>
          totpStep(decryptField(secretEnc, keysOf(this.config), SEALED.totp(ctx.userId)), code),
        );
        // The password and now the code: the person has signed in (`RequireRecentAuth`).
        if (valid) await t.setMfa(ctx.sessionId, 'ok', 'totp', new Date());
        await this.audit.audited(t, ctx, {
          action: valid ? 'auth.mfa_verified' : 'auth.mfa_failed',
        });
        return valid;
      },
      ctx.userId,
    );
    if (!ok) {
      await this.lockout.lockedBy(ctx.userId, attempt);
      throw new UnauthorizedException({ code: 'INVALID_CODE', message: 'Invalid code' });
    }
    await this.repo.succeeded(ctx.userId);
  }
}
