import { BadRequestException, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import type { CawiTx } from './cawi-repo.js';
import {
  TEMPLATE_KINDS,
  defaultTemplate,
  templateProblems,
  type TemplateKind,
} from './templates.js';
import { orNotFound } from '../common/errors.js';

export const TemplateBody = z.strictObject({
  kind: z.enum(TEMPLATE_KINDS),
  language: z.string().min(2).max(16),
  subject: z.string().min(1).max(300),
  body: z.string().min(1).max(20_000),
});

/** Invitation and reminder wording: the project's own or the default, per kind and language. */
@Injectable()
export class CawiTemplates {
  private async languages(t: CawiTx, projectId: string) {
    const languages = orNotFound(await t.projectLanguages(projectId), 'Project not found');
    return [...new Set(['es', ...languages])];
  }

  /** Every kind × project language, the project's own wording or the default. */
  async templates(t: CawiTx, projectId: string) {
    const own = await t.ownTemplates(projectId);
    const out = [];
    for (const language of await this.languages(t, projectId))
      for (const kind of TEMPLATE_KINDS) {
        const x = own.find((o) => o.kind === kind && o.language === language);
        const d = defaultTemplate(kind, language);
        out.push({
          kind,
          language,
          subject: x?.subject ?? d.subject,
          body: x?.body ?? d.body,
          custom: !!x,
        });
      }
    return out;
  }

  async saveTemplate(
    t: CawiTx,
    ctx: AuthContext,
    projectId: string,
    body: z.infer<typeof TemplateBody>,
  ) {
    const problems = templateProblems(body);
    if (problems.length)
      throw new BadRequestException({
        code: 'TEMPLATE_INVALID',
        message: `Unknown or missing placeholders: ${problems.join(', ')}`,
        problems,
      });
    await t.saveTemplate(projectId, ctx.userId, body);
    return this.templates(t, projectId);
  }

  async templateFor(t: CawiTx, projectId: string, kind: TemplateKind, language: string) {
    return (await t.template(projectId, kind, language)) ?? defaultTemplate(kind, language);
  }
}
