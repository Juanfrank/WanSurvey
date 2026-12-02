import { createHmac } from 'node:crypto';
import { decryptField, encryptField, FieldKeys } from '../common/crypto.js';

/**
 * What the sealed personal fields are bound to (`fieldContext`). The same for a case, a frame unit
 * and a web interview's copy: the database copies them from one to the other as they are.
 */
export const SAMPLE_PII_CONTEXT = 'sample_pii';

/** Case row columns that hold the sample. */
export interface SampleColumns {
  sample: unknown;
  samplePii?: string | null;
}

/** Words of a value as the search index keeps them: lower case, accents folded. */
export function words(value: unknown): string[] {
  if (value === null || value === undefined) return [];
  return String(value)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}@.+-]+/u)
    .filter((w) => w.length > 0)
    .slice(0, 50);
}

/**
 * Field-level encryption of personal sample fields (H1). Personal fields (`sample_fields.pii`)
 * are kept out of `cases.sample` in `sample_pii`, one AES-256-GCM sealed JSON object per case,
 * with a keyed hash of each word in `sample_pii_index` so people allowed to see personal data
 * can still find a case by name. Values written before encryption (plain in `sample`) are
 * still read, and moved by the `pii.encrypt` job. The index key comes from the index root, which
 * stays the same when the encryption key rotates (`FieldKeys`).
 */
export class PiiCipher {
  private readonly indexKey: Buffer;
  readonly keys: FieldKeys;

  constructor(keys: FieldKeys | string) {
    this.keys = typeof keys === 'string' ? FieldKeys.of(keys) : keys;
    this.indexKey = this.keys.derive('wansurvey-pii-index');
  }

  /** Keyed hash of one search word. */
  token(word: string): string {
    return createHmac('sha256', this.indexKey).update(word).digest('base64url').slice(0, 22);
  }

  /** Splits a sample into the plain part and the sealed personal part. */
  seal(
    sample: Record<string, unknown>,
    pii: Set<string>,
  ): {
    sample: Record<string, unknown>;
    samplePii: string | null;
    samplePiiIndex: string[] | null;
  } {
    const plain: Record<string, unknown> = {};
    const personal: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(sample)) {
      if (pii.has(k)) {
        if (v !== null && v !== undefined && v !== '') personal[k] = v;
      } else plain[k] = v;
    }
    if (!Object.keys(personal).length)
      return { sample: plain, samplePii: null, samplePiiIndex: null };
    const index = [...new Set(Object.values(personal).flatMap(words))].map((w) => this.token(w));
    return {
      sample: plain,
      samplePii: this.sealJson(personal),
      samplePiiIndex: index,
    };
  }

  /** Personal fields sealed whole, as `sample_pii` (and a web interview's `casePii`) keep them. */
  sealJson(personal: Record<string, unknown>): string {
    return encryptField(JSON.stringify(personal), this.keys, SAMPLE_PII_CONTEXT);
  }

  /** The personal fields of a case. */
  open(samplePii: string | null | undefined): Record<string, unknown> {
    if (!samplePii) return {};
    return JSON.parse(decryptField(samplePii, this.keys, SAMPLE_PII_CONTEXT)) as Record<
      string,
      unknown
    >;
  }

  /** The whole sample of a case: plain fields and personal ones. */
  read(row: SampleColumns): Record<string, unknown> {
    return { ...((row.sample ?? {}) as Record<string, unknown>), ...this.open(row.samplePii) };
  }
}
