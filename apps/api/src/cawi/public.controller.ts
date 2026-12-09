import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  Res,
  UnauthorizedException,
  Headers,
} from '@nestjs/common';
import { ApiBody, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { Public } from '../common/auth-context.js';
import { safeEqual } from '../common/crypto.js';
import { ZodPipe } from '../common/zod.js';
import { sendLogo } from '../tenants/org-logo.js';
import { CONFIG, type AppConfig } from '../config.js';
import { Inject } from '@nestjs/common';
import { DeviceId, SubmitBody } from '../interviews/schemas.js';
import { CawiOpenLinks } from './cawi-open-links.service.js';
import { CawiRespondents, RespondentSync } from './cawi-respondents.service.js';
import { CawiTracking, WebhookBody } from './cawi-tracking.service.js';

/** Respondents act through their link; each address gets a fair share of requests. */
const respondentLimit = { default: { limit: 120, ttl: 60_000 } };
/**
 * The open pixel writes to the database on each load. A reader loads it a few times; a mail
 * provider's image proxy loads it for many recipients from one address, hence not lower.
 */
const pixelLimit = { default: { limit: 60, ttl: 60_000 } };

/** 1×1 transparent GIF. */
const PIXEL = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');

/** `params` is the link's own query string (`sede=2&…`), kept with the interview. */
const SmsReply = z.object({ from: z.string().max(40), text: z.string().max(1600) });
const DeviceQuery = z.object({ device: DeviceId, params: z.string().max(2000).optional() });

/**
 * Everything that works without signing in: the respondent's survey (the link token is the
 * credential, W1), open links, tracking, unsubscribing, and the mail provider's webhook.
 */
@ApiTags('public')
@Controller()
export class PublicSurveyController {
  constructor(
    private readonly respondents: CawiRespondents,
    private readonly openLinks: CawiOpenLinks,
    private readonly tracking: CawiTracking,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Public()
  @Throttle(respondentLimit)
  @Get('public/s/:token')
  get(
    @Param('token') token: string,
    @Query(new ZodPipe(DeviceQuery)) q: z.infer<typeof DeviceQuery>,
  ) {
    return this.respondents.respondent(token, q.device, q.params);
  }

  @Public()
  @Throttle(respondentLimit)
  @Post('public/s/:token/sync')
  @HttpCode(200)
  @ApiBody({ schema: z.toJSONSchema(RespondentSync, { io: 'input' }) as object })
  sync(
    @Param('token') token: string,
    @Body(new ZodPipe(RespondentSync)) body: z.infer<typeof RespondentSync>,
  ) {
    return this.respondents.respondentSync(token, body);
  }

  @Public()
  @Throttle(respondentLimit)
  @Post('public/s/:token/submit')
  @HttpCode(200)
  @ApiBody({ schema: z.toJSONSchema(SubmitBody) as object })
  submit(
    @Param('token') token: string,
    @Body(new ZodPipe(SubmitBody)) body: SubmitBody,
    @Req() req: Request,
  ) {
    return this.respondents.respondentSubmit(token, body, {
      ip: req.ip ?? null,
      userAgent: req.headers['user-agent'] ?? null,
    });
  }

  /** The project logo on the respondent's page (cached; the address changes with the logo). */
  @Public()
  @Throttle(respondentLimit)
  @Get('public/s/:token/logo')
  async logo(@Param('token') token: string, @Res() res: Response) {
    const logo = await this.respondents.respondentLogo(token);
    sendLogo(res, logo, 'private');
  }

  /** Starts an anonymous interview from an open link. */
  @Public()
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post('public/o/:slug/start')
  @HttpCode(200)
  openLink(@Param('slug') slug: string) {
    return this.openLinks.openLinkStart(slug);
  }

  /** Open pixel (approximate, W2). Answers with the image, or 429 past its limit. */
  @Public()
  @Throttle(pixelLimit)
  @Get('t/o/:file')
  @Header('Content-Type', 'image/gif')
  @Header('Cache-Control', 'no-store')
  async open(@Param('file') file: string, @Res() res: Response) {
    await this.tracking.trackOpen(file.replace(/\.gif$/, ''));
    res.end(PIXEL);
  }

  /** Link in the e-mail: records the click and goes to the survey. */
  @Public()
  @Throttle(respondentLimit)
  @Get('t/c/:token')
  async click(@Param('token') token: string, @Res() res: Response) {
    res.redirect(302, await this.tracking.track(token));
  }

  @Public()
  @Throttle(respondentLimit)
  @Get('public/u/:token')
  unsubscribeInfo(@Param('token') token: string) {
    return this.tracking.unsubscribeInfo(token);
  }

  @Public()
  @Throttle(respondentLimit)
  @Post('public/u/:token')
  @HttpCode(200)
  unsubscribe(@Param('token') token: string) {
    return this.tracking.unsubscribe(token);
  }

  /** Delivery events from the mail provider, authenticated by a shared secret (W3). */
  @Public()
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @Post('webhooks/mail')
  @HttpCode(200)
  @ApiBody({ schema: z.toJSONSchema(WebhookBody) as object })
  webhook(
    @Headers('x-webhook-secret') secret: string | undefined,
    @Body(new ZodPipe(WebhookBody)) body: z.infer<typeof WebhookBody>,
  ) {
    const expected = this.config.MAIL_WEBHOOK_SECRET;
    if (!expected || !secret || !safeEqual(secret, expected))
      throw new UnauthorizedException({ code: 'BAD_SECRET', message: 'Invalid webhook secret' });
    return this.tracking.webhook(body);
  }

  /** Replies to SMS invitations, from the SMS provider, authenticated by a shared secret. */
  @Public()
  @Throttle({ default: { limit: 300, ttl: 60_000 } })
  @Post('webhooks/sms')
  @HttpCode(200)
  smsReply(
    @Headers('x-webhook-secret') secret: string | undefined,
    @Body(new ZodPipe(SmsReply)) body: z.infer<typeof SmsReply>,
  ) {
    const expected = this.config.SMS_WEBHOOK_SECRET;
    if (!expected || !secret || !safeEqual(secret, expected))
      throw new UnauthorizedException({ code: 'BAD_SECRET', message: 'Invalid webhook secret' });
    return this.tracking.smsInbound(body);
  }
}
