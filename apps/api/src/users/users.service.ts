import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
} from '@nestjs/common';
import {
  externalAccessOpened,
  must,
  ROLE_PERMISSIONS,
  ROLE_RANK,
  ROLES,
  roleMatrix,
  type Permission,
  twoStepRequired,
  type Role,
  type RoleMatrix,
} from '@wansurvey/schema';
import { uuidv7 } from 'uuidv7';
import { AuditService } from '../audit/audit.service.js';
import { AUTH_REPO, type AuthRepo } from '../auth/auth-repo.js';
import { can, tenantRank, type AuthContext, type MembershipGrant } from '../common/auth-context.js';
import { sha256Hex } from '../common/crypto.js';
import { CONFIG, type AppConfig } from '../config.js';
import { USERS_REPO, type UsersRepo, type UsersTx } from './users-repo.js';
import { MAILER, type Mailer } from '../mail/mailer.js';
import { ORG_REPO, type OrgRepo } from '../projects/org-repo.js';
import { notFound } from '../common/errors.js';
import { invitationMail, mailLanguage } from './invitation-mail.js';

const INVITATION_TTL_HOURS = 7 * 24;

const isRole = (r: string): r is Role => (ROLES as readonly string[]).includes(r);

/** Who invites, for the invitation e-mail (null: an integration key, no person). */
interface Inviter {
  name: string | null;
}

/**
 * The permissions a customised role carries beyond its defaults that the actor does not hold
 * where the role is granted (the defaults are the product's own: granting them is the rank's).
 */
export function permissionsBeyondActor(
  ctx: AuthContext,
  matrix: RoleMatrix,
  role: Role,
  projectId: string | null,
): Permission[] {
  const defaults = new Set(ROLE_PERMISSIONS[role]);
  return matrix[role].filter((p) => !defaults.has(p) && !can(ctx.memberships, p, projectId));
}

@Injectable()
export class UsersService {
  constructor(
    @Inject(USERS_REPO) private readonly repo: UsersRepo,
    @Inject(AUTH_REPO) private readonly authRepo: AuthRepo,
    private readonly audit: AuditService,
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(ORG_REPO) private readonly org: OrgRepo,
  ) {}

  /**
   * Someone of the client organisation given a role that opens interviews, recordings or
   * personal data: only with a reason. Returns what the activity log keeps of it.
   */
  private externalAccess(
    matrix: RoleMatrix,
    before: MembershipGrant[],
    after: MembershipGrant[],
    reason: string | undefined,
  ) {
    const opens = externalAccessOpened(before, after, matrix);
    if (!opens.length) return {};
    if (!reason)
      throw new BadRequestException({
        code: 'REASON_REQUIRED',
        message: 'Say why an external client gets access to interviews or personal data',
      });
    return { external: true, opens, reason };
  }

  /** What each role may do in this organisation (read before the change's transaction). */
  private async matrix(ctx: AuthContext): Promise<RoleMatrix> {
    return roleMatrix((await this.org.inTenant(ctx.tenantId, (o) => o.tenant()))?.rolePermissions);
  }

