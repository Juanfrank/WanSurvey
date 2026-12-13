import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Param,
  ParseUUIDPipe,
  Put,
} from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import {
  EXTERNAL_SENSITIVE_PERMISSIONS,
  isExternalClient,
  ROLE_RANK,
  ROLES,
  Role,
  roleMatrix,
  type Permission,
} from '@wansurvey/schema';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import {
  Auth,
  can,
  RequirePermission,
  tenantRank,
  type AuthContext,
} from '../common/auth-context.js';
import { ZodPipe } from '../common/zod.js';
import { USERS_REPO, type UsersRepo } from '../users/users-repo.js';
import { ORG_REPO, type OrgRepo } from './org-repo.js';
import { permissionsBeyondActor } from '../users/users.service.js';
import { notFound } from '../common/errors.js';

/**
 * A person has at most one role per project; null takes them out of it. `reason` is asked when
 * an external client is given a role that opens interviews, recordings or personal data.
 */
const PeopleBody = z.object({
  role: Role.nullable(),
  reason: z.string().trim().min(3).max(500).optional(),
});

/** How many administrators are named to who cannot invite. */
const MAX_INVITERS = 5;

/** The sensitive permissions a role holds in this organisation's matrix. */
export function sensitiveOf(role: Role, overrides?: unknown): Permission[] {
  const held = roleMatrix(overrides)[role];
  return EXTERNAL_SENSITIVE_PERMISSIONS.filter((p) => held.includes(p));
}

/**
 * The people of one project and their roles in it. Administrators (`users.manage`) change any
 * role up to their own rank; the project's manager (`projects.update` on it) gives roles from
 * supervisor down, to people who hold nothing above that in the organisation.
 */
@ApiTags('projects')
@Controller('projects/:projectId/people')
export class ProjectPeopleController {
  constructor(
    @Inject(USERS_REPO) private readonly repo: UsersRepo,
    @Inject(ORG_REPO) private readonly org: OrgRepo,
    private readonly audit: AuditService,
  ) {}

  /** Roles this person may grant in the project (empty: they only look). */
  private grantable(ctx: AuthContext, projectId: string): Role[] {
    if (can(ctx.memberships, 'users.manage')) {
      const rank = tenantRank(ctx.memberships);
      return ROLES.filter((r) => r !== 'owner' && ROLE_RANK[r] <= rank);
    }
    if (can(ctx.memberships, 'projects.update', projectId))
      return ROLES.filter((r) => ROLE_RANK[r] <= ROLE_RANK.supervisor);
    return [];
  }

