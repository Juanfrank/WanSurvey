import { Inject, Injectable, Logger } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import { MAILER, type Mailer } from '../mail/mailer.js';
import { Once } from '../common/throttle.js';
import { tooManyRequests } from '../common/errors.js';
import { AUTH_REPO, type AuthRepo } from './auth-repo.js';
import { InstallationSettings } from '../settings/installation-settings.service.js';

/**
 * The account is locked after too many failed passwords or codes (from any address). Said only
 * after the password was right (at the code step): at sign-in it would tell that an address
 * has an account.
 */
const accountLocked = (until: Date) =>
  tooManyRequests({
    statusCode: 429,
    code: 'ACCOUNT_LOCKED',
    message: 'Too many failed attempts. Try again later.',
    retryAfter: Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000)),
  });

/** Failed passwords and codes, and the lock of an account that has too many in a row. */
@Injectable()
export class AuthLockout {
  private readonly logger = new Logger('Auth');
  /** Lock notices sent lately, one a day per account (`notifyLocked`). */
  private readonly notices: Once;

  constructor(
    @Inject(AUTH_REPO) private readonly repo: AuthRepo,
    @Inject(MAILER) private readonly mailer: Mailer,
    private readonly installation: InstallationSettings,
    @Inject(ThrottlerStorage) throttle: ThrottlerStorage,
  ) {
    this.notices = new Once(throttle);
  }

  /**
   * Counts an attempt (a code, or the password of an invitation to an existing account) BEFORE
   * it is checked, atomically in the database; refuses it without checking when the account is
   * already locked. The count is cleared by `succeeded` when the answer is right.
   */
  async attempt(userId: string): Promise<{ locksAt: Date | null }> {
    const { loginLockAfter, loginLockMinutes } = this.installation.get();
    if (!loginLockAfter) return { locksAt: null };
    const r = await this.repo.attempt(userId, loginLockAfter, loginLockMinutes * 60);
    if (r.lockedUntil) throw accountLocked(r.lockedUntil);
    return { locksAt: r.locksAt };
  }

  /** A wrong answer that was the last one allowed: the owner hears of the lock. */
  async lockedBy(userId: string, attempt: { locksAt: Date | null }) {
    if (attempt.locksAt)
      await this.notifyLocked(userId, attempt.locksAt).catch((e: unknown) =>
        this.logger.error(`Could not send the lock notice of ${userId}: ${String(e)}`),
      );
  }

  /**
   * A failed password or code; enough in a row lock the account (LOGIN_LOCK_AFTER), and its
   * owner is told: sign-in then refuses even the right password without saying why.
   */
  async countFailure(userId: string) {
    const { loginLockAfter, loginLockMinutes } = this.installation.get();
    if (!loginLockAfter) return;
    const until = await this.repo.failed(userId, loginLockAfter, loginLockMinutes * 60);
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
        text: `Hello ${row.name},\n\nThere were ${this.installation.get().loginLockAfter} failed attempts in a row to sign in to your WanSurvey account, so it is locked until ${until.toISOString().slice(0, 16).replace('T', ' ')} UTC. Until then even the right password is refused.\n\nIf it was not you, someone may be guessing your password: choose a new one once the lock ends, and tell your administrator.`,
        idempotencyKey: `locked:${userId}:${until.getTime()}`,
      });
    } catch (e) {
      await this.notices.release(key);
      throw e;
    }
  }
}
