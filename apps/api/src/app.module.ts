import { SamplingController } from './sampling/sampling.controller.js';
import { SamplingService } from './sampling/sampling.service.js';
import { FeedbackController, PublicFeedbackController } from './feedback/feedback.controller.js';
import { FeedbackService } from './feedback/feedback.service.js';
import {
  Inject,
  Injectable,
  Logger,
  Module,
  type DynamicModule,
  type OnApplicationShutdown,
} from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { must } from '@wansurvey/schema';
import { LoggerModule } from 'nestjs-pino';
import { ApiKeysController } from './apikeys/api-keys.controller.js';
import { ApiKeysService } from './apikeys/api-keys.service.js';
import { ExtController } from './apikeys/ext.controller.js';
import {
  AcsSms,
  ConsoleSms,
  FileSms,
  MemorySms,
  SMS_PROVIDER,
  type SmsProvider,
} from './sms/sms.js';
import { AudioController } from './audio/audio.controller.js';
import { AUDIO_STORAGE, AudioService, audioStorage } from './audio/audio.service.js';
import { PushController } from './push/push.controller.js';
import { PushService } from './push/push.service.js';
import { WebhooksController } from './webhooks/webhooks.controller.js';
import { WebhooksService } from './webhooks/webhooks.service.js';
import { AuditController } from './audit/audit.controller.js';
import { AuditService } from './audit/audit.service.js';
import { AuthController } from './auth/auth.controller.js';
import { AuthGuard } from './auth/auth.guard.js';
import { AuthAccounts } from './auth/auth-accounts.service.js';
import { AuthLockout } from './auth/auth-lockout.service.js';
import { AuthPasswordReset } from './auth/auth-password-reset.service.js';
import { AuthTotp } from './auth/auth-totp.service.js';
import { AuthSessions } from './auth/auth-sessions.service.js';
import { AuthService } from './auth/auth.service.js';
import { CapiController } from './capi/capi.controller.js';
import { CapiService } from './capi/capi.service.js';
import { CawiController } from './cawi/cawi.controller.js';
import { CawiAccess } from './cawi/cawi-access.js';
import { CawiDispatch } from './cawi/cawi-dispatch.service.js';
import { CawiLinks } from './cawi/cawi-links.js';
import { CawiOpenLinks } from './cawi/cawi-open-links.service.js';
import { CawiRespondents } from './cawi/cawi-respondents.service.js';
import { CawiTargets } from './cawi/cawi-targets.service.js';
import { CawiTemplates } from './cawi/cawi-templates.service.js';
import { CawiTracking } from './cawi/cawi-tracking.service.js';
import { CawiWaves } from './cawi/cawi-waves.service.js';
import { WaveDispatcher } from './cawi/dispatcher.js';
import { PublicSurveyController } from './cawi/public.controller.js';
import { PapiController } from './papi/papi.controller.js';
import { PapiService } from './papi/papi.service.js';
import { ScansController } from './papi/scans.controller.js';
import { ScansService } from './papi/scans.service.js';
import { AnalysisController, PublicShareController } from './analysis/analysis.controller.js';
import { GoalsController } from './metrics/goals.controller.js';
import { OutcomesController } from './metrics/outcomes.controller.js';
import { OutcomesService } from './metrics/outcomes.service.js';
import { MssqlUsersRepo, USERS_REPO } from './users/users-repo.js';
import {
  MssqlQuestionnairesRepo,
  QUESTIONNAIRES_REPO,
} from './questionnaires/questionnaires-repo.js';
import { MssqlSampleRepo, SAMPLE_REPO } from './sampling/sampling-repo.js';
import { INTERVIEWS_REPO, MssqlInterviewsRepo } from './interviews/interviews-repo.js';
import { CATI_REPO, MssqlCatiRepo } from './cati/cati-repo.js';
import { MssqlReviewRepo, REVIEW_REPO } from './review/review-repo.js';
import { METRICS_REPO, MssqlMetricsRepo } from './metrics/metrics-repo.js';
import { LIVE_REPO, MssqlLiveRepo } from './dashboard/live-repo.js';
import { HomeController } from './home/home.controller.js';
import { HOME_REPO, MssqlHomeRepo } from './home/home-repo.js';
import { MssqlPrivacyRepo, PRIVACY_REPO } from './privacy/privacy-repo.js';
import { ANALYSIS_REPO, MssqlAnalysisRepo } from './analysis/analysis-repo.js';
import { TeamsController } from './teams/teams.controller.js';
import { MssqlTeamsRepo, TEAMS_REPO } from './teams/teams-repo.js';
import { ProjectPeopleController } from './projects/project-people.controller.js';
import { EXPORTS_REPO, MssqlExportsRepo } from './exports/exports-repo.js';
import { MssqlSweepRepo, SWEEP_REPO } from './jobs/sweep-repo.js';
import { CAWI_REPO, MssqlCawiRepo } from './cawi/cawi-repo.js';
import { FEEDBACK_REPO, MssqlFeedbackRepo } from './feedback/feedback-repo.js';
import { MssqlPapiRepo, PAPI_REPO } from './papi/papi-repo.js';
import { AnalysisService } from './analysis/analysis.service.js';
import { DatasetService } from './analysis/dataset.service.js';
import { ShareService } from './analysis/share.service.js';
import { LiveService } from './dashboard/live.service.js';
import { ExportsService } from './exports/exports.service.js';
import { EXPORT_STORAGE, exportStorage, type ExportStorage } from './exports/storage.js';
import { BUS, ClusterBus, LocalBus, RedisBus, type Bus } from './jobs/bus.js';
import { webWorkerIndex } from './cluster/worker.js';
import { JobsService, PROCESS_ROLE, type ProcessRole } from './jobs/jobs.service.js';
import { MetricsService } from './metrics/metrics.service.js';
import { BiService } from './stats/bi.service.js';
import { RegistryController } from './registry/registry.controller.js';
import { RegistryService } from './registry/registry.service.js';
import { AppSettingsController } from './settings/app-settings.controller.js';
import { AppSettingsService } from './settings/app-settings.service.js';
import { InstallationSettings } from './settings/installation-settings.service.js';
import { SweeperService } from './jobs/sweeper.service.js';
import { IdempotencyInterceptor, IdempotencyStore } from './common/idempotency.js';
import { StatsService } from './stats/stats.service.js';
import {
  PrivacyController,
  RetentionController,
  SubjectRequestController,
} from './privacy/privacy.controller.js';
import { ExpiryService } from './cases/expiry.service.js';
import { PrivacyService } from './privacy/privacy.service.js';
import { ReviewController } from './review/review.controller.js';
import { ReviewCoding } from './review/review-coding.service.js';
import { ReviewRisk } from './review/review-risk.service.js';
import { ReviewService } from './review/review.service.js';
import { CatiController } from './cati/cati.controller.js';
import { CatiService } from './cati/cati.service.js';
import { AssignmentRulesController } from './cases/assignment-rules.controller.js';
import { CasesController } from './cases/cases.controller.js';
import { CasesService } from './cases/cases.service.js';
import { CaseDistributionService } from './cases/case-distribution.service.js';
import { SampleImportService } from './cases/sample-import.service.js';
import { CASES_REPO, MssqlCasesRepo } from './cases/cases-repo.js';
import { ImportsController } from './cases/imports.controller.js';
import {
  EntraCallbackController,
  SsoController,
  SsoSettingsController,
} from './auth/sso.controller.js';
import { SsoConfigs } from './auth/sso-config.js';
import { SsoService } from './auth/sso.service.js';
import { CONFIG, loadConfig, type AppConfig } from './config.js';
import { Engine } from './db/engine.js';
import { MssqlOrgRepo, ORG_REPO } from './projects/org-repo.js';
import { AUTH_REPO, MssqlAuthRepo } from './auth/auth-repo.js';
import { AboutController, SystemController } from './health/about.controller.js';
import { HealthController } from './health/health.controller.js';
import {
  ConsoleMailer,
  FileMailer,
  MAILER,
  MemoryMailer,
  SmtpMailer,
  type Mailer,
} from './mail/mailer.js';
import { ProjectsController } from './projects/projects.controller.js';
import { ProjectsService } from './projects/projects.service.js';
import { ProjectSetupService } from './projects/setup.service.js';
import { GeoController } from './geo/geo.controller.js';
import { InterviewsController } from './interviews/interviews.controller.js';
import { InterviewsService } from './interviews/interviews.service.js';
import { GEOCODER, NominatimGeocoder, type Geocoder } from './geo/geocoder.js';
import { GeoService } from './geo/geo.service.js';
import { LibraryController } from './library/library.controller.js';
import { CollabController } from './questionnaires/collab.controller.js';
import { QuestionnairesController } from './questionnaires/questionnaires.controller.js';
import { QuestionnairesService } from './questionnaires/questionnaires.service.js';
import { Tenancy } from './tenants/tenancy.js';
import { TenantsController } from './tenants/tenants.controller.js';
import { OrgLookController } from './tenants/org-look.controller.js';
import { UsersController } from './users/users.controller.js';
import { UsersService } from './users/users.service.js';
import { requestLogOptions } from './common/logging.js';
import { closeThrottleStorage, ipOf, sessionOrIp, throttleStorage } from './common/throttle.js';
import { jobsDrainMs } from './common/shutdown.js';

