import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Body,
  Controller,
  Get,
  Inject,
  Put,
  Query,
  Req,
  Res,
} from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { ROLE_RANK } from '@wansurvey/schema';
import {
  Auth,
  Public,
  RequirePermission,
  RequireRecentAuth,
  tenantRank,
  type AuthContext,
} from '../common/auth-context.js';
import { Tenancy } from '../tenants/tenancy.js';
import { requestCookie, sessionCookie, setSessionCookies } from '../common/cookies.js';
import { encryptField } from '../common/crypto.js';
import { keysOf, SEALED } from '../common/keys.js';
import { ZodPipe } from '../common/zod.js';
import { CONFIG, loadConfig, type AppConfig } from '../config.js';
import { AUTH_REPO, type AuthRepo, type SsoRow } from './auth-repo.js';
import type { ClientInfo } from './auth.service.js';
import { SsoConfigs } from './sso-config.js';
import { safeReturnTo, SsoError, SsoService } from './sso.service.js';
import { UUID_RE } from '../common/uuid.js';
import { InstallationSettings } from '../settings/installation-settings.service.js';

export const SSO_STATE_COOKIE = 'ws_sso';
// Set by /api/v1/auth/sso/start, read by the callback (/api/auth/entra/callback): their common root.
const SSO_COOKIE_PATH = '/api';

const StartQuery = z.object({
  org: z.string().min(1).max(64).optional(),
  email: z.string().email().max(254).optional(),
  returnTo: z.string().max(512).optional(),
});
const ReauthQuery = z.object({ returnTo: z.string().max(512).optional() });
const CallbackQuery = z.object({
  code: z.string().min(1).max(4096).optional(),
  state: z.string().min(1).max(256).optional(),
  error: z.string().max(256).optional(),
});

const SsoSettings = z
  .object({
    /** Not needed (ignored) when the deployment sets the directory (ENTRA_*). */
    entraTenantId: z
      .string()
      .regex(UUID_RE, 'Directory (tenant) ID from the Entra app registration')
      .optional(),
    clientId: z
      .string()
      .regex(UUID_RE, 'Application (client) ID from the Entra app registration')
      .optional(),
    /** Omit to keep the stored secret. */
    clientSecret: z.string().min(1).max(512).optional(),
    enabled: z.boolean(),
    enforceSso: z.boolean().default(false),
    /** Omit to keep the stored choice (a new organisation: true). */
    autoProvision: z.boolean().optional(),
    allowedDomains: z
      .array(z.string().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/i, 'A domain such as agency.org'))
      .max(50)
      .default([]),
  })
  .refine((s) => !s.enforceSso || s.enabled, {
    message: 'Enable Microsoft sign-in before requiring it',
    path: ['enforceSso'],
  })
  .refine((s) => !s.enabled || s.allowedDomains.length > 0, {
    message: 'List at least one e-mail domain whose people may sign in',
    path: ['allowedDomains'],
  });

const ssoLimit = { default: { limit: () => loadConfig().LOGIN_RATE_LIMIT * 3, ttl: 60_000 } };

function client(req: Request): ClientInfo {
  return { ip: req.ip ?? null, userAgent: req.headers['user-agent'] ?? null };
}

/** What both addresses of the callback do. */
abstract class SsoCallbackBase {
  constructor(
    protected readonly sso: SsoService,
    @Inject(CONFIG) protected readonly config: AppConfig,
    private readonly installation: InstallationSettings,
  ) {}

  protected failRedirect(res: Response, code: string) {
    res.clearCookie(SSO_STATE_COOKIE, { path: SSO_COOKIE_PATH });
    res.redirect(302, `${this.config.PUBLIC_URL}/login?sso_error=${encodeURIComponent(code)}`);
  }

  /**
   * A re-authentication that failed goes back where it was asked from, still signed in, with
   * `reauth_error=<code>` (the web app's dialog says why); not to the sign-in page.
   */
  protected reauthFailRedirect(res: Response, returnTo: string, code: string) {
    res.clearCookie(SSO_STATE_COOKIE, { path: SSO_COOKIE_PATH });
    const to = new URL(`${this.config.PUBLIC_URL}${safeReturnTo(returnTo)}`);
    to.searchParams.set('reauth_error', code);
    res.redirect(302, to.toString());
  }

