import { createHmac } from 'node:crypto';
import { loadConfig, type AppConfig } from '../config.js';
import { decryptField, encryptField, fieldContext, FieldKeys, isSealed } from './crypto.js';

type KeyConfig = Pick<
  AppConfig,
  'ENCRYPTION_KEY' | 'ENCRYPTION_KEY_PREVIOUS' | 'ENCRYPTION_INDEX_KEY'
>;

const byConfig = new WeakMap<object, FieldKeys>();

/** The field encryption keys of a configuration (`FieldKeys`), made once per configuration. */
export function keysOf(config: KeyConfig): FieldKeys {
  let k = byConfig.get(config);
  if (!k) {
    k = new FieldKeys(
      config.ENCRYPTION_KEY,
      config.ENCRYPTION_KEY_PREVIOUS ?? [],
      config.ENCRYPTION_INDEX_KEY,
    );
    byConfig.set(config, k);
  }
  return k;
}

/** The keys of this process's configuration, for code that has no configuration at hand. */
export function appKeys(): FieldKeys {
  return keysOf(loadConfig());
}

/**
 * What each sealed secret is bound to (`fieldContext`): its column, and the organisation (or, for
 * a person's second factor, the person). A value copied to another column or organisation does not
 * open. A webhook's secret and its previous one share a context: rotating copies one to the other.
 */
export const SEALED = {
  totp: (userId: string) => fieldContext('users.totp_secret_enc', userId),
  ssoClientSecret: (tenantId: string) => fieldContext('tenant_sso.client_secret_enc', tenantId),
  webhookSecret: (tenantId: string) => fieldContext('webhook_endpoints.secret', tenantId),
  invitationToken: (tenantId: string) => fieldContext('invitations.token_enc', tenantId),
  shareToken: (tenantId: string) => fieldContext('share_links.token_enc', tenantId),
  /** The answer kept for an Idempotency-Key, for a day (it may hold a secret shown once). */
  idempotentResponse: (tenantId: string) => fieldContext('idempotency_keys.response', tenantId),
  /** The state of a Microsoft sign-in, in a cookie for its few minutes. */
  ssoState: 'sso.state',
};

/**
 * The columns that hold a direct contact (M11): sealed, each with a keyed hash for equality
 * lookups where one is needed. The name is the context a value is sealed with (`fieldContext`),
 * with the organisation.
 */
export type ContactColumn =
  | 'contacts.value'
  | 'frame_units.contacts'
  | 'invitations.email'
  | 'suppressions.email'
  | 'no_contact.value'
  | 'participations.value'
  | 'sample_import_rows.data';

/**
 * Sealing of direct contacts (phones, e-mails, addresses) and the keyed hash that finds them.
 * Rows written before encryption hold plain text: `open` returns it as it is, and the
 * `pii.encrypt` job seals it.
 */
export const contactSeal = {
  seal(column: ContactColumn, tenantId: string, plain: string, keys = appKeys()): string {
    return encryptField(plain, keys, fieldContext(column, tenantId));
  },

  sealOrNull(
    column: ContactColumn,
    tenantId: string,
    plain: string | null | undefined,
    keys = appKeys(),
  ): string | null {
    return plain === null || plain === undefined ? null : this.seal(column, tenantId, plain, keys);
  },

  /** The plain value, sealed or (from before encryption) not. */
  open(column: ContactColumn, tenantId: string, stored: string, keys = appKeys()): string {
    return isSealed(stored) ? decryptField(stored, keys, fieldContext(column, tenantId)) : stored;
  },

  openOrNull(
    column: ContactColumn,
    tenantId: string,
    stored: string | null | undefined,
    keys = appKeys(),
  ): string | null {
    return stored === null || stored === undefined
      ? null
      : this.open(column, tenantId, stored, keys);
  },

  /**
   * A JSON list sealed whole (`frame_units.contacts`); an empty one stays '[]', so the database
   * can still tell a unit without contacts.
   */
  sealList(column: ContactColumn, tenantId: string, list: unknown, keys = appKeys()): string {
    return Array.isArray(list) && list.length
      ? this.seal(column, tenantId, JSON.stringify(list), keys)
      : '[]';
  },

  /** A JSON value sealed whole (`sealList`), or plain JSON from before encryption. */
  openJson<T>(column: ContactColumn, tenantId: string, stored: string, keys = appKeys()): T {
    return JSON.parse(this.open(column, tenantId, stored, keys)) as T;
  },

  /**
   * The keyed hash of a phone, e-mail or address, for equality lookups (the same in every
   * organisation, so an opt-out by number finds every organisation that wrote to it). Trimmed
   * and in lower case: comparisons in the database ignored case.
   */
  hash(value: string, keys = appKeys()): string {
    return createHmac('sha256', keys.derive('wansurvey-contact-index'))
      .update(value.trim().toLowerCase())
      .digest('base64url');
  },

  hashOrNull(value: string | null | undefined, keys = appKeys()): string | null {
    return value === null || value === undefined ? null : this.hash(value, keys);
  },
};

/**
 * The name of a value (an e-mail address) in rate-limit counters, which live in Redis: a keyed
 * hash of its own (not the contact index's), trimmed and in lower case, so the counters never
 * hold the value and cannot be matched to the database's lookup hashes.
 */
export function limitKey(value: string, keys = appKeys()): string {
  return createHmac('sha256', keys.derive('wansurvey-limit-key'))
    .update(value.trim().toLowerCase())
    .digest('base64url');
}
