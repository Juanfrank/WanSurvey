import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Inject,
  Post,
} from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import {
  INSTALLATION_KEYS,
  INSTALLATION_SETTINGS,
  InstallationSettingsPatch,
  type InstallationKey,
} from '@wansurvey/schema';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import {
  Auth,
  can,
  RequirePermission,
  RequireRecentAuth,
  type AuthContext,
} from '../common/auth-context.js';
import { ZodPipe } from '../common/zod.js';
import { ORG_REPO, type OrgRepo } from '../projects/org-repo.js';
import { CONFIG, type AppConfig } from '../config.js';
import { BI_MAX_MINUTES, BI_MINUTES_KEY, BI_MIN_MINUTES, BiService } from '../stats/bi.service.js';
import { AppSettingsService } from './app-settings.service.js';
import { InstallationSettings } from './installation-settings.service.js';

/** `null`: the deployment's schedule applies again; `0`: never; otherwise minutes between refreshes. */
const BiBody = z
  .object({
    refreshMinutes: z.union([
      z.null(),
      z.literal(0),
      z.number().int().min(BI_MIN_MINUTES).max(BI_MAX_MINUTES),
    ]),
  })
  .strict();

/**
 * Settings of the installation as a whole. The analysis model (schema `bi`) spans every
 * organisation, so how often it is refreshed is not an organisation's own. With one organisation
 * (SINGLE_TENANT) whoever manages it sets it; with several, only the people who run the
 * installation (INSTALLATION_OPERATORS), so the administrator of one organisation cannot change
 * it, or load the database with refreshes, for all of them. The audit log of the organisation of
 * whoever changed it records it.
 */
@ApiTags('app-settings')
@Controller('app-settings')
export class AppSettingsController {
  constructor(
    @Inject(ORG_REPO) private readonly repo: OrgRepo,
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly settings: AppSettingsService,
    private readonly bi: BiService,
    private readonly audit: AuditService,
    private readonly installation: InstallationSettings,
  ) {}

  /** Whether this person may change the installation's settings (see the class). */
  private mayChange(ctx: AuthContext) {
    if (!can(ctx.memberships, 'tenant.manage')) return false;
    return (
      this.config.SINGLE_TENANT ||
      this.config.INSTALLATION_OPERATORS.includes(ctx.email.trim().toLowerCase())
    );
  }

  private ensureMayChange(ctx: AuthContext) {
    if (!this.mayChange(ctx))
      throw new ForbiddenException({
        code: 'INSTALLATION_OPERATOR',
        message: 'Only the people who run the installation change this setting',
      });
  }

  @Get('bi')
  @RequirePermission('tenant.read')
  async get(@Auth() ctx: AuthContext) {
    const minutes = await this.bi.minutes();
    return {
      /** Whether the caller may change it, or refresh now. */
      canChange: this.mayChange(ctx),
      /** `null`: not set, the deployment's cron applies; `0`: never. */
      refreshMinutes: minutes === undefined ? null : (minutes ?? 0),
      source: minutes === undefined ? 'deployment' : 'setting',
      deploymentCron: this.config.BI_REFRESH_CRON,
      lastRunAt: (await this.bi.lastRun())?.toISOString() ?? null,
      min: BI_MIN_MINUTES,
      max: BI_MAX_MINUTES,
    };
  }

  @Post('bi')
  @HttpCode(200)
  @RequirePermission('tenant.manage')
  @ApiBody({ schema: z.toJSONSchema(BiBody) as object })
  async set(@Auth() ctx: AuthContext, @Body(new ZodPipe(BiBody)) body: z.infer<typeof BiBody>) {
    this.ensureMayChange(ctx);
    await this.settings.set(
      BI_MINUTES_KEY,
      body.refreshMinutes === null ? null : String(body.refreshMinutes),
      ctx.userId,
    );
    await this.repo.inTenant(ctx.tenantId, (t) =>
      this.audit.audited(t, ctx, {
        action: 'app.bi_frequency_changed',
        targetType: 'app_setting',
        targetId: BI_MINUTES_KEY,
        details: body,
      }),
    );
    return this.get(ctx);
  }

  /** Refreshes the model now, whatever the frequency; returns whether anything had changed. */
  @Post('bi/refresh')
  @HttpCode(200)
  @RequirePermission('tenant.manage')
  async refresh(@Auth() ctx: AuthContext) {
    this.ensureMayChange(ctx);
    return { ran: await this.bi.refresh(false) };
  }

  /**
   * The settings of the installation edited in the app over the environment's values
   * (`InstallationSettings`): for each, the value saved (`null`: none), the environment's
   * (`default`, and its variable), the one in force, and its bounds (`max` of a limit is the
   * environment's value).
   */
  @Get('installation')
  @RequirePermission('tenant.read')
  installationSettings(@Auth() ctx: AuthContext) {
    const stored = this.installation.stored();
    const defaults = this.installation.defaults();
    const effective = this.installation.get();
    return {
      canChange: this.mayChange(ctx),
      settings: Object.fromEntries(
        INSTALLATION_KEYS.map((k) => [
          k,
          {
            value: stored[k] ?? null,
            default: defaults[k],
            effective: effective[k],
            env: INSTALLATION_SETTINGS[k].env,
            ...this.installation.bounds(k),
          },
        ]),
      ) as Record<
        InstallationKey,
        {
          value: unknown;
          default: unknown;
          effective: unknown;
          env: string;
          min: number | null;
          max: number | null;
        }
      >,
    };
  }

  /** Changes the keys given; `null` (or empty text) clears one, so the environment's applies. */
  @Post('installation')
  @HttpCode(200)
  @RequirePermission('tenant.manage')
  @RequireRecentAuth()
  @ApiBody({
    schema: z.toJSONSchema(InstallationSettingsPatch, {
      io: 'input',
      unrepresentable: 'any',
    }) as object,
  })
  async setInstallation(
    @Auth() ctx: AuthContext,
    @Body(new ZodPipe(InstallationSettingsPatch)) body: InstallationSettingsPatch,
  ) {
    this.ensureMayChange(ctx);
    const above = this.installation.aboveCeiling(body);
    if (above.length)
      throw new BadRequestException({
        code: 'VALIDATION_FAILED',
        message: 'Validation failed',
        issues: above.map((a) => ({
          path: a.key,
          message: `At most ${a.max} (${INSTALLATION_SETTINGS[a.key].env} of the deployment)`,
        })),
      });
    const changes = await this.installation.save(body, ctx.userId);
    const keys = Object.keys(changes);
    if (keys.length)
      await this.repo.inTenant(ctx.tenantId, (t) =>
        this.audit.audited(t, ctx, {
          action: 'app.installation_settings_changed',
          targetType: 'app_setting',
          targetId: 'installation',
          details: {
            before: Object.fromEntries(Object.entries(changes).map(([k, c]) => [k, c.from])),
            after: Object.fromEntries(Object.entries(changes).map(([k, c]) => [k, c.to])),
          },
        }),
      );
    return this.installationSettings(ctx);
  }
}
