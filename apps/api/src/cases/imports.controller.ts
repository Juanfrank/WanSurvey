import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Query,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Auth, type AuthContext, PERM, RequirePermission } from '../common/auth-context.js';
import { ZodPipe } from '../common/zod.js';
import { uploadLimits } from '../common/body-limits.js';
import { loadConfig } from '../config.js';
import { ImportMapping } from './sample-mapping.js';
import {
  SampleImportService,
  type UploadedSample,
  type UploadFields,
} from './sample-import.service.js';

const ListQuery = z.object({ questionnaireId: z.uuid().optional() });

/**
 * Sample import (spec §8.1, §13 slice 5): upload a CSV/XLSX file, map its columns, validate,
 * then commit in one transaction. Parsed rows wait in a staging table between the steps.
 */
@ApiTags('cases')
@Controller('projects/:projectId/imports')
export class ImportsController {
  constructor(private readonly imports: SampleImportService) {}

  @Post()
  @RequirePermission('cases.import', PERM)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    // Multer keeps uploads in memory by default; the file is parsed and staged right away. The
    // deployment's IMPORT_MAX_MB bounds the upload; a lower limit set in the app is checked after.
    FileInterceptor('file', {
      limits: uploadLimits(loadConfig().IMPORT_MAX_MB * 1024 * 1024),
    }),
  )
  upload(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @UploadedFile() file: UploadedSample | undefined,
    // Form fields as multer read them, unchecked: text, a list when repeated, or no body at all.
    @Body() body: UploadFields,
  ) {
    return this.imports.upload(ctx, projectId, file, body);
  }

  @Get()
  @RequirePermission('cases.import', PERM)
  list(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    return this.imports.list(ctx, projectId, q.questionnaireId);
  }

  @Get(':importId')
  @RequirePermission('cases.import', PERM)
  get(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('importId', ParseUUIDPipe) importId: string,
  ) {
    return this.imports.get(ctx, projectId, importId);
  }

  @Put(':importId/mapping')
  @RequirePermission('cases.import', PERM)
  @ApiBody({ schema: z.toJSONSchema(ImportMapping) as object })
  mapping(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('importId', ParseUUIDPipe) importId: string,
    @Body(new ZodPipe(ImportMapping)) mapping: ImportMapping,
  ) {
    return this.imports.mapping(ctx, projectId, importId, mapping);
  }

  @Post(':importId/commit')
  @HttpCode(200)
  @RequirePermission('cases.import', PERM)
  commit(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('importId', ParseUUIDPipe) importId: string,
  ) {
    return this.imports.commit(ctx, projectId, importId);
  }

  @Get(':importId/report.csv')
  @RequirePermission('cases.import', PERM)
  @Header('content-type', 'text/csv; charset=utf-8')
  reportCsv(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('importId', ParseUUIDPipe) importId: string,
  ) {
    return this.imports.reportCsv(ctx, projectId, importId);
  }
}
