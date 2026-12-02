import { createCipheriv, randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { PiiCipher } from '../src/cases/pii.js';
import {
  decryptField,
  encryptField,
  fieldContext,
  FieldKeys,
  isCurrent,
  isSealed,
  resealField,
} from '../src/common/crypto.js';
import { contactSeal, keysOf } from '../src/common/keys.js';
import { loadConfig } from '../src/config.js';

const OLD = randomBytes(32).toString('base64');
const NEW = randomBytes(32).toString('base64');

/** A value as the former format sealed it: "v1.<iv>.<tag>.<ciphertext>", no key id, no context. */
function v1(plain: string, keyB64: string, tagLength = 16): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', Buffer.from(keyB64, 'base64'), iv, {
    authTagLength: tagLength,
  });
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return ['v1', iv, c.getAuthTag(), ct]
    .map((x) => (typeof x === 'string' ? x : x.toString('base64url')))
    .join('.');
}

describe('field encryption', () => {
  it('seals in the v2 format with the key id, and opens with the same context', () => {
    const keys = new FieldKeys(NEW);
    const enc = encryptField('+51987654321', keys, 'contacts.value@t1');
    expect(enc).toMatch(/^v2\.[A-Za-z0-9_-]{8}\./);
    expect(enc.split('.')[1]).toBe(keys.current.id);
    expect(isSealed(enc)).toBe(true);
    expect(isCurrent(enc, keys)).toBe(true);
    expect(decryptField(enc, keys, 'contacts.value@t1')).toBe('+51987654321');
    // Each seal has its own IV.
    expect(encryptField('+51987654321', keys, 'x')).not.toBe(
      encryptField('+51987654321', keys, 'x'),
    );
  });

  it('refuses a value moved to another column or organisation (AAD)', () => {
    const enc = encryptField('ana@example.org', NEW, fieldContext('contacts.value', 'T1'));
    expect(decryptField(enc, NEW, fieldContext('contacts.value', 't1'))).toBe('ana@example.org');
    expect(() => decryptField(enc, NEW, fieldContext('contacts.value', 't2'))).toThrow();
    expect(() => decryptField(enc, NEW, fieldContext('invitations.email', 't1'))).toThrow();
    expect(() => decryptField(enc, NEW)).toThrow();
  });

  it('refuses a key id or header that was changed (it is authenticated too)', () => {
    const keys = new FieldKeys(NEW, [OLD]);
    const enc = encryptField('x', keys, 'c');
    const other = new FieldKeys(OLD).current.id;
    const parts = enc.split('.');
    parts[1] = other;
    expect(() => decryptField(parts.join('.'), keys, 'c')).toThrow();
  });

  it('accepts only a 16-byte tag', () => {
    const enc = encryptField('secret', NEW, 'c');
    const parts = enc.split('.');
    // A tag cut to 12 bytes (GCM would accept a short tag if it were not fixed).
    parts[3] = Buffer.from(parts[3]!, 'base64url').subarray(0, 12).toString('base64url');
    expect(() => decryptField(parts.join('.'), NEW, 'c')).toThrow('Unsupported ciphertext');
    // The former format too.
    expect(() => decryptField(v1('secret', NEW, 12), NEW)).toThrow('Unsupported ciphertext');
    expect(() => decryptField(v1('secret', NEW, 4), NEW)).toThrow('Unsupported ciphertext');
  });

  it('still opens values in the former format (v1), with any context', () => {
    const old = v1('JBSWY3DPEHPK3PXP', NEW);
    expect(isSealed(old)).toBe(true);
    expect(isCurrent(old, NEW)).toBe(false);
    expect(decryptField(old, NEW)).toBe('JBSWY3DPEHPK3PXP');
    expect(decryptField(old, NEW, 'users.totp_secret_enc@u1')).toBe('JBSWY3DPEHPK3PXP');
    // And moves it to v2, bound to its context.
    const again = resealField(old, NEW, 'users.totp_secret_enc@u1');
    expect(isCurrent(again, NEW)).toBe(true);
    expect(decryptField(again, NEW, 'users.totp_secret_enc@u1')).toBe('JBSWY3DPEHPK3PXP');
  });

  it('rotates: the previous key opens old values, the current one seals', () => {
    const before = new FieldKeys(OLD);
    const sealedOld = encryptField('+51911111111', before, 'c');
    const legacy = v1('+51922222222', OLD);
    const after = new FieldKeys(NEW, [OLD], OLD);
    expect(decryptField(sealedOld, after, 'c')).toBe('+51911111111');
    expect(decryptField(legacy, after)).toBe('+51922222222');
    expect(isCurrent(sealedOld, after)).toBe(false);
    const moved = resealField(sealedOld, after, 'c');
    expect(isCurrent(moved, after)).toBe(true);
    // Once the previous key is removed, the moved value still opens; the old one says why not.
    const done = new FieldKeys(NEW, [], OLD);
    expect(decryptField(moved, done, 'c')).toBe('+51911111111');
    expect(() => decryptField(sealedOld, done, 'c')).toThrow(/ENCRYPTION_KEY_PREVIOUS/);
    expect(() => decryptField(legacy, done)).toThrow();
  });

  it('keeps the keyed hashes and derived keys across a rotation (index root)', () => {
    const before = new FieldKeys(OLD);
    const after = new FieldKeys(NEW, [OLD], OLD);
    // PAPI page codes, link signatures and the search index stay the same.
    for (const info of ['wansurvey-papi-code', 'wansurvey-cawi-pixel', 'wansurvey-pii-index'])
      expect(after.derive(info).equals(before.derive(info))).toBe(true);
    expect(new PiiCipher(after).token('lopez')).toBe(new PiiCipher(before).token('lopez'));
    expect(contactSeal.hash('Ana@Example.org ', after)).toBe(
      contactSeal.hash('ana@example.org', before),
    );
    // Without an index root the encryption key is the root: a rotation would change them.
    expect(
      new FieldKeys(NEW).derive('wansurvey-papi-code').equals(before.derive('wansurvey-papi-code')),
    ).toBe(false);
  });

  it('matches the former HKDF derivation from ENCRYPTION_KEY (codes already printed)', async () => {
    const { hkdfSync } = await import('node:crypto');
    const former = Buffer.from(
      hkdfSync('sha256', Buffer.from(OLD, 'base64'), Buffer.alloc(0), 'wansurvey-papi-code', 32),
    );
    expect(FieldKeys.of(OLD).derive('wansurvey-papi-code').equals(former)).toBe(true);
  });

  it('reads contacts sealed or still plain', () => {
    const keys = new FieldKeys(NEW);
    const sealed = contactSeal.seal('contacts.value', 'T1', '+51987654321', keys);
    expect(contactSeal.open('contacts.value', 't1', sealed, keys)).toBe('+51987654321');
    expect(contactSeal.open('contacts.value', 't1', '+51987654321', keys)).toBe('+51987654321');
    expect(() => contactSeal.open('no_contact.value', 't1', sealed, keys)).toThrow();
    expect(contactSeal.sealList('frame_units.contacts', 't1', [], keys)).toBe('[]');
    const list = [{ type: 'email', value: 'a@b.pe', label: null }];
    const s = contactSeal.sealList('frame_units.contacts', 't1', list, keys);
    expect(contactSeal.openJson('frame_units.contacts', 't1', s, keys)).toEqual(list);
    expect(contactSeal.openJson('frame_units.contacts', 't1', JSON.stringify(list), keys)).toEqual(
      list,
    );
  });

  it('takes its keys from the configuration', () => {
    const k = keysOf(loadConfig());
    expect(k.current.key.length).toBe(32);
    expect(keysOf(loadConfig())).toBe(k);
  });
});

