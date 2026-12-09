import { ConflictException, GoneException, Inject, Injectable } from '@nestjs/common';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { encryptField, randomToken, sha256Hex } from '../common/crypto.js';
import { SEALED, keysOf } from '../common/keys.js';
import { CONFIG, type AppConfig } from '../config.js';

/** What a derived identifier is for (each has its own key, so one cannot stand for the other). */
export type LinkPurpose = 'open' | 'unsubscribe';
/** 32 hex digits of the invitation id, then 22 characters of its keyed hash. */
const DERIVED_ID = /^([0-9a-f]{32})([A-Za-z0-9_-]{22})$/;

/** A survey of a draft project: it opens once the project does (409, ADR 0003). */
export const surveyNotOpen = () =>
  new ConflictException({ code: 'PROJECT_NOT_OPEN', message: 'This survey is not open yet' });

/** A personal link withdrawn by the project, or past its end date, no longer opens the survey. */
export function assertLinkOpens(inv: {
  revokedAt: Date | null;
  expiresAt: Date | null;
  projectClosed?: boolean;
  projectDraft?: boolean;
}) {
  // The project was closed: fieldwork is over, no answer is taken any more.
  if (inv.projectClosed)
    throw new GoneException({ code: 'PROJECT_CLOSED', message: 'This survey is closed' });
  // The project is still being set up: no answer is taken yet (ADR 0003).
  if (inv.projectDraft) throw surveyNotOpen();
  if (inv.revokedAt)
    throw new GoneException({ code: 'LINK_REVOKED', message: 'This link was withdrawn' });
  if (inv.expiresAt && inv.expiresAt.getTime() <= Date.now())
    throw new GoneException({ code: 'LINK_EXPIRED', message: 'This link has expired' });
}

/** Survey, click, open-pixel and unsubscribe addresses, and the keyed identifiers some of them carry. */
@Injectable()
export class CawiLinks {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  get webBase() {
    return this.config.PUBLIC_SURVEY_URL ?? this.config.PUBLIC_URL;
  }
  surveyUrl(token: string) {
    return `${this.webBase}/s/${token}`;
  }
  clickUrl(token: string) {
    return `${this.config.PUBLIC_URL}/api/v1/t/c/${token}`;
  }
  pixelUrl(invitationId: string) {
    return `${this.config.PUBLIC_URL}/api/v1/t/o/${this.derivedId(invitationId, 'open')}.gif`;
  }
  unsubscribeUrl(invitationId: string) {
    return `${this.webBase}/u/${this.derivedId(invitationId, 'unsubscribe')}`;
  }

  /**
   * The open pixel and the unsubscribe link do not carry the survey token: mail proxies, image
   * caches and link scanners fetch and log them, and the token opens the respondent's answers.
   * They carry the invitation's id with a keyed hash of it (a key per purpose, derived from
   * the index root with HKDF, as the search index of personal data is), which the server can
   * check and nobody else can make; it records an open or an opt-out, and opens nothing.
   */
  derivedId(invitationId: string, purpose: LinkPurpose) {
    const hex = invitationId.replace(/-/g, '').toLowerCase();
    return hex + this.linkMac(hex, purpose);
  }

  private linkMac(hex: string, purpose: LinkPurpose) {
    const key = (this.linkKeys[purpose] ??= Buffer.from(
      // From the index root: links already sent keep working when the encryption key rotates.
      keysOf(this.config).derive(`wansurvey-cawi-${purpose}`),
    ));
    return createHmac('sha256', key).update(hex).digest('base64url').slice(0, 22);
  }
  private readonly linkKeys: Partial<Record<LinkPurpose, Buffer>> = {};

  /** The invitation id a derived identifier stands for; null when it is not one, or forged. */
  fromDerivedId(value: string, purpose: LinkPurpose): string | null {
    const [, h, mac] = DERIVED_ID.exec(value) ?? [];
    if (!h || !mac) return null;
    const expected = Buffer.from(this.linkMac(h, purpose));
    const given = Buffer.from(mac);
    if (!timingSafeEqual(expected, given)) return null;
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }

  /** A new link token: the raw value goes in the link only (W1). */
  newToken(t: { handle(): { tenantId: string } }) {
    const token = randomToken(24);
    return {
      token,
      tokenHash: sha256Hex(token),
      tokenEnc: encryptField(
        token,
        keysOf(this.config),
        SEALED.invitationToken(t.handle().tenantId),
      ),
    };
  }
}
