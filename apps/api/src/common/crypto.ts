import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

// ---------------------------------------------------------------------------
// Field-level encryption (AES-256-GCM)
//
// Current format: "v2.<key id>.<iv>.<tag>.<ciphertext>" in base64url, with a 12-byte IV, a
// 16-byte tag (fixed, and checked on decrypt) and additional authenticated data that binds the
// value to where it is kept (`fieldContext`: the column and, where known, the organisation), so
// a value copied to another column or organisation does not open. The key id says which key
// sealed it, so the key can rotate: ENCRYPTION_KEY seals, ENCRYPTION_KEY_PREVIOUS still opens.
//
// Former format: "v1.<iv>.<tag>.<ciphertext>", without key id or context. Still read (with the
// current key, then the previous ones) until the `crypto.rekey` job moves it to v2.
// ---------------------------------------------------------------------------

const IV_BYTES = 12;
const TAG_BYTES = 16;
const B64URL = '[A-Za-z0-9_-]';
const V1 = new RegExp(`^v1\\.${B64URL}{16}\\.${B64URL}{22}\\.${B64URL}*$`);
const V2 = new RegExp(`^v2\\.${B64URL}{8}\\.${B64URL}{16}\\.${B64URL}{22}\\.${B64URL}*$`);

/** One key of field encryption and its id (a keyed hash of a fixed text: it reveals nothing). */
export interface FieldKey {
  id: string;
  key: Buffer;
}

function fieldKey(b64: string): FieldKey {
  const key = Buffer.from(b64.trim(), 'base64');
  if (key.length !== 32) throw new Error('A field encryption key is 32 bytes in base64');
  const id = createHmac('sha256', key).update('wansurvey-key-id').digest('base64url').slice(0, 8);
  return { id, key };
}

/**
 * The keys of field encryption: the current one (ENCRYPTION_KEY), which seals; the previous ones
 * (ENCRYPTION_KEY_PREVIOUS), which only open; and the root of the keyed hashes (search and lookup
 * indexes, PAPI page codes, the signed ids of e-mail links): ENCRYPTION_INDEX_KEY or, without
 * it, ENCRYPTION_KEY. The root must not change when the encryption key rotates: printed forms,
 * links already sent and every lookup index depend on it (docs/operations.md, key rotation).
 */
export class FieldKeys {
  readonly current: FieldKey;
  readonly previous: readonly FieldKey[];
  private readonly root: Buffer;
  private readonly derived = new Map<string, Buffer>();
  private static readonly single = new Map<string, FieldKeys>();

  constructor(current: string, previous: readonly string[] = [], index?: string) {
    this.current = fieldKey(current);
    this.previous = previous.map(fieldKey).filter((k) => k.id !== this.current.id);
    this.root = Buffer.from((index ?? current).trim(), 'base64');
    if (this.root.length !== 32) throw new Error('The index key is 32 bytes in base64');
  }

  /** One key alone: no previous ones, and it is its own index root. */
  static of(keyB64: string): FieldKeys {
    let k = FieldKeys.single.get(keyB64);
    if (!k) FieldKeys.single.set(keyB64, (k = new FieldKeys(keyB64)));
    return k;
  }

  /** The key with this id, current or previous. */
  byId(id: string): FieldKey | undefined {
    return this.all().find((k) => k.id === id);
  }

  /** Every key that opens, the current one first. */
  all(): FieldKey[] {
    return [this.current, ...this.previous];
  }

  /**
   * A key for one purpose: HKDF-SHA256 of the index root, empty salt, `info` as the label. It
   * stays the same when the encryption key rotates.
   */
  derive(info: string): Buffer {
    let k = this.derived.get(info);
    if (!k) {
      k = Buffer.from(hkdfSync('sha256', this.root, Buffer.alloc(0), info, 32));
      this.derived.set(info, k);
    }
    return k;
  }
}

const keysOf = (keys: FieldKeys | string) => (typeof keys === 'string' ? FieldKeys.of(keys) : keys);

/** What a sealed value is bound to: a column (`table.column`) and, where known, the organisation. */
export function fieldContext(column: string, tenantId?: string | null): string {
  return tenantId ? `${column}@${tenantId.toLowerCase()}` : column;
}

const aad = (kid: string, context: string) => Buffer.from(`v2.${kid}|${context}`, 'utf8');

/** Seals a value with the current key, bound to `context` (`fieldContext`). */
export function encryptField(plain: string, keys: FieldKeys | string, context = ''): string {
  const { id, key } = keysOf(keys).current;
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad(id, context));
  const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return [
    'v2',
    id,
    iv.toString('base64url'),
    cipher.getAuthTag().toString('base64url'),
    ct.toString('base64url'),
  ].join('.');
}

