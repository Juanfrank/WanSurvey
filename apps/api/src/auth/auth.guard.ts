import {
  ForbiddenException,
  Inject,
  Injectable,
  UnauthorizedException,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ThrottlerStorage } from '@nestjs/throttler';
import type { ApiKeyScope, Permission } from '@wansurvey/schema';
import { ApiKeysService, RATE_LIMIT_POLICY, rateLimitField } from '../apikeys/api-keys.service.js';
import {
  AFTER_CLOSE,
  ALLOW_PENDING_MFA,
  can,
  FIELDWORK,
  EXT_API,
  EXT_SCOPE,
  IS_PUBLIC,
  isClosed,
  isDraft,
  notOpen,
  RECENT_AUTH,
  REQUIRED_PERMISSION,
  requireRecentAuth,
  type RecentAuthRequirement,
  type AuthContext,
  type FieldWorkOptions,
  type AuthedRequest,
  type PermissionRequirement,
} from '../common/auth-context.js';
import { CSRF_HEADER, sessionCookie } from '../common/cookies.js';
import { safeEqual, sha256Hex } from '../common/crypto.js';
import {
  forgetCredential,
  isKnownAnywhere,
  isKnownCredential,
  rememberCredential,
} from '../common/known-credentials.js';
import { AuthFailureLimit, ipOf, tooManyFailures } from '../common/throttle.js';
import { CONFIG, type AppConfig } from '../config.js';
import { AUTH_REPO, grantsOf, heldGrantsOf, type AuthRepo } from './auth-repo.js';
import { isUuid } from '../db/common.js';
import { Tenancy } from '../tenants/tenancy.js';
import { projectClosed } from '../common/errors.js';
import { entraMfaRequired } from './sso-mfa.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const TOUCH_INTERVAL_MS = 60_000;

/** Parses `<tenantId>.<token>` from the session cookie. */
export function parseSessionCookie(value: unknown): { tenantId: string; token: string } | null {
  if (typeof value !== 'string') return null;
  const dot = value.indexOf('.');
  const tenantId = value.slice(0, dot);
  const token = value.slice(dot + 1);
  if (dot < 0 || !isUuid(tenantId) || token.length < 20) return null;
  return { tenantId, token };
}

/**
 * Whether a state-changing request with the session cookie comes from another site, as the
 * browser says (`Sec-Fetch-Site`). Defence in depth on top of the CSRF token: a page elsewhere
 * cannot read the token, and its writes are refused even before that is checked. A request
 * without the header (an older browser, a client that is not a browser) is left to the token.
 */
export function crossSiteWrite(method: string, secFetchSite: unknown): boolean {
  return !SAFE_METHODS.has(method) && secFetchSite === 'cross-site';
}

