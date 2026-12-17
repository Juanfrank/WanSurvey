import { Controller, Get, Inject } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AboutFacts, TechnicalFacts } from '@wansurvey/schema';
import { Public } from '../common/auth-context.js';
import { CONFIG, type AppConfig } from '../config.js';
import { InstallationSettings } from '../settings/installation-settings.service.js';
import { AUTHOR, VERSION } from '../version.js';

/**
 * What the public About, Privacy and Terms pages need to say about this installation: the version,
 * who runs it and who answers for the personal data, the author and holder of the application,
 * and which optional services are switched on (a policy must not claim what is off, nor hide
 * what is on). Nothing operational: no build, no environment, no paths (see `SystemController`).
 */
@ApiTags('about')
@Controller('public/about')
export class AboutController {
  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly installation: InstallationSettings,
  ) {}

  @Public()
  @Get()
  about(): AboutFacts {
    const c = this.config;
    // Set in the app (Ajustes de la instalación) over ORG_NAME, PRIVACY_CONTACT and APP_HOLDER.
    const i = this.installation.get();
    return {
      version: VERSION,
      organisation: i.orgName,
      privacyContact: i.privacyContact,
      author: AUTHOR,
      holder: i.appHolder,
      services: {
        geocoder: c.GEOCODER !== 'none',
        sms: c.SMS_PROVIDER === 'acs',
        email: c.MAILER === 'smtp',
        microsoftSignIn: !!c.ENTRA_CLIENT_ID,
        passwordLogin: c.LOCAL_LOGIN_ENABLED,
        errorReporting: !!c.APPLICATIONINSIGHTS_CONNECTION_STRING,
      },
    };
  }
}

/** For people with a session only: the build and mode, shown at the end of the About page. */
@ApiTags('about')
@Controller('system')
export class SystemController {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  @Get('technical')
  technical(): TechnicalFacts {
    return {
      build: this.config.BUILD_ID || VERSION,
      environment: this.config.NODE_ENV === 'production' ? 'production' : 'development',
      node: process.versions.node,
    };
  }
}