function open(key: Buffer, iv: string, tag: string, ct: string, extra: Buffer | null): string {
  const ivBytes = Buffer.from(iv, 'base64url');
  const tagBytes = Buffer.from(tag, 'base64url');
  // A shorter tag would be accepted by GCM and is easier to forge: only the full 16 bytes.
  if (ivBytes.length !== IV_BYTES || tagBytes.length !== TAG_BYTES)
    throw new Error('Unsupported ciphertext');
  const decipher = createDecipheriv('aes-256-gcm', key, ivBytes, { authTagLength: TAG_BYTES });
  if (extra) decipher.setAAD(extra);
  decipher.setAuthTag(tagBytes);
  return Buffer.concat([decipher.update(Buffer.from(ct, 'base64url')), decipher.final()]).toString(
    'utf8',
  );
}

/**
 * Opens a sealed value. A v2 value opens only with the context it was sealed with; a v1 value
 * (from before contexts) opens with any.
 */
export function decryptField(enc: string, keys: FieldKeys | string, context = ''): string {
  const k = keysOf(keys);
  const parts = enc.split('.');
  if (parts[0] === 'v2' && parts.length === 5) {
    const [, kid, iv, tag, ct] = parts as [string, string, string, string, string];
    const key = k.byId(kid);
    if (!key)
      throw new Error(
        `Sealed with a key that is not configured (key id ${kid}): set it in ENCRYPTION_KEY_PREVIOUS`,
      );
    return open(key.key, iv, tag, ct, aad(kid, context));
  }
  if (parts[0] === 'v1' && parts.length === 4) {
    const [, iv, tag, ct] = parts as [string, string, string, string];
    let last: unknown = new Error('Unsupported ciphertext');
    for (const key of k.all()) {
      try {
        return open(key.key, iv, tag, ct, null);
      } catch (e) {
        last = e;
      }
    }
    throw last;
  }
  throw new Error('Unsupported ciphertext');
}

/** Whether a stored value is sealed (either format), as opposed to plain text from before. */
export function isSealed(value: string): boolean {
  return V2.test(value) || V1.test(value);
}

/** Whether a sealed value is in the current format, under the current key. */
export function isCurrent(enc: string, keys: FieldKeys | string): boolean {
  return enc.startsWith(`v2.${keysOf(keys).current.id}.`);
}

/** The value sealed again: current key, current format, bound to `context`. */
export function resealField(enc: string, keys: FieldKeys | string, context = ''): string {
  return encryptField(decryptField(enc, keys, context), keys, context);
}

// ---------------------------------------------------------------------------
// TOTP (RFC 6238, SHA-1, 30 s, 6 digits) — what every authenticator app supports
// ---------------------------------------------------------------------------

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(s: string): Buffer {
  const spaced = s.toUpperCase().replace(/\s/g, '');
  let end = spaced.length;
  while (end > 0 && spaced[end - 1] === '=') end--;
  const clean = spaced.slice(0, end);
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx === -1) throw new Error('Invalid base32');
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function generateTotpSecret(): string {
  return base32Encode(randomBytes(20));
}

export function hotp(secret: Buffer, counter: number, digits = 6): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac('sha1', secret).update(msg).digest();
  const offset = mac.readUInt8(mac.length - 1) & 0x0f;
  const code = (mac.readUInt32BE(offset) & 0x7fffffff) % 10 ** digits;
  return code.toString().padStart(digits, '0');
}

export function totp(secretB32: string, atMs = Date.now(), step = 30): string {
  return hotp(base32Decode(secretB32), Math.floor(atMs / 1000 / step));
}

/** Accepts the current code and one step either side for clock drift. */
export function verifyTotp(
  secretB32: string,
  code: string,
  atMs = Date.now(),
  window = 1,
): boolean {
  return totpStep(secretB32, code, atMs, window) !== null;
}

/** The 30-second step the code belongs to (within the window), or null when it is wrong. */
export function totpStep(
  secretB32: string,
  code: string,
  atMs = Date.now(),
  window = 1,
): number | null {
  if (!/^\d{6}$/.test(code)) return null;
  const secret = base32Decode(secretB32);
  const counter = Math.floor(atMs / 1000 / 30);
  for (let w = -window; w <= window; w++) {
    if (safeEqual(hotp(secret, counter + w), code)) return counter + w;
  }
  return null;
}

export function otpauthUrl(secretB32: string, account: string, issuer = 'WanSurvey'): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
}