export interface AppModuleOptions {
  mailer?: Mailer;
  /** Replaces the configured SMS provider (tests keep the messages in memory). */
  sms?: SmsProvider;
  /** Replaces the storage of interview recordings (tests). */
  audioStorage?: ExportStorage;
  /** Replaces the configured geocoder (tests use a mock Nominatim). */
  geocoder?: Geocoder | null;
  /** The background worker runs the same services without HTTP (M1). */
  role?: ProcessRole;
  /** Replaces the configured bus (tests). */
  bus?: Bus;
  /** Replaces the configured export storage (tests: Azurite). */
  exportStorage?: ExportStorage;
}

const BUS_OWNED = Symbol('BUS_OWNED');

/**
 * The end of the graceful shutdown (common/shutdown.ts), in `onApplicationShutdown`, which Nest
 * runs after closing the HTTP server: the jobs stop (within their share of SHUTDOWN_GRACE_MS),
 * then the bus, the rate-limit storage and the database pool close, in this order.
 */
@Injectable()
class ShutdownSequence implements OnApplicationShutdown {
  private readonly logger = new Logger('Shutdown');

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    @Inject(PROCESS_ROLE) private readonly role: ProcessRole,
    private readonly jobs: JobsService,
    private readonly engine: Engine,
    @Inject(BUS) private readonly bus: Bus,
    @Inject(BUS_OWNED) private readonly owned: boolean,
  ) {}

  async onApplicationShutdown() {
    // Each step on its own: one that fails (Redis away) does not leave the others open.
    const steps: [string, () => Promise<unknown>][] = [
      ['jobs', () => this.jobs.close(jobsDrainMs(this.config.SHUTDOWN_GRACE_MS, this.role))],
      ['bus', async () => this.owned && (await this.bus.close())],
      ['rate-limit storage', () => closeThrottleStorage()],
      ['database pool', () => this.engine.close()],
    ];
    for (const [what, step] of steps)
      await step().catch((e: Error) =>
        this.logger.warn(`Closing the ${what} failed: ${e.message}`),
      );
    this.logger.log('Database pool and Redis connections closed');
  }
}

