import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  PayloadTooLargeException,
  Post,
  Put,
  Query,
  UnprocessableEntityException,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { safeCell } from '@wansurvey/exporters';
import { ApiBody, ApiConsumes, ApiTags } from '@nestjs/swagger';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { Auth, RequirePermission, type AuthContext } from '../common/auth-context.js';
import { ZodPipe } from '../common/zod.js';
import { compareIds } from '../db/mssql/order.js';
import { uploadLimits } from '../common/body-limits.js';
import { CONFIG, loadConfig, type AppConfig } from '../config.js';
import {
  IMPORT_STAGING_HOURS,
  SAMPLE_REPO,
  type ImportView,
  type SampleRepo,
  type SampleTx,
} from '../sampling/sampling-repo.js';
import { chunks, CasesService } from './cases.service.js';
import { SamplingService } from '../sampling/sampling.service.js';
import { CrossChecker } from '../sampling/cross-check.js';
import { RegistryService, key as registryKey } from '../registry/registry.service.js';
import { must } from '@wansurvey/schema';
import { CrossCheck } from '@wansurvey/schema/sampling';

const CrossCheckList = z.array(CrossCheck);
import { parseSampleFile, SampleFileError } from './sample-file.js';
import { applyCleaning } from './cleaning.js';
import {
  ImportMapping,
  suggestMapping,
  validateRows,
  type ImportReport,
  type PreparedRow,
} from './sample-mapping.js';

const PERM = { projectParam: 'projectId' } as const;
const ListQuery = z.object({ questionnaireId: z.uuid().optional() });
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
interface UploadedSample {
  originalname: string;
  size: number;
  buffer: Buffer;
}

/**
 * The report as kept with the import: without the names of other projects. Those were chosen
 * for whoever validated (the projects they may see); anyone else who opens the import later
 * must not read them.
 */
function storedReport<R extends ImportReport>(report: R): R {
  const { elsewhere: _names, ...rest } = report;
  return {
    ...rest,
    issues: report.issues.map((i) =>
      i.code === 'duplicate_elsewhere'
        ? { ...i, examples: i.examples.map((e) => ({ ...e, column: '' })) }
        : i,
    ),
  } as R;
}

/**
 * Sample import (spec §8.1, §13 slice 5): upload a CSV/XLSX file, map its columns, validate,
 * then commit in one transaction. Parsed rows wait in a staging table between the steps.
 */