  async list(ctx: AuthContext) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const rows = await t.members();
      const grants = await t.grants();
      const workload = await t.workload();
      return rows.map((u) => ({
        ...u,
        memberships: grants
          .filter((g) => g.userId === u.id)
          .map((g) => ({ role: g.role, projectId: g.projectId })),
        /** Signed in (e.g. with Microsoft) but no role assigned yet. */
        awaitingRole: u.status === 'active' && !grants.some((g) => g.userId === u.id),
        /**
         * Must set up two-step verification: they may sign in with a password (Microsoft
         * sign-in brings its own MFA), and every password sign-in needs it.
         */
        twoStepRequired:
          this.config.LOCAL_LOGIN_ENABLED &&
          u.hasPassword &&
          twoStepRequired(
            grants.filter((g) => g.userId === u.id).map((g) => g.role),
            this.config.PASSWORD_2FA_REQUIRED,
          ),
        /** Open cases per project, and how many are on a device: to reassign before leaving. */
        workload: workload
          .filter((w) => w.userId === u.id)
          .map(({ projectId, projectName, open, onDevice, deviceSince }) => ({
            projectId,
            projectName,
            open,
            onDevice,
            deviceSince,
          })),
      }));
    });
  }

  /**
   * Role changes may not grant above the actor's own rank; only owners manage owners; and a role
   * the organisation customised may not carry, where it is granted, a permission the actor does
   * not hold there (an administrator could otherwise widen a lower role and hand it out).
   */
  private assertCanGrant(ctx: AuthContext, grants: MembershipGrant[], matrix: RoleMatrix) {
    const rank = tenantRank(ctx.memberships);
    for (const g of grants) {
      const beyond = permissionsBeyondActor(ctx, matrix, g.role, g.projectId);
      if (beyond.length)
        throw new ForbiddenException({
          code: 'CANNOT_GRANT_ROLE',
          message: `You cannot grant the ${g.role} role: it was given permissions you do not have (${beyond.join(', ')})`,
        });
      if (g.role === 'owner' && rank < ROLE_RANK.owner)
        throw new ForbiddenException({
          code: 'OWNER_ONLY',
          message: 'Only owners can grant the owner role',
        });
      if (ROLE_RANK[g.role] > rank)
        throw new ForbiddenException({
          code: 'CANNOT_GRANT_ROLE',
          message: `You cannot grant the ${g.role} role`,
        });
    }
  }

  private async assertProjectsExist(t: UsersTx, grants: MembershipGrant[]) {
    const ids = [...new Set(grants.map((g) => g.projectId).filter((p): p is string => p !== null))];
    if (!ids.length) return;
    if ((await t.existingProjects(ids)).length !== ids.length)
      throw new BadRequestException({ code: 'NOT_FOUND', message: 'Unknown project' });
  }

  async invite(
    ctx: AuthContext,
    input: {
      email: string;
      name?: string;
      firstName?: string;
      idCode?: string;
      languages?: string[];
      memberships: MembershipGrant[];
      reason?: string;
    },
  ) {
    const roles = await this.matrix(ctx);
    this.assertCanGrant(ctx, input.memberships, roles);
    await this.assertOrganisationDomain(ctx.tenantId, input.email);
    const external = this.externalAccess(roles, [], input.memberships, input.reason);
    // Accounts are global: an e-mail that already has one is linked, not duplicated.
    const existing = await this.authRepo.userByEmail(input.email);
    const existingId = existing?.id ?? null;
    const userId = existingId ?? uuidv7();
    const result = await this.repo.inTenant(ctx.tenantId, async (t) => {
      await this.assertProjectsExist(t, input.memberships);
      if (existingId && (await t.isMember(existingId)))
        throw new ConflictException({
          code: 'ALREADY_MEMBER',
          message: 'This person is already a member',
        });
      await t.invite({
        userId,
        email: input.email,
        // Named by the address until the first Microsoft sign-in brings the directory's name.
        name: input.name ?? input.email.trim().toLowerCase(),
        firstName: input.firstName,
        idCode: input.idCode,
        languages: input.languages,
        grants: input.memberships,
        existing: !!existingId,
      });
      const token = await t.issueInvitation(userId, INVITATION_TTL_HOURS);
      await this.audit.audited(t, ctx, {
        action: 'user.invited',
        targetType: 'user',
        targetId: userId,
        details: {
          email: input.email,
          existingAccount: !!existingId,
          memberships: input.memberships,
          ...external,
        },
      });
      const member = must(await t.member(userId), 'the member just invited');
      return { member, token, org: await t.slug(), inviter: await this.inviter(t, ctx) };
    });
    const invitationLink = await this.sendInvitation(
      ctx,
      result.member,
      result.token,
      // An account still pending (invited elsewhere, never signed in) has no password to confirm.
      !!existing && existing.status !== 'pending',
      result.org,
      result.inviter,
      input.memberships,
    );
    // The link is also given to whoever invited, to pass on by other means (no e-mail yet), but
    // only when it carries no secret (Microsoft sign-in) or the account is new, made by this very
    // invitation. An account that already exists (pending or active, maybe of other
    // organisations) is reached only through its own mailbox: its link would let whoever invited
    // choose its password or try passwords on it.
    return {
      ...result.member,
      existingAccount: !!existingId,
      memberships: input.memberships,
      ...(this.linkShown(invitationLink, !existingId) ? { invitationLink } : {}),
    };
  }

  /**
   * Without passwords only Microsoft sign-in lets anyone in, and only with an address of the
   * organisation's domains (within the deployment's): an invitation to another address could
   * never be accepted, so it is refused, naming the domains.
   */
  private async assertOrganisationDomain(tenantId: string, email: string) {
    if (this.config.LOCAL_LOGIN_ENABLED) return;
    const sso = await this.authRepo.inTenant(tenantId, (t) => t.ssoSettings());
    const deployment = this.config.ENTRA_ALLOWED_DOMAINS;
    const domains = (sso?.enabled ? sso.allowedDomains : []).filter(
      (d) => !deployment.length || deployment.includes(d),
    );
    const domain = email
      .slice(email.lastIndexOf('@') + 1)
      .trim()
      .toLowerCase();
    if (!domains.includes(domain))
      throw new BadRequestException({
        code: 'DOMAIN_NOT_ALLOWED',
        message: domains.length
          ? `Only addresses of the organisation's domains can be invited: ${domains.join(', ')}`
          : 'The organisation has no domain for Microsoft sign-in yet (Organisation page)',
        domains,
      });
  }

  /**
   * Whether whoever invited may see the link: always without passwords (it names only the
   * organisation); with passwords (it carries the token) only for an account nobody else can have
   * a say in: pending and of this organisation alone.
   */
  private linkShown(link: string, accountOnlyHere: boolean): boolean {
    return !link.includes('token=') || accountOnlyHere;
  }

  /** Who invites: their name as the organisation knows it; none for an integration key. */
  private async inviter(t: UsersTx, ctx: AuthContext): Promise<Inviter> {
    if (ctx.apiKey) return { name: null };
    return { name: (await t.member(ctx.userId))?.name ?? null };
  }

  /**
   * Sends the invitation in the organisation's language, naming the organisation, who invites,
   * and each role with its project. Read after the change's transaction, which must not wait for
   * a second connection while it holds one.
   */
  private async sendInvitation(
    ctx: AuthContext,
    member: { email: string; name: string },
    token: string,
    existingAccount: boolean,
    org: string,
    inviter: Inviter,
    grants: MembershipGrant[],
  ): Promise<string> {
    const projectIds = [...new Set(grants.flatMap((g) => (g.projectId ? [g.projectId] : [])))];
    const { tenant, projects } = await this.org.inTenant(ctx.tenantId, async (o) => ({
      tenant: await o.tenant(),
      projects: await o.projects(projectIds),
    }));
    const projectName = (id: string) =>
      projects.find((p) => p.id.toLowerCase() === id.toLowerCase())?.name ?? null;
    const microsoft = !this.config.LOCAL_LOGIN_ENABLED;
    // Without passwords the invitation is accepted by signing in with Microsoft to the
    // organisation that sent it; the link carries the organisation, not the token.
    // With passwords, `existing=1`: the page asks for the account's password from the start (a
    // wrong one uses the link up, so the person should not first type a new password there by
    // mistake).
    const link = microsoft
      ? `${this.config.PUBLIC_URL}/accept-invitation?org=${encodeURIComponent(org)}`
      : `${this.config.PUBLIC_URL}/accept-invitation?token=${encodeURIComponent(token)}${existingAccount ? '&existing=1' : ''}`;
    const mail = invitationMail({
      language: mailLanguage(
        (tenant?.settings as { defaultLanguage?: string } | null | undefined)?.defaultLanguage,
      ),
      organisation: tenant?.name ?? org,
      inviter: inviter.name,
      invitee: member.name,
      inviteeEmail: member.email,
      roles: grants.map((g) => ({
        role: g.role,
        project: g.projectId ? projectName(g.projectId) : null,
      })),
      link,
      existingAccount,
      microsoft,
      days: INVITATION_TTL_HOURS / 24,
    });
    await this.mailer.send({
      to: member.email,
      subject: mail.subject,
      text: mail.text,
      idempotencyKey: `invite:${sha256Hex(token)}`,
    });
    return link;
  }

  /**
   * A new invitation link for someone who has not accepted yet (the old link may have
   * expired or been lost); earlier links stop working.
   */
  async resendInvitation(ctx: AuthContext, userId: string) {
    const result = await this.repo.inTenant(ctx.tenantId, async (t) => {
      await this.loadTarget(t, ctx, userId);
      // loadTarget found the member.
      const member = must(await t.member(userId), 'the member');
      if (member.status !== 'invited')
        throw new ConflictException({
          code: 'NOT_INVITED',
          message: 'This person has already accepted their invitation',
        });
      await t.voidInvitations(userId);
      const token = await t.issueInvitation(userId, INVITATION_TTL_HOURS);
      await this.audit.audited(t, ctx, {
        action: 'user.invitation_resent',
        targetType: 'user',
        targetId: userId,
      });
      // The roles the invitation gives, named again in the new e-mail.
      const grants = (await t.grants(userId)).flatMap((g) =>
        isRole(g.role) ? [{ role: g.role, projectId: g.projectId }] : [],
      );
      return { member, token, org: await t.slug(), inviter: await this.inviter(t, ctx), grants };
    });
    // Whether the account is still only this organisation's invitee (see `linkShown`); read after
    // the transaction, which must not wait for a second connection while it holds one.
    const onlyHere =
      result.member.userStatus === 'pending' &&
      (await this.authRepo.userTenants(userId, true, true)).every((x) => x.id === ctx.tenantId);
    const invitationLink = await this.sendInvitation(
      ctx,
      result.member,
      result.token,
      result.member.userStatus !== 'pending',
      result.org,
      result.inviter,
      result.grants,
    );
    return this.linkShown(invitationLink, onlyHere) ? { invitationLink } : {};
  }

  /** Gives a deactivated member their access back (still invited if they never accepted). */
  async reactivate(ctx: AuthContext, userId: string) {
    await this.repo.inTenant(ctx.tenantId, async (t) => {
      await this.loadTarget(t, ctx, userId);
      // loadTarget found the member.
      const row = must(await t.member(userId), 'the member');
      if (row.status !== 'deactivated')
        throw new ConflictException({ code: 'NOT_DEACTIVATED', message: 'This person is active' });
      await t.setMemberStatus(userId, row.userStatus === 'pending' ? 'invited' : 'active');
      await this.audit.audited(t, ctx, {
        action: 'user.reactivated',
        targetType: 'user',
        targetId: userId,
      });
    });
  }

  async setMemberships(
    ctx: AuthContext,
    userId: string,
    grants: MembershipGrant[],
    reason?: string,
  ) {
    if (userId === ctx.userId)
      throw new ForbiddenException({
        code: 'OWN_ROLES',
        message: 'You cannot change your own roles',
      });
    const matrix = await this.matrix(ctx);
    this.assertCanGrant(ctx, grants, matrix);
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const before = await this.loadTarget(t, ctx, userId);
      await this.assertProjectsExist(t, grants);
      const external = this.externalAccess(matrix, before, grants, reason);
      await t.setGrants(userId, grants);
      await this.audit.audited(t, ctx, {
        action: 'user.role_changed',
        targetType: 'user',
        targetId: userId,
        details: { before, after: grants, ...external },
      });
      return { userId, memberships: grants };
    });
  }

  async deactivate(ctx: AuthContext, userId: string) {
    if (userId === ctx.userId)
      throw new ForbiddenException({
        code: 'DEACTIVATE_SELF',
        message: 'You cannot deactivate yourself',
      });
    await this.repo.inTenant(ctx.tenantId, async (t) => {
      await this.loadTarget(t, ctx, userId);
      // Only this organisation's membership ends; the account and its history are kept, so
      // historic interviews stay attributable and other organisations are unaffected.
      await t.setMemberStatus(userId, 'deactivated');
      await t.revokeSessions(userId);
      await this.audit.audited(t, ctx, {
        action: 'user.deactivated',
        targetType: 'user',
        targetId: userId,
      });
    });
  }

  async forceLogout(ctx: AuthContext, userId: string) {
    await this.repo.inTenant(ctx.tenantId, async (t) => {
      await this.loadTarget(t, ctx, userId);
      const n = await t.revokeSessions(userId);
      await this.audit.audited(t, ctx, {
        action: 'user.forced_logout',
        targetType: 'user',
        targetId: userId,
        details: { sessions: n },
      });
    });
  }

  /** Loads the target's grants and refuses to act on someone who outranks the actor. */
  private async loadTarget(
    t: UsersTx,
    ctx: AuthContext,
    userId: string,
  ): Promise<MembershipGrant[]> {
    if (!(await t.isMember(userId))) throw notFound('User not found');
    const grants = (await t.grants(userId)).map((g) => ({
      role: g.role as Role,
      projectId: g.projectId,
    }));
    if (
      tenantRank(grants) > tenantRank(ctx.memberships) ||
      (grants.some((g) => g.role === 'owner') && tenantRank(ctx.memberships) < ROLE_RANK.owner)
    ) {
      throw new ForbiddenException({
        code: 'CANNOT_MANAGE_USER',
        message: 'You cannot manage this user',
      });
    }
    return grants;
  }
}
