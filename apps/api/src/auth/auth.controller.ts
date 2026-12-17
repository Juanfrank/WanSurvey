import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UnsupportedMediaTypeException,
} from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AllowPendingMfa, Auth, Public, type AuthContext } from '../common/auth-context.js';
import { clearSessionCookies, setSessionCookies } from '../common/cookies.js';
import { ZodPipe } from '../common/zod.js';
import { CONFIG, loadConfig, type AppConfig } from '../config.js';
import { Tenancy } from '../tenants/tenancy.js';
import { AuthPasswordReset } from './auth-password-reset.service.js';
import { AuthSessions } from './auth-sessions.service.js';
import { AuthTotp } from './auth-totp.service.js';
import { AuthService, MIN_PASSWORD_LENGTH, type ClientInfo } from './auth.service.js';
import { InstallationSettings } from '../settings/installation-settings.service.js';

const LoginBody = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(512),
  /** Organisation slug or id; defaults to the one used last. Ignored in single-tenant mode. */
  tenant: z.string().min(1).max(64).optional(),
});
const SwitchBody = z.object({ tenantId: z.string().uuid() });
const TermsBody = z.object({ version: z.number().int().min(1) });
const CodeBody = z.object({ code: z.string().regex(/^\d{6}$/) });
const Password = z
  .string()
  .min(MIN_PASSWORD_LENGTH, `At least ${MIN_PASSWORD_LENGTH} characters`)
  .max(512);
const TokenPasswordBody = z.object({ token: z.string().min(20).max(512), password: Password });
const ForgotBody = z.object({ email: z.string().email().max(254) });
const ReauthBody = z.object({
  password: z.string().min(1).max(512),
  /** The authenticator's code, for an account that has one. */
  code: z
    .string()
    .regex(/^\d{6}$/)
    .optional(),
});

const authLimit = { default: { limit: () => loadConfig().LOGIN_RATE_LIMIT, ttl: 60_000 } };

/**
 * The public sign-in forms take JSON only, as the web app sends them. A page on another site can
 * make the browser post an HTML form (urlencoded, multipart or plain text) here without any
 * check, but not a JSON request: that one needs the site's permission (CORS, which is not
 * given). This stops login CSRF: signing a victim into the attacker's account, or accepting an
 * invitation or resetting a password in their browser.
 */
function jsonOnly(req: Request) {
  if (!req.is('application/json'))
    throw new UnsupportedMediaTypeException({
      code: 'JSON_REQUIRED',
      message: 'Send the request as application/json',
    });
}