  protected async finish(q: z.infer<typeof CallbackQuery>, req: Request, res: Response) {
    let tenantId: string | null = null;
    let reauthReturn: string | null = null;
    try {
      const st = this.sso.readState(requestCookie(req, SSO_STATE_COOKIE), q.state);
      tenantId = st.tenantId;
      if (st.reauth) reauthReturn = st.returnTo;
      if (q.error || !q.code)
        throw new SsoError(q.error ? 'microsoft_error' : 'missing_code', st.tenantId);
      if (st.reauth) {
        const done = await this.sso.reauthenticate(
          st,
          q.code,
          sessionCookie(req, this.config),
          client(req),
        );
        res.clearCookie(SSO_STATE_COOKIE, { path: SSO_COOKIE_PATH });
        res.redirect(302, `${this.config.PUBLIC_URL}${done.returnTo}`);
        return;
      }
      const result = await this.sso.callback(st, q.code, client(req), () =>
        this.sso.signedInUser(sessionCookie(req, this.config)),
      );
      res.clearCookie(SSO_STATE_COOKIE, { path: SSO_COOKIE_PATH });
      setSessionCookies(
        res,
        this.config,
        result.cookie,
        result.csrfToken,
        this.installation.get().sessionAbsoluteHours,
      );
      res.redirect(302, `${this.config.PUBLIC_URL}${result.returnTo}`);
    } catch (e) {
      if (!(e instanceof SsoError)) throw e;
      await this.sso.recordFailure(e.tenantId ?? tenantId, e.code, client(req));
      if (reauthReturn !== null) this.reauthFailRedirect(res, reauthReturn, e.code);
      else this.failRedirect(res, e.code);
    }
  }
}

/** Browser-facing Microsoft sign-in: where it starts. */
@ApiTags('auth')
@Controller('auth/sso')
export class SsoController extends SsoCallbackBase {
  private stateCookieOptions() {
    return {
      httpOnly: true,
      sameSite: 'lax' as const, // sent on Microsoft's top-level redirect back to us
      secure: this.config.NODE_ENV === 'production',
      path: SSO_COOKIE_PATH,
    };
  }

  /** `?org=<slug>` or `?email=<address>` (organisation found from the e-mail domain). */
  @Public()
  @Throttle(ssoLimit)
  @Get('start')
  async start(@Query(new ZodPipe(StartQuery)) q: z.infer<typeof StartQuery>, @Res() res: Response) {
    try {
      const { url, cookie } = await this.sso.start(q);
      res.cookie(SSO_STATE_COOKIE, cookie, { ...this.stateCookieOptions(), maxAge: 10 * 60_000 });
      res.redirect(302, url);
    } catch (e) {
      if (e instanceof SsoError) return this.failRedirect(res, e.code);
      throw e;
    }
  }

  /**
   * Signing in again with Microsoft within a session opened with it, for the sensitive actions
   * (403 `REAUTH_REQUIRED`): Microsoft is asked to take the credentials again, and the browser
   * comes back to `returnTo` (the web app opens this in a window of its own and goes on with the
   * action once it is done). A session of a password goes through `POST /auth/reauth` instead.
   */
  @Throttle(ssoLimit)
  @Get('reauth')
  async reauth(
    @Auth() ctx: AuthContext,
    @Query(new ZodPipe(ReauthQuery)) q: z.infer<typeof ReauthQuery>,
    @Res() res: Response,
  ) {
    if (ctx.authMethod !== 'sso')
      throw new BadRequestException({
        code: 'REAUTH_WITH_PASSWORD',
        message: 'This session signed in with a password: enter it again',
      });
    try {
      const { url, cookie } = await this.sso.startReauth(ctx, ctx.idpTenant, q.returnTo);
      res.cookie(SSO_STATE_COOKIE, cookie, { ...this.stateCookieOptions(), maxAge: 10 * 60_000 });
      res.redirect(302, url);
    } catch (e) {
      if (e instanceof SsoError) return this.reauthFailRedirect(res, q.returnTo ?? '/', e.code);
      throw e;
    }
  }
}

/** Where Microsoft sends the person back (ENTRA_REDIRECT_URI): the same address in every app. */
@ApiTags('auth')
@Controller('api/auth/entra')
export class EntraCallbackController extends SsoCallbackBase {
  @Public()
  @Throttle(ssoLimit)
  @Get('callback')
  callback(
    @Query(new ZodPipe(CallbackQuery)) q: z.infer<typeof CallbackQuery>,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    return this.finish(q, req, res);
  }
}

/** Organisation settings for Microsoft sign-in. The client secret is write-only. */
@ApiTags('tenant')
@Controller('tenant/sso')
export class SsoSettingsController {
  constructor(
    @Inject(AUTH_REPO) private readonly repo: AuthRepo,
    private readonly audit: AuditService,
    private readonly sso: SsoService,
    private readonly configs: SsoConfigs,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly tenancy: Tenancy,
  ) {}

  @Get()
  @RequirePermission('tenant.manage')
  async get(@Auth() ctx: AuthContext) {
    return this.repo.inTenant(ctx.tenantId, async (t) => this.present(await t.ssoSettings()));
  }

