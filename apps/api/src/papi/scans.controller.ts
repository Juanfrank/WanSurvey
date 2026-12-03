import {
  BadRequestException,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Res,
  UnprocessableEntityException,
  UploadedFiles,
  UseInterceptors,
} from '@nestjs/common';
import { FilesInterceptor } from '@nestjs/platform-express';
import { ApiConsumes, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { open, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { z } from 'zod';
import {
  FieldWork,
  Auth,
  can,
  RequirePermission,
  type AuthContext,
} from '../common/auth-context.js';
import { ZodPipe } from '../common/zod.js';
import { uploadLimits } from '../common/body-limits.js';
import { PAPI_REPO, type PapiRepo } from './papi-repo.js';
import { FormsQuery } from './papi.service.js';
import { ScansService } from './scans.service.js';

const PERM = { projectParam: 'projectId' } as const;
/**
 * Each PDF up to 60 MB, up to 10 at once (nginx lets 100 MB per upload through). They are
 * received on disk, not in memory, and stored one at a time.
 */
const SCAN_MAX = 60 * 1024 * 1024;
type Upload = { originalname: string; path: string };

/** The first bytes of a file received on disk. */
async function head(path: string) {
  const f = await open(path, 'r');
  try {
    const b = Buffer.alloc(5);
    const { bytesRead } = await f.read(b, 0, 5, 0);
    return b.subarray(0, bytesRead).toString('latin1');
  } finally {
    await f.close();
  }
}
const KEYERS = ['dataentry.key', 'cases.read_all'] as const;

/** Machine-readable paper forms: download to print, upload the scans, second round. */
@ApiTags('papi')
@Controller()
export class ScansController {
  constructor(
    @Inject(PAPI_REPO) private readonly repo: PapiRepo,
    private readonly scans: ScansService,
  ) {}

  /** The chosen cases' forms as one PDF, ready to print and read back by machine. */
  @Get('projects/:projectId/papi/scan-forms.pdf')
  @RequirePermission(['cases.read_all', 'cases.read_assigned'], PERM)
  async formsPdf(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Query(new ZodPipe(FormsQuery)) q: z.infer<typeof FormsQuery>,
    @Res() res: Response,
  ) {
    const out = await this.repo.inTenant(ctx.tenantId, (t) =>
      this.scans.formsPdf(t, ctx, projectId, q),
    );
    const name = out.name.replace(/[^\p{L}\p{N} _-]/gu, '').trim() || 'forms';
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="forms.pdf"; filename*=UTF-8''${encodeURIComponent(name)}.pdf`,
    );
    res.setHeader('X-Form-Count', String(out.count));
    res.end(out.pdf);
  }

  /** Uploads scanned PDFs (each may hold many forms); they are read in the background. */
  @Post('projects/:projectId/papi/scans')
  @FieldWork()
  @HttpCode(202)
  @RequirePermission([...KEYERS], PERM)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    FilesInterceptor('files', 10, { dest: tmpdir(), limits: uploadLimits(SCAN_MAX, 10) }),
  )
  async upload(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @UploadedFiles() files: Upload[] | undefined,
  ) {
    try {
      if (!files?.length)
        throw new BadRequestException({ code: 'NO_FILE', message: 'Attach the PDFs as "files"' });
      for (const f of files)
        if ((await head(f.path)) !== '%PDF-')
          throw new UnprocessableEntityException({
            code: 'NOT_A_PDF',
            message: `${f.originalname} is not a PDF`,
          });
      return await this.scans.upload(ctx, projectId, files);
    } finally {
      // Stored in the database (or refused): the copies on disk go.
      for (const f of files ?? []) await unlink(f.path).catch(() => undefined);
    }
  }

  /**
   * The uploaded batches, the forms found and how far each is: all of them for whoever may see
   * every case; for a keyer, the forms of the cases they hold.
   */
  @Get('projects/:projectId/papi/scans')
  @RequirePermission([...KEYERS], PERM)
  list(@Auth() ctx: AuthContext, @Param('projectId', ParseUUIDPipe) projectId: string) {
    return this.repo.inTenant(ctx.tenantId, (t) => this.scans.list(t, ctx, projectId));
  }

  /** A scanned page's image (to show where a question is on paper). */
  @Get('projects/:projectId/papi/scans/pages/:pageId')
  @RequirePermission([...KEYERS, 'interviews.review'], PERM)
  @Header('Content-Type', 'image/png')
  @Header('Cache-Control', 'private, max-age=86400')
  async page(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('pageId', ParseUUIDPipe) pageId: string,
    @Res() res: Response,
  ) {
    const image = await this.repo.inTenant(ctx.tenantId, (t) =>
      this.scans.pageImage(t, ctx, projectId, pageId),
    );
    res.end(image);
  }

  /**
   * Takes a read form to finish it in the keying screen (the second round): a form of a case
   * the keyer holds, or any for whoever may see every case.
   */
  @Post('projects/:projectId/papi/scans/forms/:formId/claim')
  @FieldWork()
  @HttpCode(200)
  @RequirePermission('dataentry.key', PERM)
  claim(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('formId', ParseUUIDPipe) formId: string,
  ) {
    return this.repo.inTenant(ctx.tenantId, (t) => this.scans.claim(t, ctx, projectId, formId));
  }

  /** For an interview read from a scan: per question its reason and where it is on paper. */
  @Get('interviews/:id/scan')
  @RequirePermission(['dataentry.key', 'interviews.conduct', 'interviews.review'], {
    anyProject: true,
  })
  forInterview(@Auth() ctx: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const row = await t.interview(id);
      if (
        !row ||
        !(
          row.interviewerId === ctx.userId ||
          can(ctx.memberships, 'interviews.review', row.projectId) ||
          can(ctx.memberships, 'cases.read_all', row.projectId)
        )
      )
        throw new NotFoundException({ code: 'NOT_FOUND', message: 'Interview not found' });
      return { projectId: row.projectId, ...(await this.scans.forInterview(t, id)) };
    });
  }
}