function client(req: Request): ClientInfo {
  return { ip: req.ip ?? null, userAgent: req.headers['user-agent'] ?? null };
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly totp: AuthTotp,
    private readonly passwordReset: AuthPasswordReset,
    private readonly sessions: AuthSessions,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly tenancy: Tenancy,
    private readonly installation: InstallationSettings,
  ) {}

  /** With password sign-in off (LOCAL_LOGIN_ENABLED=false), every password route answers this. */
  private passwordsOff() {
    if (this.config.LOCAL_LOGIN_ENABLED) return;
    throw new ForbiddenException({
      code: 'LOCAL_LOGIN_DISABLED',
      message: 'Sign in with Microsoft',
      ssoStartUrl: `${this.config.PUBLIC_URL}/api/v1/auth/sso/start`,
    });
  }

  /**
   * The web app's public configuration: what the sign-in page offers (the password form, and
   * whether Microsoft needs the e-mail to find the organisation), whether the installation
   * serves a single organisation (SINGLE_TENANT: the web app hides what is about several), and
   * who must use two-step verification with a password (`everyone`, or only owners and
   * administrators where the server relaxes it for development and tests).
   */
  @Public()
  @Get('methods')
  methods() {
    return {
      password: this.config.LOCAL_LOGIN_ENABLED,
      // With one organisation there is nothing to find from the e-mail's domain.
      microsoftNeedsEmail: !this.tenancy.single,
      singleTenant: this.tenancy.single,
      passwordTwoStep: this.config.PASSWORD_2FA_REQUIRED ? 'everyone' : 'admins',
    };
  }

  @Public()
  @Throttle(authLimit)
  @Post('login')
  @HttpCode(200)
  @ApiBody({ schema: z.toJSONSchema(LoginBody) as object })
  async login(
    @Body(new ZodPipe(LoginBody)) body: z.infer<typeof LoginBody>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    jsonOnly(req);
    this.passwordsOff();
    const result = await this.auth.login(body, client(req));
    setSessionCookies(
      res,
      this.config,
      result.cookie,
      result.csrfToken,
      this.installation.get().sessionAbsoluteHours,
    );
    return {
      mfaState: result.mfaState,
      csrfToken: result.csrfToken,
      tenant: result.tenant,
      tenants: result.tenants,
    };
  }

  // Not before the second factor: the person's organisations are for a session fully signed in.
  @Get('tenants')
  tenants(@Auth() ctx: AuthContext) {
    this.tenancy.refuseIfSingle();
    return this.auth.listTenants(ctx);
  }

  @Post('switch-tenant')
  @HttpCode(200)
  @ApiBody({ schema: z.toJSONSchema(SwitchBody) as object })
  async switchTenant(
    @Auth() ctx: AuthContext,
    @Body(new ZodPipe(SwitchBody)) body: z.infer<typeof SwitchBody>,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    this.tenancy.refuseIfSingle();
    const result = await this.auth.switchTenant(ctx, body.tenantId, client(req));
    setSessionCookies(
      res,
      this.config,
      result.cookie,
      result.csrfToken,
      this.installation.get().sessionAbsoluteHours,
    );
    return { mfaState: result.mfaState, csrfToken: result.csrfToken, tenant: result.tenant };
  }

  @AllowPendingMfa()
  @Post('logout')
  @HttpCode(204)
  async logout(@Auth() ctx: AuthContext, @Res({ passthrough: true }) res: Response) {
    await this.auth.logout(ctx);
    clearSessionCookies(res, this.config);
  }

  @AllowPendingMfa()
  @Get('me')
  me(@Auth() ctx: AuthContext) {
    return this.auth.me(ctx);
  }

  /**
   * The person's live sessions in this organisation: when each was opened and last used, how it
   * signed in, a coarse description of its device, and which one is this. Never a token.
   */
  @Get('sessions')
  listSessions(@Auth() ctx: AuthContext) {
    return this.sessions.list(ctx);
  }

  /** Ends one of the person's sessions (this one too: its cookies are then cleared). */
  @Delete('sessions/:id')
  @HttpCode(204)
  async revokeSession(
    @Auth() ctx: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { current } = await this.sessions.revoke(ctx, id.toLowerCase());
    if (current) clearSessionCookies(res, this.config);
  }

  /** "Sign out everywhere else": every session of the person here but this one. */
  @Post('sessions/revoke-others')
  @HttpCode(200)
  revokeOtherSessions(@Auth() ctx: AuthContext) {
    return this.sessions.revokeOthers(ctx);
  }

  /**
   * Signing in again within a password session, for the sensitive actions (403
   * `REAUTH_REQUIRED`): the password, and the code when the account has one. A Microsoft
   * session goes through `GET /auth/sso/reauth` instead.
   */
  @Throttle(authLimit)
  @Post('reauth')
  @HttpCode(204)
  @ApiBody({ schema: z.toJSONSchema(ReauthBody) as object })
  async reauth(
    @Auth() ctx: AuthContext,
    @Body(new ZodPipe(ReauthBody)) body: z.infer<typeof ReauthBody>,
  ) {
    this.passwordsOff();
    await this.sessions.reauthenticate(ctx, body);
  }

  /** The person accepts the terms of use and the confidentiality undertaking (version kept). */
  @Post('terms/accept')
  @HttpCode(200)
  acceptTerms(
    @Auth() ctx: AuthContext,
    @Body(new ZodPipe(TermsBody)) body: z.infer<typeof TermsBody>,
  ) {
    return this.auth.acceptTerms(ctx, body.version);
  }

  @AllowPendingMfa()
  @Throttle(authLimit)
  @Post('2fa/setup')
  @HttpCode(200)
  setup2fa(@Auth() ctx: AuthContext) {
    this.passwordsOff();
    return this.totp.setupTotp(ctx);
  }

  @AllowPendingMfa()
  @Throttle(authLimit)
  @Post('2fa/enable')
  @HttpCode(204)
  async enable2fa(
    @Auth() ctx: AuthContext,
    @Body(new ZodPipe(CodeBody)) body: z.infer<typeof CodeBody>,
  ) {
    this.passwordsOff();
    await this.totp.enableTotp(ctx, body.code);
  }

  @AllowPendingMfa()
  @Throttle(authLimit)
  @Post('2fa/verify')
  @HttpCode(204)
  async verify2fa(
    @Auth() ctx: AuthContext,
    @Body(new ZodPipe(CodeBody)) body: z.infer<typeof CodeBody>,
  ) {
    await this.totp.verifyTotp(ctx, body.code);
  }

  @Public()
  @Throttle(authLimit)
  @Post('invitations/accept')
  @HttpCode(204)
  async acceptInvitation(
    @Body(new ZodPipe(TokenPasswordBody)) body: z.infer<typeof TokenPasswordBody>,
    @Req() req: Request,
  ) {
    jsonOnly(req);
    this.passwordsOff();
    await this.auth.acceptInvitation(body, client(req));
  }

  @Public()
  @Throttle(authLimit)
  @Post('password/forgot')
  @HttpCode(204)
  async forgot(
    @Body(new ZodPipe(ForgotBody)) body: z.infer<typeof ForgotBody>,
    @Req() req: Request,
  ) {
    jsonOnly(req);
    this.passwordsOff();
    await this.passwordReset.forgotPassword(body, client(req));
  }

  @Public()
  @Throttle(authLimit)
  @Post('password/reset')
  @HttpCode(204)
  async reset(
    @Body(new ZodPipe(TokenPasswordBody)) body: z.infer<typeof TokenPasswordBody>,
    @Req() req: Request,
  ) {
    jsonOnly(req);
    this.passwordsOff();
    await this.passwordReset.resetPassword(body, client(req));
  }
}