  @Get()
  @RequirePermission(['users.read', 'projects.update'], { projectParam: 'projectId' })
  async list(@Auth() ctx: AuthContext, @Param('projectId', ParseUUIDPipe) projectId: string) {
    const overrides = await this.rolePermissions(projectId, ctx);
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const people = (await t.members()).filter((m) => m.status !== 'deactivated');
      const grants = await t.grants();
      const members = people
        .map((p) => {
          const mine = grants.filter((g) => g.userId === p.id);
          return {
            userId: p.id,
            name: p.name,
            email: p.email,
            status: p.status,
            role: (mine.find((g) => g.projectId === projectId)?.role ?? null) as Role | null,
            orgRole: (mine.find((g) => g.projectId === null)?.role ?? null) as Role | null,
          };
        })
        .filter((m) => m.role);
      const grantable = this.grantable(ctx, projectId);
      const matrix = roleMatrix(overrides);
      return {
        members,
        candidates: people.map(({ id, name, email }) => ({
          id,
          name,
          email,
          external: isExternalClient(grants.filter((g) => g.userId === id)),
        })),
        grantable,
        // What each role opens: the page warns before giving it to an external client.
        sensitive: Object.fromEntries(grantable.map((r) => [r, sensitiveOf(r, overrides)])),
        canManage: grantable.length > 0,
        // Who cannot invite is told whom to ask: the organisation's active administrators.
        inviters: can(ctx.memberships, 'users.manage')
          ? []
          : people
              .filter(
                (p) =>
                  p.status === 'active' &&
                  grants.some(
                    (g) =>
                      g.userId === p.id &&
                      g.projectId === null &&
                      matrix[g.role as Role].includes('users.manage'),
                  ),
              )
              .slice(0, MAX_INVITERS)
              .map(({ name, email }) => ({ name, email })),
      };
    });
  }

  @Put(':userId')
  @RequirePermission(['users.manage', 'projects.update'], { projectParam: 'projectId' })
  @ApiBody({ schema: z.toJSONSchema(PeopleBody) as object })
  async set(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('userId', ParseUUIDPipe) userId: string,
    @Body(new ZodPipe(PeopleBody)) body: z.infer<typeof PeopleBody>,
  ) {
    if (userId === ctx.userId)
      throw new ForbiddenException({
        code: 'OWN_ROLES',
        message: 'You cannot change your own roles',
      });
    const grantable = this.grantable(ctx, projectId);
    const { role } = body;
    if (role && !grantable.includes(role))
      throw new ForbiddenException({
        code: 'CANNOT_GRANT_ROLE',
        message: `You cannot grant the ${role} role`,
      });
    const admin = can(ctx.memberships, 'users.manage');
    const overrides = await this.rolePermissions(projectId, ctx);
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      if (!(await t.isMember(userId))) throw notFound('User not found');
      const all = await t.grants(userId);
      const held = all.map((g) => ({ role: g.role as Role, projectId: g.projectId }));
      // Nobody acts on someone who outranks them; a project manager only on people at most
      // supervisor in the organisation.
      const ceiling = admin ? tenantRank(ctx.memberships) : ROLE_RANK.supervisor;
      if (
        tenantRank(held) > ceiling ||
        (held.some((g) => g.role === 'owner') && tenantRank(ctx.memberships) < ROLE_RANK.owner)
      )
        throw new ForbiddenException({
          code: 'CANNOT_MANAGE_USER',
          message: 'You cannot manage this user',
        });
      const before = held.find((g) => g.projectId === projectId)?.role ?? null;
      // Nor take away a role in the project they could not have given.
      if (before && !grantable.includes(before))
        throw new ForbiddenException({
          code: 'CANNOT_MANAGE_USER',
          message: 'You cannot manage this user',
        });
      // Someone of the client organisation (nothing above client in the organisation) who is
      // given access to interviews, recordings or personal data: knowingly, and with a reason.
      const external = isExternalClient(held);
      // A customised role may not carry a permission the actor does not hold in the project.
      const beyond = role
        ? permissionsBeyondActor(ctx, roleMatrix(overrides), role, projectId)
        : [];
      if (beyond.length)
        throw new ForbiddenException({
          code: 'CANNOT_GRANT_ROLE',
          message: `You cannot grant the ${role} role: it was given permissions you do not have (${beyond.join(', ')})`,
        });
      const opens = role ? sensitiveOf(role, overrides) : [];
      if (external && opens.length && !body.reason)
        throw new BadRequestException({
          code: 'REASON_REQUIRED',
          message: 'Say why an external client gets access to interviews or personal data',
        });
      await t.setProjectRole(userId, projectId, role);
      await this.audit.audited(t, ctx, {
        action: 'user.role_changed',
        targetType: 'user',
        targetId: userId,
        details: {
          projectId,
          before,
          after: role,
          ...(external && opens.length ? { external: true, opens, reason: body.reason } : {}),
        },
      });
      return { userId, projectId, role };
    });
  }

  /**
   * Checks that the project exists and reads the organisation's customised role matrix, in a
   * transaction of their own before the people's: one connection at a time per request (one held
   * while waiting for another deadlocks the pool when enough such requests arrive together).
   */
  private rolePermissions(projectId: string, ctx: AuthContext) {
    return this.org.inTenant(ctx.tenantId, async (o) => {
      if (!(await o.project(projectId))) throw notFound('Project not found');
      return (await o.tenant())?.rolePermissions;
    });
  }
}