@ApiTags('cases')
@Controller('projects/:projectId/imports')
export class ImportsController {
  constructor(
    @Inject(SAMPLE_REPO) private readonly repo: SampleRepo,
    private readonly audit: AuditService,
    private readonly casesService: CasesService,
    private readonly sampling: SamplingService,
    private readonly registry: RegistryService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  @Post()
  @RequirePermission('cases.import', PERM)
  @ApiConsumes('multipart/form-data')
  @UseInterceptors(
    // Multer keeps uploads in memory by default; the file is parsed and staged right away.
    FileInterceptor('file', {
      limits: uploadLimits(loadConfig().IMPORT_MAX_MB * 1024 * 1024),
    }),
  )
  async upload(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @UploadedFile() file: UploadedSample | undefined,
    // Form fields as multer read them, unchecked: text, a list when repeated, or no body at all.
    @Body()
    body:
      | { sheet?: unknown; target?: unknown; sourceLabel?: unknown; questionnaireId?: unknown }
      | undefined,
  ) {
    if (!file)
      throw new BadRequestException({
        code: 'NO_FILE',
        message: 'Attach the sample file as "file"',
      });
    if (file.size > this.config.IMPORT_MAX_MB * 1024 * 1024)
      throw new PayloadTooLargeException({ code: 'TOO_LARGE', message: 'Too large' });
    let parsed;
    try {
      parsed = await parseSampleFile(file.buffer, file.originalname, {
        sheet: typeof body?.sheet === 'string' && body.sheet ? body.sheet : undefined,
        maxRows: this.config.IMPORT_MAX_ROWS,
      });
    } catch (e) {
      if (e instanceof SampleFileError)
        throw new UnprocessableEntityException({ code: 'UNREADABLE_FILE', message: e.message });
      throw e;
    }
    const sha256 = createHash('sha256').update(file.buffer).digest('hex');
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      await this.casesService.project(t, projectId);
      // The cases (or frame) of one questionnaire; without one, the project's first.
      const wanted = typeof body?.questionnaireId === 'string' ? body.questionnaireId : '';
      if (wanted && !UUID.test(wanted))
        throw new BadRequestException({ code: 'NOT_FOUND', message: 'Invalid questionnaireId' });
      const questionnaireId = await this.casesService.questionnaireFor(
        t,
        projectId,
        wanted || null,
      );
      await t.abandonStale(new Date(Date.now() - IMPORT_STAGING_HOURS * 3600_000));
      const dup = await t.committedImport(projectId, questionnaireId, sha256);
      const id = await t.createImport({
        projectId,
        questionnaireId,
        fileName: file.originalname,
        size: file.size,
        sha256,
        headers: parsed.headers,
        rows: parsed.rows.length,
        // Units for the sampling frame (S1) rather than cases straight away.
        target: body?.target === 'frame' ? 'frame' : 'cases',
        sourceLabel:
          typeof body?.sourceLabel === 'string' && body.sourceLabel.trim()
            ? body.sourceLabel.trim().slice(0, 100)
            : null,
        uploadedBy: ctx.userId,
      });
      await t.stageRows(id, parsed.rows);
      await t.audit(
        this.audit.fromContext(ctx, {
          action: 'cases.import_uploaded',
          targetType: 'project',
          targetId: projectId,
          details: { importId: id, file: file.originalname, rows: parsed.rows.length },
        }),
      );
      return {
        id,
        fileName: file.originalname,
        headers: parsed.headers,
        rows: parsed.rows.length,
        preview: parsed.rows.slice(0, 20),
        sheets: parsed.sheets ?? null,
        encoding: parsed.encoding ?? null,
        delimiter: parsed.delimiter ?? null,
        suggested: suggestMapping(parsed.headers, parsed.rows.slice(0, 50)),
        duplicateOf: dup ?? null,
      };
    });
  }

  @Get()
  @RequirePermission('cases.import', PERM)
  list(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Query(new ZodPipe(ListQuery)) q: z.infer<typeof ListQuery>,
  ) {
    return this.repo.inTenant(ctx.tenantId, (t) => t.listImports(projectId, q.questionnaireId));
  }

  @Get(':importId')
  @RequirePermission('cases.import', PERM)
  get(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('importId', ParseUUIDPipe) importId: string,
  ) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const imp = await this.load(t, projectId, importId);
      return { ...imp, preview: await t.stagedRows(importId, 20) };
    });
  }

  /** Stores the column mapping and returns the validation report for it. */
  @Put(':importId/mapping')
  @RequirePermission('cases.import', PERM)
  @ApiBody({ schema: z.toJSONSchema(ImportMapping) as object })
  mapping(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('importId', ParseUUIDPipe) importId: string,
    @Body(new ZodPipe(ImportMapping)) mapping: ImportMapping,
  ) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const imp = await this.load(t, projectId, importId);
      if (imp.status === 'committed')
        throw new ConflictException({
          code: 'IMPORT_COMMITTED',
          message: 'This import is already committed',
        });
      const headers = imp.headers as string[];
      this.checkMapping(mapping, headers.length);
      const { report } = await this.validate(
        t,
        ctx,
        projectId,
        imp.questionnaireId,
        importId,
        headers,
        mapping,
      );
      await t.updateImport(importId, {
        mapping,
        report: storedReport(report),
        status: 'validated',
      });
      return report;
    });
  }

  @Post(':importId/commit')
  @HttpCode(200)
  @RequirePermission('cases.import', PERM)
  commit(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('importId', ParseUUIDPipe) importId: string,
  ) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const imp = await t.importRow(projectId, importId, true);
      if (!imp) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Import not found' });
      if (imp.status === 'committed')
        throw new ConflictException({
          code: 'IMPORT_COMMITTED',
          message: 'This import is already committed',
        });
      if (imp.status !== 'validated' || !imp.mapping)
        throw new ConflictException({
          code: 'NOT_VALIDATED',
          message: 'Map and validate the file first',
        });
      const mapping = ImportMapping.parse(imp.mapping);
      const headers = imp.headers as string[];
      const q = imp.questionnaireId;
      const { report, prepared } = await this.validate(
        t,
        ctx,
        projectId,
        q,
        importId,
        headers,
        mapping,
      );
      if (report.invalid && !mapping.skipInvalid) {
        throw new UnprocessableEntityException({
          code: 'INVALID_ROWS',
          message: `${report.invalid} rows are invalid; fix the file or choose to skip them`,
          report,
        });
      }

      await t.upsertFields(
        projectId,
        mapping.columns.flatMap((c) =>
          c.kind === 'sample' ? [{ field: c.field, type: c.type, pii: c.pii }] : [],
        ),
      );
      if (imp.target === 'frame')
        return this.commitFrame(t, ctx, projectId, imp, mapping, report, prepared);
      const rows = prepared.filter((r) => r.valid);
      const fresh = rows.filter((r) => !r.exists && !r.crossChecked && !r.excluded);
      const updates = mapping.existing === 'update' ? rows.filter((r) => r.exists) : [];
      const created: string[] = [];
      // Personal fields are sealed (H1); the field list is the one just saved.
      const pii = await this.casesService.piiFields(t, projectId);
      for (const part of chunks(fresh)) {
        const ins = await t.insertCases(
          projectId,
          part.map((r) => ({
            externalId: r.externalId,
            questionnaireId: q,
            ...this.casesService.pii.seal(r.sample, pii),
            priority: r.priority ?? 0,
            modePreference: r.modePreference ?? null,
            importId,
          })),
        );
        const byExt = new Map(ins.map((x) => [x.externalId, x.id]));
        await this.insertContacts(t, part, byExt);
        created.push(...ins.map((x) => x.id));
      }
      // The cases to update, then each locked and read again before it is merged and written
      // (I7): a case edit made meanwhile is kept, not overwritten from the read above. Locked in
      // the order SQL Server sorts ids in, as the statements that lock several cases at once.
      const targets: { id: string; row: PreparedRow }[] = [];
      for (const part of chunks(updates)) {
        const existing = await t.casesByExternal(
          projectId,
          q,
          part.map((r) => r.externalId),
        );
        const byExt = new Map(existing.map((x) => [x.externalId, x.id]));
        for (const r of part) {
          const id = byExt.get(r.externalId);
          if (id) targets.push({ id, row: r });
        }
      }
      targets.sort((a, b) => compareIds(a.id, b.id));
      const updated: string[] = [];
      const newContacts: PreparedRow[] = [];
      for (const { id, row: r } of targets) {
        const old = await t.lockSample(projectId, id);
        if (!old) continue;
        await t.updateFromImport(id, {
          ...this.casesService.pii.seal({ ...this.casesService.pii.read(old), ...r.sample }, pii),
          ...(r.priority !== undefined ? { priority: r.priority } : {}),
          ...(r.modePreference ? { modePreference: r.modePreference } : {}),
        });
        if (r.contacts.length) {
          await t.deleteContactsOf(id);
          newContacts.push(r);
        }
        updated.push(id);
      }
      const idOf = new Map(targets.map((x) => [x.row.externalId, x.id]));
      for (const part of chunks(newContacts)) await this.insertContacts(t, part, idOf);
      await this.casesService.events(t, ctx.userId, [
        ...created.map((caseId) => ({ caseId, type: 'imported', details: { importId } })),
        ...updated.map((caseId) => ({ caseId, type: 'updated_by_import', details: { importId } })),
      ]);
      // In pool mode interviewers claim cases themselves; rules only run when asked.
      const pool = (await this.casesService.settings(t, projectId)).assignmentMode === 'pool';
      const assigned =
        created.length && !pool
          ? await this.casesService.applyRules(t, ctx, projectId, {
              onlyCaseIds: created,
              questionnaireId: q,
            })
          : 0;
      await t.deleteStaged(importId);
      const summary = {
        created: created.length,
        updated: updated.length,
        skipped: report.invalid,
        /** Not made: the same person answered recently (cross-case checks). */
        crossChecked: rows.filter((r) => r.crossChecked && !r.exists).length,
        /** Not made: left out by the project's cleaning rules or as repeats. */
        excluded: rows.filter((r) => r.excluded && !r.crossChecked && !r.exists).length,
        assigned,
      };
      await t.updateImport(importId, {
        status: 'committed',
        committedAt: new Date(),
        report: storedReport({ ...report, summary }),
      });
      await t.audit(
        this.audit.fromContext(ctx, {
          action: 'cases.imported',
          targetType: 'project',
          targetId: projectId,
          details: { importId, file: imp.fileName, ...summary },
        }),
      );
      return summary;
    });
  }

  /** The validation issues as CSV, for fixing the file in a spreadsheet. */
  @Get(':importId/report.csv')
  @RequirePermission('cases.import', PERM)
  @Header('content-type', 'text/csv; charset=utf-8')
  async reportCsv(
    @Auth() ctx: AuthContext,
    @Param('projectId', ParseUUIDPipe) projectId: string,
    @Param('importId', ParseUUIDPipe) importId: string,
  ) {
    return this.repo.inTenant(ctx.tenantId, async (t) => {
      const imp = await this.load(t, projectId, importId);
      if (!imp.mapping)
        throw new ConflictException({
          code: 'NOT_VALIDATED',
          message: 'Map and validate the file first',
        });
      const mapping = ImportMapping.parse(imp.mapping);
      const { report } = await this.validate(
        t,
        ctx,
        projectId,
        imp.questionnaireId,
        importId,
        imp.headers as string[],
        mapping,
        Infinity,
      );
      const q = (s: string | number) => `"${safeCell(String(s)).replace(/"/g, '""')}"`;
      const lines = ['row,issue,column,value'];
      for (const i of report.issues)
        for (const e of i.examples) lines.push([e.row, i.code, q(e.column), q(e.value)].join(','));
      return lines.join('\n') + '\n';
    });
  }

  // -------------------------------------------------------------------------

  private async load(t: SampleTx, projectId: string, importId: string) {
    const imp = await t.importRow(projectId, importId);
    if (!imp) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Import not found' });
    return imp;
  }

  private checkMapping(mapping: ImportMapping, width: number) {
    if (mapping.columns.length !== width)
      throw new BadRequestException({
        code: 'BAD_MAPPING',
        message: `The mapping needs one entry per column (${width})`,
      });
    if (mapping.columns.filter((c) => c.kind === 'externalId').length !== 1)
      throw new BadRequestException({
        code: 'NO_ID_COLUMN',
        message: 'Choose exactly one column as the case id',
      });
    const fields = mapping.columns.flatMap((c) => (c.kind === 'sample' ? [c.field] : []));
    const dup = fields.find((f, i) => fields.indexOf(f) !== i);
    if (dup)
      throw new BadRequestException({
        code: 'FIELD_MAPPED_TWICE',
        message: `Field ${dup} is mapped twice`,
        field: dup,
      });
  }

  private async validate(
    t: SampleTx,
    ctx: AuthContext,
    projectId: string,
    q: string | null,
    importId: string,
    headers: string[],
    mapping: ImportMapping,
    maxExamples = 5,
  ) {
    const rows = await t.stagedRows(importId);
    const idCol = mapping.columns.findIndex((c) => c.kind === 'externalId');
    const ids = [...new Set(rows.map((r) => r[idCol] ?? '').filter(Boolean))];
    const existing = new Set<string>();
    for (const part of chunks(ids))
      (await t.casesByExternal(projectId, q, part)).forEach((f) => existing.add(f.externalId));
    const cleaning = (await this.casesService.settings(t, projectId)).cleaning;
    const result = validateRows(headers, rows, mapping, existing, maxExamples, cleaning.normalize);
    await this.flagElsewhere(t, ctx, projectId, result, maxExamples);
    await this.flagCrossChecks(t, projectId, q, result, maxExamples);
    await this.flagRegistry(t, projectId, result, maxExamples);
    applyCleaning(result.prepared, result.report, cleaning, maxExamples);
    return result;
  }

  /**
   * The plan's cross-case checks (S1): rows of people who answered recently are marked and
   * reported (`cross_check`); new cases are not made for them. In a frame file the units stay
   * in the frame and the selection leaves them out with that reason.
   */
  private async flagCrossChecks(
    t: SampleTx,
    projectId: string,
    q: string | null,
    { report, prepared }: ReturnType<typeof validateRows>,
    maxExamples: number,
  ) {
    const plan = await t.plan(projectId, q);
    const rules = CrossCheckList.parse(plan?.crossChecks ?? []);
    const checker = await CrossChecker.load(t, this.casesService.pii, projectId, rules);
    if (!checker) return;
    const hit = prepared.filter((r) => r.valid && checker.check(r) !== null);
    if (!hit.length) return;
    for (const r of hit) r.crossChecked = true;
    report.toCreate -= hit.filter((r) => !r.exists).length;
    report.issues.push({
      code: 'cross_check',
      count: hit.length,
      blocking: false,
      examples: hit.slice(0, maxExamples).map((r) => ({
        row: r.rowNo,
        column: '',
        value: r.externalId,
      })),
    });
  }

  /**
   * The people registry (ADR 0002): rows whose phone or e-mail is on the no-contact list for a
   * channel of the project (`no_contact`), or took part inside the project's exclusion window
   * (`recent_participation`), are reported and get no case.
   */
  private async flagRegistry(
    t: SampleTx,
    projectId: string,
    { report, prepared }: ReturnType<typeof validateRows>,
    maxExamples: number,
  ) {
    const project = await this.casesService.project(t, projectId);
    const rules = (await this.casesService.settings(t, projectId)).contactRules;
    const { tx, tenantId } = t.connection();
    const live = prepared.filter((r) => r.valid);
    const items = live.flatMap((r) =>
      r.contacts
        .filter((c) => c.type === 'phone' || c.type === 'email')
        .map((c) => ({ kind: c.type as 'phone' | 'email', value: c.value })),
    );
    if (!items.length) return;
    const unique = [...new Map(items.map((i) => [registryKey(i.kind, i.value), i])).values()];
    const modes = project.modesEnabled.length ? project.modesEnabled : undefined;
    const blocked = new Set<string>();
    const recent = new Set<string>();
    for (const part of chunks(unique, 1000)) {
      (await this.registry.blocked(tx, tenantId, part, modes)).forEach((_, k) => blocked.add(k));
      (await this.registry.recentlySurveyed(tx, tenantId, rules, part)).forEach((k) =>
        recent.add(k),
      );
    }
    if (!blocked.size && !recent.size) return;
    const hitBy = (set: Set<string>) =>
      live.filter((r) =>
        r.contacts.some(
          (c) =>
            (c.type === 'phone' || c.type === 'email') && set.has(registryKey(c.type, c.value)),
        ),
      );
    for (const [code, set] of [
      ['no_contact', blocked],
      ['recent_participation', recent],
    ] as const) {
      const rows = hitBy(set);
      if (!rows.length) continue;
      for (const r of rows) {
        if (!r.crossChecked && !r.exists) report.toCreate--;
        r.crossChecked = true;
      }
      report.issues.push({
        code,
        count: rows.length,
        blocking: false,
        examples: rows
          .slice(0, maxExamples)
          .map((r) => ({ row: r.rowNo, column: '', value: r.externalId })),
      });
    }
  }

  /**
   * Adds a non-blocking `duplicate_elsewhere` issue for rows whose phone or e-mail is already
   * on a case of another project, with project names and counts only (no personal values).
   * Projects where the importer does not see every case are not named: their rows get a
   * `duplicate_elsewhere_hidden` issue with row numbers only (see `matchesElsewhere`).
   */
  private async flagElsewhere(
    t: SampleTx,
    ctx: AuthContext,
    projectId: string,
    { report, prepared }: ReturnType<typeof validateRows>,
    maxExamples: number,
  ) {
    const items = prepared
      .filter((r) => r.valid)
      .flatMap((r) =>
        r.contacts
          .filter((c) => c.type !== 'address')
          .map((c) => ({ key: String(r.rowNo), type: c.type, value: c.value })),
      );
    if (!items.length) return;
    const { found, hidden } = await this.casesService.matchesElsewhere(t, ctx, projectId, items);
    if (hidden.size) {
      const rows = [...hidden].map(Number).sort((a, b) => a - b);
      report.issues.push({
        code: 'duplicate_elsewhere_hidden',
        count: rows.length,
        blocking: false,
        examples: rows.slice(0, maxExamples).map((row) => ({ row, column: '', value: '' })),
      });
    }
    if (!found.size) return;
    const perProject = new Map<string, { projectId: string; name: string; rows: number }>();
    for (const projects of found.values())
      for (const p of projects) {
        const e = perProject.get(p.projectId) ?? { projectId: p.projectId, name: p.name, rows: 0 };
        e.rows++;
        perProject.set(p.projectId, e);
      }
    const rows = [...found]
      .map(([row, projects]) => ({ row: Number(row), projects }))
      .sort((a, b) => a.row - b.row);
    report.elsewhere = [...perProject.values()].sort((a, b) => a.name.localeCompare(b.name));
    report.issues.push({
      code: 'duplicate_elsewhere',
      count: rows.length,
      blocking: false,
      examples: rows.slice(0, maxExamples).map(({ row, projects }) => ({
        row,
        column: projects.map((p) => p.name).join(', '),
        value: '',
      })),
    });
  }

  /**
   * Units for the sampling frame (S1): kept apart from cases until the plan selects them.
   * Existing units are updated when the mapping says so; nothing is selected here.
   */
  private async commitFrame(
    t: SampleTx,
    ctx: AuthContext,
    projectId: string,
    imp: ImportView,
    mapping: ImportMapping,
    report: ImportReport,
    prepared: PreparedRow[],
  ) {
    const q = imp.questionnaireId;
    const plan = await t.plan(projectId, q);
    // Once selected, units already in the frame never change (decision 6). New units are
    // added: a census or a non-probability design takes them in as cases at once ("added");
    // a probability sample keeps them for a later batch.
    const selected = plan?.status === 'selected';
    const probability = (plan?.design as { family?: string } | undefined)?.family === 'probability';
    const adding = selected && !probability;
    const rows = prepared.filter((r) => r.valid && !r.excluded);
    const pii = await this.casesService.piiFields(t, projectId);
    const existing = await t.frameExternalIds(projectId, q);
    let created = 0;
    let updated = 0;
    const added: string[] = [];
    for (const part of chunks(rows)) {
      const fresh = part.filter((r) => !existing.has(r.externalId));
      if (fresh.length) {
        const ids = await t.insertUnits(
          fresh.map((r) => {
            const sealed = this.casesService.pii.seal(r.sample, pii);
            return {
              projectId,
              questionnaireId: q,
              externalId: r.externalId,
              sourceLabel: imp.sourceLabel,
              // Frame units keep the sealed sample, without the search index of cases.
              sample: sealed.sample,
              samplePii: sealed.samplePii,
              contacts: r.contacts,
              importId: imp.id,
            };
          }),
        );
        added.push(...ids);
        created += fresh.length;
      }
      if (mapping.existing === 'update' && !selected)
        for (const r of part.filter((x) => existing.has(x.externalId))) {
          const sealed = this.casesService.pii.seal(r.sample, pii);
          await t.updateUnit(projectId, q, r.externalId, {
            sample: sealed.sample,
            samplePii: sealed.samplePii,
            contacts: r.contacts,
            sourceLabel: imp.sourceLabel,
          });
          updated++;
        }
    }
    await t.deleteStaged(imp.id);
    const addedCases = adding ? await this.sampling.addUnits(t, ctx, projectId, q, added) : 0;
    const summary = {
      created,
      updated,
      skipped: report.invalid,
      assigned: 0,
      frame: true,
      ...(adding ? { added: addedCases } : {}),
    };
    await t.updateImport(imp.id, {
      status: 'committed',
      committedAt: new Date(),
      report: storedReport({ ...report, summary }),
    });
    await t.audit(
      this.audit.fromContext(ctx, {
        action: 'cases.imported',
        targetType: 'project',
        targetId: projectId,
        details: { importId: imp.id, file: imp.fileName, target: 'frame', ...summary },
      }),
    );
    return summary;
  }

  private async insertContacts(
    t: SampleTx,
    rows: PreparedRow[],
    idByExternal: Map<string, string>,
  ) {
    await t.insertContacts(
      rows.flatMap((r) =>
        r.contacts.map((c) => ({
          caseId: must(idByExternal.get(r.externalId), `the new id of case ${r.externalId}`),
          type: c.type,
          value: c.value,
          label: c.label,
        })),
      ),
    );
  }
}