  @Put()
  @RequirePermission('tenant.manage')
  @RequireRecentAuth()
  @ApiBody({ schema: z.toJSONSchema(SsoSettings, { io: 'input' }) as object })
  async put(
    @Auth() ctx: AuthContext,
    @Body(new ZodPipe(SsoSettings)) body: z.infer<typeof SsoSettings>,
  ) {
    // With the deployment's directory (ENTRA_*) the organisation keeps what is its own: on or off,
    // its domains, whether Microsoft is required; the directory and secret saved with them are the
    // deployment's.
    // Without local accounts Microsoft is the only way in: turned off, nobody of the organisation
    // could sign in again (to turn it back on either).
    if (!this.config.LOCAL_LOGIN_ENABLED && !body.enabled)
      throw new BadRequestException({
        code: 'SSO_ONLY_WAY_IN',
        message: 'Microsoft sign-in is the only way in here: it cannot be turned off',
      });
    const directory = this.configs.deploymentDirectory();
    const entraTenantId = directory?.entraTenantId ?? body.entraTenantId;
    const clientId = directory?.clientId ?? body.clientId;
    if (!entraTenantId || !clientId)
      throw new BadRequestException({
        code: 'SSO_IDS_REQUIRED',
        message: 'Add the directory (tenant) ID and the application (client) ID',
      });
    // A domain belongs to one organisation: two would make e-mail sign-in ambiguous, and one
    // could claim another's addresses.
    const domains = [...new Set(body.allowedDomains.map((d) => d.toLowerCase()))];
    const taken = (domain: string) =>
      new ConflictException({
        code: 'DOMAIN_TAKEN',
        message: `The domain ${domain} is already used by another organisation`,
      });
    const outside = directory?.allowedDomains.length
      ? domains.filter((d) => !directory.allowedDomains.includes(d))
      : [];
    if (outside.length)
      throw new BadRequestException({
        code: 'DOMAIN_NOT_ALLOWED',
        message: `The deployment's directory does not serve: ${outside.join(', ')}`,
      });
    const saved = await this.repo.inTenant(ctx.tenantId, async (t) => {
      // One organisation saves its domains at a time, and checks them once the saves before it
      // have committed: two saving the same domain at once cannot both get it.
      await t.lockSsoDomains();
      for (const domain of domains) {
        const owners = await t.ssoDomainOwners(domain);
        if (owners.some((id) => id !== ctx.tenantId)) throw taken(domain);
      }
      const current = await t.ssoSettings();
      // A domain is claimed first come, first served, and whoever holds it decides who of that
      // domain signs in to which organisation. With several organisations and no list of the
      // deployment's domains (ENTRA_ALLOWED_DOMAINS, set by those who run the installation), a
      // domain this organisation does not hold yet is claimed only by one of its owners (people
      // the operators appointed), not by any administrator. Domains it holds already stay
      // editable by administrators, and one organisation alone (SINGLE_TENANT) has nobody to
      // take a domain from.
      const fresh = domains.filter((d) => !(current?.allowedDomains ?? []).includes(d));
      if (
        fresh.length &&
        !this.tenancy.single &&
        !directory?.allowedDomains.length &&
        tenantRank(ctx.memberships) < ROLE_RANK.owner
      )
        throw new ForbiddenException({
          code: 'DOMAIN_OWNER_ONLY',
          message: `Only an owner of the organisation can add a sign-in domain: ${fresh.join(', ')}`,
          domains: fresh,
        });
      const secretEnc = directory
        ? null
        : body.clientSecret
          ? encryptField(
              body.clientSecret,
              keysOf(this.config),
              SEALED.ssoClientSecret(ctx.tenantId),
            )
          : (current?.clientSecretEnc ?? null);
      if (body.enabled && !directory && !secretEnc) {
        throw new BadRequestException({
          code: 'SSO_SECRET_REQUIRED',
          message: 'Add the client secret from the Entra app registration',
        });
      }
      const row = await t.saveSso({
        entraTenantId: entraTenantId.toLowerCase(),
        clientId: clientId.toLowerCase(),
        clientSecretEnc: secretEnc,
        enabled: body.enabled,
        enforceSso: body.enforceSso,
        autoProvision: body.autoProvision ?? current?.autoProvision ?? true,
        allowedDomains: domains,
      });
      const { clientSecret: _secret, ...audited } = body;
      await this.audit.audited(t, ctx, {
        action: 'tenant.sso_updated',
        targetType: 'tenant',
        targetId: ctx.tenantId,
        details: { ...audited, clientSecretChanged: !!body.clientSecret },
      });
      return this.present(row);
    });
    // Once committed: every process reads the new settings on the next sign-in.
    await this.configs.changed(ctx.tenantId);
    return saved;
  }

  private present(row: SsoRow | null) {
    const directory = this.configs.deploymentDirectory();
    return {
      configured: !!row,
      /** The directory and its secret are the deployment's (ENTRA_*): shown, not edited. */
      managedByDeployment: !!directory,
      entraTenantId: directory?.entraTenantId ?? row?.entraTenantId ?? null,
      clientId: directory?.clientId ?? row?.clientId ?? null,
      hasClientSecret: !!directory || !!row?.clientSecretEnc,
      enabled: row?.enabled ?? false,
      enforceSso: row?.enforceSso ?? false,
      autoProvision: row?.autoProvision ?? true,
      /** ENTRA_AUTO_PROVISION=false: the deployment forbids it for every organisation. */
      autoProvisionAllowed: this.config.ENTRA_AUTO_PROVISION,
      allowedDomains: row?.allowedDomains ?? [],
      /** Domains the deployment's directory serves, when it limits them (empty: any). */
      deploymentDomains: directory?.allowedDomains ?? [],
      /** Register this exact URL as a Web redirect URI in the Entra app registration. */
      redirectUri: this.sso.redirectUri,
    };
  }
}
