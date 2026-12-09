import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AuthContext } from '../common/auth-context.js';
import { baseName } from '../common/text.js';
import type { ReviewTx } from './review-repo.js';

export const CodesBody = z.strictObject({
  codes: z
    .array(
      z.strictObject({
        code: z.number().int().min(1).max(99_999),
        label: z.string().min(1).max(200),
      }),
    )
    .max(500),
});

export const AssignBody = z.strictObject({
  texts: z.array(z.string().min(1).max(2000)).min(1).max(1000),
  code: z.number().int().min(1).max(99_999).nullable(),
});

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');

/** Coding of "other" texts (R6): code lists per variable, and the code given to each distinct text. */
@Injectable()
export class ReviewCoding {
  /** Variables with "other" texts, and how many are still without a code. */
  async codingOverview(t: ReviewTx, projectId: string) {
    const texts = await t.otherTexts(projectId);
    const coded = await t.codedTexts(projectId);
    const done = new Set(coded.map((c) => `${c.variable}\u0000${c.text}`));
    const by = new Map<string, { total: number; uncoded: number }>();
    for (const x of texts) {
      const v = baseName(x.key);
      const e = by.get(v) ?? { total: 0, uncoded: 0 };
      e.total++;
      if (!done.has(`${v}\u0000${norm(x.value)}`)) e.uncoded++;
      by.set(v, e);
    }
    return [...by]
      .map(([variable, n]) => ({ variable, ...n }))
      .sort((a, b) => a.variable.localeCompare(b.variable));
  }

  async codingDetail(t: ReviewTx, projectId: string, variable: string) {
    const texts = await t.otherTexts(projectId, variable);
    const codes = await t.codesOf(projectId, variable);
    const coded = new Map((await t.codedTexts(projectId, variable)).map((c) => [c.text, c.code]));
    const grouped = new Map<string, { text: string; count: number }>();
    for (const x of texts) {
      const k = norm(x.value);
      const g = grouped.get(k) ?? { text: x.value.trim(), count: 0 };
      g.count++;
      grouped.set(k, g);
    }
    return {
      variable,
      codes,
      texts: [...grouped]
        .map(([k, g]) => ({ ...g, key: k, code: coded.get(k) ?? null }))
        .sort((a, b) => b.count - a.count || a.text.localeCompare(b.text)),
    };
  }

  async saveCodes(
    t: ReviewTx,
    _ctx: AuthContext,
    projectId: string,
    variable: string,
    body: z.infer<typeof CodesBody>,
  ) {
    const { inUse } = await t.saveCodeList(projectId, variable, body.codes);
    if (inUse.length)
      throw new ConflictException({
        code: 'CODE_IN_USE',
        message: `Codes in use cannot be removed: ${inUse.join(', ')}`,
      });
    return this.codingDetail(t, projectId, variable);
  }

  /**
   * Gives texts a code (or removes it): the code is stored per distinct text and written to
   * every interview with that text as `<VARIABLE>_CODE`, recorded as a reviewer's change.
   */
  async assign(
    t: ReviewTx,
    ctx: AuthContext,
    projectId: string,
    variable: string,
    body: z.infer<typeof AssignBody>,
  ) {
    if (body.code !== null && !(await t.codeExists(projectId, variable, body.code)))
      throw new BadRequestException({ code: 'UNKNOWN_CODE', message: 'Unknown code' });
    const keys = [...new Set(body.texts.map(norm))];
    const changed = await t.assignCode({
      projectId,
      variable,
      keys,
      code: body.code,
      userId: ctx.userId,
    });
    return { ...(await this.codingDetail(t, projectId, variable)), changed };
  }
}
