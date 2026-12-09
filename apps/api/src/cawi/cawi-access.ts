import { Inject, Injectable } from '@nestjs/common';
import { sha256Hex } from '../common/crypto.js';
import { Engine } from '../db/engine.js';
import type { InterviewRow } from '../interviews/interviews-repo.js';
import { CAWI_REPO, type CawiRepo, type CawiTx, type InvitationView } from './cawi-repo.js';
import { notFound, orNotFound } from '../common/errors.js';
import { CawiLinks, assertLinkOpens, type LinkPurpose } from './cawi-links.js';

type InvitationRow = InvitationView;

/** One transaction per respondent request, opened with the link token or a derived identifier. */
@Injectable()
export class CawiAccess {
  constructor(
    @Inject(CAWI_REPO) private readonly repo: CawiRepo,
    private readonly engine: Engine,
    private readonly links: CawiLinks,
  ) {}

  /**
   * The invitation of an open pixel or unsubscribe link: by its derived identifier (see
   * `derivedId`), or by the survey token itself, as e-mails sent before carry it (their
   * unsubscribe links keep working; the token in them is no more exposed than it already is).
   */
  async byLinkId<T>(
    value: string,
    purpose: LinkPurpose,
    fn: (t: CawiTx, inv: InvitationRow) => Promise<T>,
  ) {
    const id = this.links.fromDerivedId(value, purpose);
    if (!id) return this.byToken(value, fn);
    const tenantId = orNotFound(await this.engine.invitationTenant(id), 'Link not found');
    return this.repo.inTenant(tenantId, async (t) => {
      const inv = orNotFound(await t.lockInvitation(id), 'Link not found');
      return fn(t, inv);
    });
  }

  /** One transaction per respondent request: the token's organisation, then its invitation, locked. */
  async byToken<T>(token: string, fn: (t: CawiTx, inv: InvitationRow) => Promise<T>) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) throw notFound('Link not found');
    return this.repo.ofToken(sha256Hex(token), async (t, found) => {
      if (!found) throw notFound('Link not found');
      // The project comes with the link: the request reads it once (settings, logo, hooks).
      return fn(t, await t.lockLink(found.id));
    });
  }

  /**
   * A respondent's sync or submission: the invitation, its interview (both locked), the
   * project and the device's last acknowledged change, in the transaction's second statement.
   */
  async surveyByToken<T>(
    token: string,
    deviceId: string,
    fn: (t: CawiTx, inv: InvitationRow, row: InterviewRow, lastSeq: number | null) => Promise<T>,
  ) {
    if (!/^[A-Za-z0-9_-]{16,64}$/.test(token)) throw notFound('Link not found');
    return this.repo.ofToken(sha256Hex(token), async (t, found) => {
      if (!found) throw notFound('Link not found');
      const r = await t.lockSurvey(found.id, deviceId);
      if (!r) throw notFound('Survey not started', 'SURVEY_NOT_STARTED');
      if (r.interview.status === 'in_progress') assertLinkOpens(r.inv);
      return fn(t, r.inv, r.interview, r.lastSeq);
    });
  }
}
