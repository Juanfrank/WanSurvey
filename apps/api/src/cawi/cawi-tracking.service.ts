import { trimLower } from '../common/text.js';
import { CawiLinks } from './cawi-links.js';
import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';
import { CasesService } from '../cases/cases.service.js';
import { Engine } from '../db/engine.js';
import { CAWI_REPO, type CawiRepo, type CawiTx } from './cawi-repo.js';
import { isE164, isOptOut, maskPhone } from '../sms/sms.js';
import { CawiAccess } from './cawi-access.js';

export const WebhookBody = z.object({
  events: z
    .array(
      z.object({
        invitationId: z.uuid(),
        type: z.enum(['delivered', 'bounce', 'complaint']),
        bounceType: z.enum(['hard', 'soft']).optional(),
        reason: z.string().max(500).optional(),
      }),
    )
    .max(500),
});

/** Tracking, the mail provider's webhook, bounces and unsubscribes (no sign-in). */
@Injectable()
export class CawiTracking {
  constructor(
    @Inject(CAWI_REPO) private readonly repo: CawiRepo,
    private readonly engine: Engine,
    private readonly cases: CasesService,
    private readonly links: CawiLinks,
    private readonly access: CawiAccess,
  ) {}

  /**
   * A reply from a respondent, handed over by the provider: a stop word puts the number on the
   * list of those never written to again, in every organisation that wrote to it: closed ones
   * too (single-tenant mode), so the opt-out holds once they open again.
   */
  async smsInbound(body: { from: string; text: string }) {
    const from = body.from.replace(/[\s()-]/g, '');
    if (!isOptOut(body.text) || !isE164(from)) return { optedOut: 0 };
    let n = 0;
    for (const tenantId of await this.engine.tenantsInvitedAt(from, { evenClosed: true })) {
      await this.repo.inTenantForOptOut(tenantId, async (t) => {
        await t.suppress(from, 'unsubscribe');
        n++;
      });
    }
    return { optedOut: n };
  }

  /**
   * The open pixel (approximate: image blocking and proxies distort it, W2), by its derived
   * identifier (or an older e-mail's token): recorded, and nothing to go to.
   */
  async trackOpen(value: string) {
    try {
      await this.access.byLinkId(value, 'open', async (t, inv) => {
        await t.patchInvitation(inv.id, { openedAt: inv.openedAt ?? new Date() });
      });
    } catch {
      // Tracking never fails the respondent.
    }
  }

  /** The click on the survey link (by its token): recorded, then on to the survey. */
  async track(token: string) {
    try {
      await this.access.byToken(token, async (t, inv) => {
        const now = new Date();
        await t.patchInvitation(inv.id, {
          clickedAt: inv.clickedAt ?? now,
          openedAt: inv.openedAt ?? now,
        });
      });
    } catch {
      // Tracking never fails the respondent.
    }
    return this.links.surveyUrl(token);
  }

  /** Delivery events from the mail provider (W3). */
  async webhook(body: z.infer<typeof WebhookBody>) {
    let applied = 0;
    for (const ev of body.events) {
      const tenantId = await this.engine.invitationTenant(ev.invitationId, { evenClosed: true });
      if (!tenantId) continue;
      if (!(await this.engine.opens(tenantId))) {
        // A closed organisation (single-tenant mode): only an opt-out is kept (a hard bounce or a
        // complaint), so it holds once the organisation opens again; nothing else is recorded.
        if (ev.type === 'delivered' || (ev.type === 'bounce' && ev.bounceType !== 'hard')) continue;
        await this.repo.inTenantForOptOut(tenantId, async (t) => {
          const inv = await t.lockInvitation(ev.invitationId);
          if (!inv) return;
          await this.suppress(t, inv.email, ev.type === 'complaint' ? 'complaint' : 'hard_bounce');
          applied++;
        });
        continue;
      }
      await this.repo.inTenant(tenantId, async (t) => {
        const inv = await t.lockInvitation(ev.invitationId);
        if (!inv) return;
        const now = new Date();
        if (ev.type === 'delivered') {
          await t.patchInvitation(inv.id, { deliveredAt: inv.deliveredAt ?? now });
        } else if (ev.type === 'bounce' && ev.bounceType !== 'hard') {
          await t.patchInvitation(inv.id, {
            bounceType: inv.bounceType ?? 'soft',
            lastError: ev.reason ?? 'soft bounce',
          });
        } else {
          const bounceType = ev.type === 'complaint' ? 'complaint' : 'hard';
          // Already recorded (the provider delivered the event again, or retried the whole batch
          // after a later event failed): nothing is applied twice, so a case that has moved on
          // since (called, given an appointment) is not put back at the front of the queue (I8).
          // A hard bounce after a complaint is skipped too: the address is already suppressed.
          if (inv.bouncedAt && (ev.type === 'bounce' || inv.bounceType === 'complaint')) return;
          await this.suppress(t, inv.email, ev.type === 'complaint' ? 'complaint' : 'hard_bounce');
          await t.patchInvitation(inv.id, {
            status: inv.status === 'completed' ? inv.status : 'bounced',
            bouncedAt: inv.bouncedAt ?? now,
            bounceType,
            lastError: ev.reason ?? null,
          });
          if (ev.type === 'bounce' && inv.caseId && inv.waveId) {
            const w = await t.wave(inv.waveId);
            await this.bounced(t, inv.caseId, !!w?.bouncesToCati);
          }
        }
        applied++;
      });
    }
    return { applied };
  }

  /** A hard bounce: the case is marked, and optionally moved to telephone interviewing. */
  private async bounced(t: CawiTx, caseId: string, toCati: boolean) {
    if (!(await t.markBounced(caseId, toCati))) return;
    await this.cases.events(t, null, [{ caseId, type: 'email_bounced', details: { toCati } }]);
  }

  private async suppress(t: CawiTx, email: string | null, reason: string) {
    if (!email) return;
    await t.suppress(trimLower(email), reason);
  }

  /** What the unsubscribe page shows. */
  async unsubscribeInfo(token: string) {
    return this.access.byLinkId(token, 'unsubscribe', async (t, inv) => {
      const unsubscribed = inv.email ? await t.isSuppressed(inv.email) : false;
      return { email: maskEmail(inv.email), unsubscribed };
    });
  }

  async unsubscribe(token: string) {
    return this.access.byLinkId(token, 'unsubscribe', async (t, inv) => {
      await this.suppress(t, inv.email, 'unsubscribe');
      // Unsubscribing again (a second click, a retried request) records no second event.
      if (inv.caseId && !(await t.hasCaseEvent(inv.caseId, 'unsubscribed')))
        await this.cases.events(t, null, [
          { caseId: inv.caseId, type: 'unsubscribed', details: { invitationId: inv.id } },
        ]);
      return { email: maskEmail(inv.email), unsubscribed: true };
    });
  }
}

function maskEmail(e: string | null) {
  if (!e) return null;
  if (!e.includes('@')) return maskPhone(e);
  const [user = '', domain] = e.split('@');
  return `${user.slice(0, 2)}•••@${domain}`;
}