describe('key settings', () => {
  const base = {
    NODE_ENV: 'test',
    DATABASE_URL: 'mssql://u:p@localhost:1433/db',
    ENCRYPTION_KEY: NEW,
    LOCAL_LOGIN_ENABLED: 'true',
  };

  it('takes a list of previous keys and an index key', () => {
    const c = loadConfig({
      ...base,
      ENCRYPTION_KEY_PREVIOUS: `${OLD}, ${NEW}`,
      ENCRYPTION_INDEX_KEY: OLD,
    });
    expect(c.ENCRYPTION_KEY_PREVIOUS).toEqual([OLD, NEW]);
    const k = keysOf(c);
    // The current key is not kept twice.
    expect(k.previous.map((p) => p.id)).toEqual([new FieldKeys(OLD).current.id]);
    expect(
      k.derive('wansurvey-papi-code').equals(FieldKeys.of(OLD).derive('wansurvey-papi-code')),
    ).toBe(true);
    expect(loadConfig({ ...base, ENCRYPTION_KEY_PREVIOUS: '' }).ENCRYPTION_KEY_PREVIOUS).toEqual(
      [],
    );
  });

  it('refuses keys that are not 32 bytes, with how to make one', () => {
    expect(() => loadConfig({ ...base, ENCRYPTION_KEY_PREVIOUS: `${OLD},short` })).toThrow(
      /ENCRYPTION_KEY_PREVIOUS: key 2: Must be 32 random bytes.*openssl rand -base64 32/,
    );
    expect(() => loadConfig({ ...base, ENCRYPTION_INDEX_KEY: 'abc' })).toThrow(
      /ENCRYPTION_INDEX_KEY: Must be 32 random bytes/,
    );
  });
});
