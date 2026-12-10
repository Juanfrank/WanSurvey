import { ForbiddenException, Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { ThrottlerStorage } from '@nestjs/throttler';
import { must } from '@wansurvey/schema';
import { createHmac, randomUUID } from 'node:crypto';
import { sha256Hex } from '../common/crypto.js';
import { keysOf, limitKey } from '../common/keys.js';
import { CONFIG, type AppConfig } from '../config.js';
import { JobsService } from '../jobs/jobs.service.js';
import { MAILER, type Mailer } from '../mail/mailer.js';
import { AUTH_REPO, type AuthRepo } from './auth-repo.js';
import { AuthAccounts } from './auth-accounts.service.js';
import { hashPassword, linkInvalid } from './auth-credentials.js';
import type { ClientInfo } from './auth.service.js';

/** The background job that sends a password reset link (see `forgotPassword`). */
const RESET_JOB = 'auth.password_reset_mail';
/** Reset links one address can ask for in an hour (L8); the ones past it are dropped quietly. */
const FORGOT_PER_HOUR = 3;

/** The "forgot your password" flow: the request, the background mail, and the new password. */
@Injectable()
export class AuthPasswordReset implements OnModuleInit {
  constructor(
    @Inject(AUTH_REPO) private readonly repo: AuthRepo,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(MAILER) private readonly mailer: Mailer,
    private readonly jobs: JobsService,
    @Inject(ThrottlerStorage) private readonly throttle: ThrottlerStorage,
    private readonly accounts: AuthAccounts,
  ) {}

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
    if (
      !user ||
      !['active', 'pending'].includes(user.status) ||
      !(await this.accounts.reachable(user.id))
    )
      return;
    const derived = request ? this.resetTokenOf(request) : undefined;
    const token = await this.repo.inUser(user.id, async (t) => {
      const state = derived ? await t.tokenState(derived) : null;
      if (state === 'spent') return null;
      const row = must(await t.credentials(user.id), 'the row of the user asking for a reset link');
      if (state === 'live' && derived) return { raw: derived, email: row.email, issued: false };
      // FORGOT_PER_HOUR links an hour per account, counted in the database too: the count above
      // is per process without Redis (each HTTP process, each instance), this one is shared.
      if ((await t.recentTokens(user.id, 'password_reset', 3_600_000)) >= FORGOT_PER_HOUR)
        return null;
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
      await this.accounts.auditEverywhere(user.id, {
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
    const token = await this.accounts.peekToken(input.token, 'password_reset');
    if (!(await this.accounts.reachable(token.userId))) throw linkInvalid();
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
    await this.accounts.auditEverywhere(token.userId, {
      action: 'auth.password_reset',
      actorUserId: token.userId,
      targetType: 'user',
      targetId: token.userId,
      ...client,
    });
  }
}