@Module({})
export class AppModule {
  static register(opts: AppModuleOptions = {}): DynamicModule {
    const config = loadConfig();
    return {
      module: AppModule,
      imports: [
        LoggerModule.forRoot({
          pinoHttp: requestLogOptions(),
        }),
        // Per session (or IP on public routes) with the route's own limits, and a ceiling per
        // IP on each route (`RATE_LIMIT_PER_IP`; the one over all routes together is
        // `RATE_LIMIT_PER_IP_TOTAL`, in app.ts); IPv6 by /64 in both; counters shared through
        // Redis when it is configured.
        ThrottlerModule.forRoot({
          throttlers: [
            { name: 'default', ttl: 60_000, limit: 600, getTracker: sessionOrIp },
            { name: 'ip', ttl: 60_000, limit: config.RATE_LIMIT_PER_IP, getTracker: ipOf },
          ],
          storage: throttleStorage(config.REDIS_URL),
        }),
      ],
      controllers: [
        HealthController,
        AboutController,
        SystemController,
        ApiKeysController,
        ExtController,
        WebhooksController,
        AudioController,
        PushController,
        AuthController,
        SsoController,
        EntraCallbackController,
        SsoSettingsController,
        UsersController,
        TenantsController,
        OrgLookController,
        AppSettingsController,
        RegistryController,
        ProjectsController,
        QuestionnairesController,
        CollabController,
        LibraryController,
        GeoController,
        InterviewsController,
        CatiController,
        CapiController,
        CawiController,
        PublicSurveyController,
        PapiController,
        ScansController,
        ReviewController,
        AnalysisController,
        GoalsController,
        OutcomesController,
        HomeController,
        TeamsController,
        ProjectPeopleController,
        PublicShareController,
        PrivacyController,
        RetentionController,
        SubjectRequestController,
        CasesController,
        AssignmentRulesController,
        ImportsController,
        AuditController,
        FeedbackController,
        PublicFeedbackController,
        SamplingController,
      ],
      providers: [
        { provide: CONFIG, useValue: config },
        // The sender (MAIL_FROM, SMS_FROM) and Nominatim's contact (GEOCODER_EMAIL) may be changed in
        // the app: read at each message or request.
        {
          provide: MAILER,
          inject: [InstallationSettings],
          useFactory: (installation: InstallationSettings) =>
            opts.mailer ??
            (config.NODE_ENV === 'test'
              ? new MemoryMailer()
              : config.MAILER === 'file'
                ? new FileMailer(
                    must(config.MAIL_OUTBOX_DIR, 'MAIL_OUTBOX_DIR (checked when MAILER=file)'),
                  )
                : config.MAILER === 'smtp'
                  ? new SmtpMailer(
                      must(config.SMTP_URL, 'SMTP_URL (checked when MAILER=smtp)'),
                      () => installation.get().mailFrom,
                    )
                  : new ConsoleMailer(config.NODE_ENV !== 'production')),
        },
        {
          provide: SMS_PROVIDER,
          inject: [InstallationSettings],
          useFactory: (installation: InstallationSettings) =>
            opts.sms ??
            (config.NODE_ENV === 'test'
              ? new MemorySms()
              : config.SMS_PROVIDER === 'file'
                ? new FileSms(
                    must(config.SMS_OUTBOX_DIR, 'SMS_OUTBOX_DIR (checked when SMS_PROVIDER=file)'),
                  )
                : config.SMS_PROVIDER === 'acs'
                  ? new AcsSms(
                      must(
                        config.SMS_CONNECTION_STRING,
                        'SMS_CONNECTION_STRING (checked when SMS_PROVIDER=acs)',
                      ),
                      () =>
                        must(
                          installation.get().smsFrom,
                          'SMS_FROM (checked when SMS_PROVIDER=acs)',
                        ),
                    )
                  : new ConsoleSms(config.NODE_ENV !== 'production')),
        },
        Engine,
        Tenancy,
        { provide: AUTH_REPO, useClass: MssqlAuthRepo },
        { provide: ORG_REPO, useClass: MssqlOrgRepo },
        { provide: TEAMS_REPO, useClass: MssqlTeamsRepo },
        { provide: USERS_REPO, useClass: MssqlUsersRepo },
        { provide: QUESTIONNAIRES_REPO, useClass: MssqlQuestionnairesRepo },
        { provide: CASES_REPO, useClass: MssqlCasesRepo },
        { provide: SAMPLE_REPO, useClass: MssqlSampleRepo },
        { provide: INTERVIEWS_REPO, useClass: MssqlInterviewsRepo },
        { provide: CATI_REPO, useClass: MssqlCatiRepo },
        { provide: REVIEW_REPO, useClass: MssqlReviewRepo },
        { provide: METRICS_REPO, useClass: MssqlMetricsRepo },
        { provide: LIVE_REPO, useClass: MssqlLiveRepo },
        { provide: HOME_REPO, useClass: MssqlHomeRepo },
        { provide: PRIVACY_REPO, useClass: MssqlPrivacyRepo },
        { provide: ANALYSIS_REPO, useClass: MssqlAnalysisRepo },
        { provide: SWEEP_REPO, useClass: MssqlSweepRepo },
        { provide: CAWI_REPO, useClass: MssqlCawiRepo },
        { provide: FEEDBACK_REPO, useClass: MssqlFeedbackRepo },
        { provide: PAPI_REPO, useClass: MssqlPapiRepo },
        { provide: EXPORTS_REPO, useClass: MssqlExportsRepo },
        AuditService,
        ProjectSetupService,
        ApiKeysService,
        WebhooksService,
        AudioService,
        PushService,
        { provide: AUDIO_STORAGE, useValue: opts.audioStorage ?? audioStorage(config) },
        AuthAccounts,
        AuthLockout,
        AuthTotp,
        AuthSessions,
        AuthPasswordReset,
        AuthService,
        SsoService,
        SsoConfigs,
        UsersService,
        CasesService,
        CaseDistributionService,
        ProjectsService,
        QuestionnairesService,
        SampleImportService,
        GeoService,
        InterviewsService,
        CatiService,
        CapiService,
        CawiLinks,
        CawiAccess,
        CawiTemplates,
        CawiTargets,
        CawiRespondents,
        CawiWaves,
        CawiOpenLinks,
        CawiTracking,
        CawiDispatch,
        WaveDispatcher,
        PapiService,
        ScansService,
        ReviewRisk,
        ReviewCoding,
        ReviewService,
        { provide: PROCESS_ROLE, useValue: opts.role ?? 'api' },
        {
          provide: BUS,
          useFactory: () =>
            opts.bus ??
            (config.REDIS_URL
              ? new RedisBus(config.REDIS_URL)
              : // The HTTP workers of one instance (WEB_CONCURRENCY) hear each other's notices.
                webWorkerIndex() !== null
                ? new ClusterBus()
                : new LocalBus()),
        },
        // The bus this module made is closed with it (its Redis connections), a given one is not.
        { provide: BUS_OWNED, useValue: !opts.bus },
        ShutdownSequence,
        JobsService,
        StatsService,
        BiService,
        AppSettingsService,
        InstallationSettings,
        RegistryService,
        SweeperService,
        IdempotencyStore,
        IdempotencyInterceptor,
        MetricsService,
        OutcomesService,
        LiveService,
        DatasetService,
        AnalysisService,
        ExportsService,
        { provide: EXPORT_STORAGE, useValue: opts.exportStorage ?? exportStorage(config) },
        ShareService,
        PrivacyService,
        ExpiryService,
        FeedbackService,
        SamplingService,
        {
          provide: GEOCODER,
          inject: [InstallationSettings],
          useFactory: (installation: InstallationSettings) =>
            opts.geocoder !== undefined
              ? opts.geocoder
              : config.GEOCODER === 'nominatim'
                ? new NominatimGeocoder(
                    config.GEOCODER_URL,
                    () =>
                      must(
                        installation.get().geocoderEmail,
                        'GEOCODER_EMAIL (checked when GEOCODER=nominatim)',
                      ),
                    // One request a second from the instance: each of its HTTP workers
                    // (WEB_CONCURRENCY) takes its share.
                    1000 * (webWorkerIndex() === null ? 1 : config.WEB_CONCURRENCY),
                  )
                : null,
        },
        // Order matters: rate limiting first, then authentication/authorisation.
        { provide: APP_GUARD, useClass: ThrottlerGuard },
        { provide: APP_GUARD, useClass: AuthGuard },
      ],
    };
  }
}
