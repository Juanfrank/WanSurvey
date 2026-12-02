import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../common/auth-context.js';
import { decryptField, encryptField, randomToken, sha256Hex } from '../common/crypto.js';
import { keysOf, SEALED } from '../common/keys.js';
import { CONFIG, type AppConfig } from '../config.js';
import type { AnalysisTx } from './analysis-repo.js';

export const ShareBody = z.object({
  /** Days the link works: at most 90, and always an end (a link that never ends stays open for good). */
  days: z.number().int().min(1).max(90).default(30),
  /** The client sees approved interviews only (the address cannot widen it). */
  approvedOnly: z.boolean().default(false),
});

/**
 * Read-only links to a project's summary for clients (M7). The token is stored hashed for
 * lookup and encrypted so managers can copy the link again; revoking ends it at once.
 */
@Injectable()
export class ShareService {
  constructor(
    private readonly audit: AuditService,
    @Inject(CONFIG) private readonly config: AppConfig,
  ) {}

  private url(token: string) {
    return `${this.config.PUBLIC_URL}/share/${token}`;
  }

  async list(t: AnalysisTx, projectId: string) {
    const rows = await t.shareLinks(projectId);
    return rows.map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      expiresAt: r.expiresAt,
      revokedAt: r.revokedAt,
      approvedOnly: r.approvedOnly,
      url: r.revokedAt
        ? null
        : this.url(
            decryptField(
              r.tokenEnc,
              keysOf(this.config),
              SEALED.shareToken(t.connection().tenantId),
            ),
          ),
    }));
  }

  async create(
    t: AnalysisTx,
    ctx: AuthContext,
    projectId: string,
    body: z.infer<typeof ShareBody>,
  ) {
    const token = randomToken(24);
    const expiresAt = new Date(Date.now() + body.days * 86_400_000);
    const id = await t.createShareLink({
      projectId,
      tokenHash: sha256Hex(token),
      tokenEnc: encryptField(token, keysOf(this.config), SEALED.shareToken(ctx.tenantId)),
      createdBy: ctx.userId,
      expiresAt,
      approvedOnly: body.approvedOnly,
    });
    await t.audit(
      this.audit.fromContext(ctx, {
        action: 'share_link.created',
        targetType: 'share_link',
        targetId: id,
        details: { projectId, expiresAt, approvedOnly: body.approvedOnly },
      }),
    );
    return { id, url: this.url(token), expiresAt, approvedOnly: body.approvedOnly };
  }

  async revoke(t: AnalysisTx, ctx: AuthContext, projectId: string, id: string) {
    if (!(await t.revokeShareLink(projectId, id)))
      throw new NotFoundException({ code: 'NOT_FOUND', message: 'Link not found' });
    await t.audit(
      this.audit.fromContext(ctx, {
        action: 'share_link.revoked',
        targetType: 'share_link',
        targetId: id,
        details: { projectId },
      }),
    );
  }

  /** The project a live link opens (inside the link's organisation), and what it shows. */
  async linkOf(t: AnalysisTx, id: string) {
    const link = await t.shareLinkInfo(id);
    if (!link) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Link not found' });
    return link;
  }
}