/**
 * Global guard, in order: a write from another site (`Sec-Fetch-Site`) → session (cookie) →
 * idle/absolute expiry → MFA state (and Microsoft's proof of MFA where ENTRA_REQUIRE_MFA asks for
 * it) → CSRF on state-changing requests → permission (tenant-wide or project-scoped) → a recent
 * sign-in for the sensitive actions (`RequireRecentAuth`). Every endpoint is protected unless
 * marked @Public(); the integration API (`ExtApi`) takes a bearer key instead of all this.
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly failures: AuthFailureLimit;

  constructor(
    private readonly reflector: Reflector,
    @Inject(AUTH_REPO) private readonly repo: AuthRepo,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly keys: ApiKeysService,
    private readonly tenancy: Tenancy,
    @Inject(ThrottlerStorage) storage: ThrottlerStorage,
  ) {
    this.failures = new AuthFailureLimit(config.AUTH_FAILURES_PER_IP, storage);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;

    const req = context.switchToHttp().getRequest<AuthedRequest>();
    // The integration API: a bearer key and nothing else (no cookie, no CSRF, no person).
    if (this.reflector.getAllAndOverride<boolean>(EXT_API, targets)) {
      const header = req.headers.authorization ?? '';
      req.auth = await this.checked(context, `key:${header}`, () =>
        this.loadKey(
          req,
          context.switchToHttp().getResponse<{ setHeader(n: string, v: string): void }>(),
          this.reflector.get<ApiKeyScope>(EXT_SCOPE, context.getHandler()),
        ),
      );
      return true;
    }
    // Only routes that take the session cookie get here: the public ones (sign-in, respondents,
    // the mail and SMS providers' webhooks) and the integration API returned above.
    if (crossSiteWrite(req.method, req.headers['sec-fetch-site']))
      throw new ForbiddenException({
        code: 'CROSS_SITE',
        message: 'This request came from another site',
      });
    const cookie = sessionCookie(req, this.config);
    const auth =
      typeof cookie === 'string' && parseSessionCookie(cookie)
        ? await this.checked(context, cookie, () => this.loadSession(req))
        : await this.loadSession(req);
    req.auth = auth;

    const allowPending = this.reflector.getAllAndOverride<boolean>(ALLOW_PENDING_MFA, targets);
    if (auth.mfaState !== 'ok' && !allowPending) {
      throw new ForbiddenException({
        code: auth.mfaState === 'enroll' ? 'MFA_ENROLLMENT_REQUIRED' : 'MFA_REQUIRED',
        message:
          auth.mfaState === 'enroll'
            ? 'Set up two-factor authentication to continue'
            : 'Enter your authentication code',
      });
    }

    // A Microsoft session without proof of MFA, of someone whose roles now need it (made an
    // administrator since signing in, or a session from before the setting): it has ended, and
    // signing in again is refused until the directory asks for MFA (`mfa_required`).
    if (
      auth.authMethod === 'sso' &&
      auth.mfaMethod !== 'entra' &&
      entraMfaRequired(
        this.config.ENTRA_REQUIRE_MFA,
        (auth.heldGrants ?? auth.memberships).map((g) => g.role),
      )
    )
      throw new UnauthorizedException({
        code: 'SSO_MFA_REQUIRED',
        message: 'Your role needs multi-factor authentication with Microsoft; sign in again',
      });

    if (!SAFE_METHODS.has(req.method)) {
      const header = req.headers[CSRF_HEADER];
      if (typeof header !== 'string' || !safeEqual(header, auth.csrfToken)) {
        throw new ForbiddenException({ code: 'CSRF', message: 'Missing or invalid CSRF token' });
      }
    }

    const requirement = this.reflector.getAllAndOverride<PermissionRequirement | undefined>(
      REQUIRED_PERMISSION,
      targets,
    );
    if (requirement) {
      const param = requirement.projectParam ? req.params[requirement.projectParam] : undefined;
      const projectId = typeof param === 'string' ? param : undefined;
      if (requirement.projectParam && !isUuid(projectId))
        throw new ForbiddenException({ code: 'FORBIDDEN', message: 'Forbidden' });
      const wanted: readonly Permission[] = Array.isArray(requirement.permission)
        ? requirement.permission
        : [requirement.permission as Permission];
      const scope = requirement.anyProject ? 'any' : (projectId ?? null);
      // Sending back work done before the project closed: with the roles held then.
      const afterClose = this.reflector.getAllAndOverride<boolean>(AFTER_CLOSE, targets);
      const grants = afterClose ? (auth.heldGrants ?? auth.memberships) : auth.memberships;
      if (!wanted.some((p) => can(grants, p, scope))) {
        // A field role in a project that has been closed: said as such, not as a missing role.
        const held = auth.heldGrants ?? [];
        if (projectId && isClosed(auth, projectId) && wanted.some((p) => can(held, p, projectId)))
          throw new ForbiddenException({
            code: 'PROJECT_CLOSED',
            message: 'This project is closed',
          });
        throw new ForbiddenException({
          code: 'FORBIDDEN',
          message: 'You do not have permission to do this',
        });
      }
      const fieldwork = this.reflector.getAllAndOverride<FieldWorkOptions | undefined>(
        FIELDWORK,
        targets,
      );
      if (projectId && fieldwork && isClosed(auth, projectId)) throw projectClosed();
      // A draft is set up, not worked (ADR 0003).
      if (projectId && fieldwork && !fieldwork.inDraft && isDraft(auth, projectId)) throw notOpen();
    }
    const recent = this.reflector.getAllAndOverride<RecentAuthRequirement | undefined>(
      RECENT_AUTH,
      targets,
    );
    if (recent) requireRecentAuth(auth, recent.maxAgeMinutes ?? this.config.REAUTH_MAX_AGE_MINUTES);
    return true;
  }

  /**
   * Opens a credential the database has to check (a session cookie or an API key), counting a
   * refusal against the request's address; an address with too many refusals lately gets 429
   * before the database is asked, unless this credential was accepted here lately (L16).
   */
  private async checked<T>(
    context: ExecutionContext,
    credential: string,
    open: () => Promise<T>,
  ): Promise<T> {
    const req = context.switchToHttp().getRequest<AuthedRequest>();
    const ip = ipOf(req as unknown as Record<string, unknown>);
    let leave = () => {};
    try {
      if (!isKnownCredential(credential)) {
        const entry = await this.failures.enter(ip);
        leave = entry.leave;
        // Over the limit: only a credential another instance accepted lately is looked up.
        if (entry.wait > 0 && !(await isKnownAnywhere(credential))) {
          context
            .switchToHttp()
            .getResponse<{ setHeader(n: string, v: string): void }>()
            .setHeader('Retry-After', String(entry.wait));
          throw tooManyFailures();
        }
      }
      let opened: T;
      try {
        opened = await open();
      } catch (e) {
        // Whatever went wrong, it is not known to be good any more; only a refusal counts.
        forgetCredential(credential);
        if (e instanceof UnauthorizedException) await this.failures.fail(ip);
        throw e;
      }
      rememberCredential(credential);
      return opened;
    } finally {
      leave();
    }
  }

  private async loadKey(
    req: AuthedRequest,
    res: { setHeader(n: string, v: string): void },
    scope: ApiKeyScope | undefined,
  ): Promise<AuthContext> {
    // Every answer to a known key says its quota and what is left of it, the 429 included.
    const key = await this.keys.authenticate(req.headers.authorization, req.ip ?? null, (r) => {
      res.setHeader('RateLimit-Policy', RATE_LIMIT_POLICY);
      res.setHeader('RateLimit', rateLimitField(r));
    });
    // Single-tenant mode: a key of another organisation in the database opens nothing.
    if (!(await this.tenancy.allows(key.tenantId)))
      throw new UnauthorizedException({ code: 'INVALID_API_KEY', message: 'Invalid API key' });
    if (scope && !key.scopes.includes(scope))
      throw new ForbiddenException({
        code: 'MISSING_SCOPE',
        message: `This key does not have the scope ${scope}`,
      });
    return {
      tenantId: key.tenantId,
      // Whatever the key writes (its audit entries) is attributed to the person who made it.
      userId: key.createdBy,
      sessionId: key.id,
      email: 'api-key',
      memberships: [],
      mfaState: 'ok',
      mfaMethod: null,
      authMethod: 'apikey',
      idpTenant: null,
      csrfToken: '',
      ip: req.ip ?? null,
      userAgent: req.headers['user-agent'] ?? null,
      apiKey: { id: key.id, scopes: key.scopes, projectId: key.projectId },
    };
  }

  private async loadSession(req: AuthedRequest): Promise<AuthContext> {
    const cookie = parseSessionCookie(sessionCookie(req, this.config));
    if (!cookie)
      throw new UnauthorizedException({ code: 'UNAUTHENTICATED', message: 'Sign in required' });
    // Single-tenant mode: a session of another organisation in the database (from before the
    // mode was turned on) has ended.
    if (!(await this.tenancy.allows(cookie.tenantId)))
      throw new UnauthorizedException({
        code: 'SESSION_EXPIRED',
        message: 'Your session has ended; sign in again',
      });
    const now = new Date();
    const idleMs = this.config.SESSION_IDLE_MINUTES * 60_000;

    const session = await this.repo.session(
      cookie.tenantId,
      sha256Hex(cookie.token),
      now,
      idleMs,
      TOUCH_INTERVAL_MS,
    );
    const auth: AuthContext | null = session && {
      tenantId: cookie.tenantId,
      userId: session.userId,
      sessionId: session.id,
      email: session.email,
      memberships: grantsOf(session),
      heldGrants: heldGrantsOf(session),
      closedProjects: new Map(
        (session.closedProjects ?? []).map((p) => [p.id.toLowerCase(), p.closedAt] as const),
      ),
      draftProjects: new Set((session.draftProjects ?? []).map((id) => id.toLowerCase())),
      mfaState: session.mfaState as AuthContext['mfaState'],
      mfaMethod: session.mfaMethod as AuthContext['mfaMethod'],
      authMethod: session.authMethod as AuthContext['authMethod'],
      idpTenant: session.idpTenant,
      authenticatedAt: session.authenticatedAt ?? null,
      csrfToken: session.csrfToken,
      ip: req.ip ?? null,
      userAgent: req.headers['user-agent'] ?? null,
    };
    if (!auth)
      throw new UnauthorizedException({
        code: 'SESSION_EXPIRED',
        message: 'Your session has ended; sign in again',
      });
    return auth;
  }
}
