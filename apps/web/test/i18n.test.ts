import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { rendererResources } from '@wansurvey/renderer';
import i18next from 'i18next';
import { describe, expect, it } from 'vitest';
import { registerSamplingText } from '../src/cases/sampling-i18n.js';
import { catalogue } from '../src/i18n-catalogue.js';
import { FEEDBACK_TEXT } from '../src/feedback/FeedbackPage.js';
import { TEXT } from '../src/respondent/text.js';

const ROOT = resolve(process.cwd(), '../..');

/** The source files under a folder of the repository (tests left out). */
function sources(dir: string): string[] {
  const walk = (d: string): string[] =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory()
        ? walk(join(d, e.name))
        : /\.tsx?$/.test(e.name) && !/\.(test|spec)\./.test(e.name)
          ? [join(d, e.name)]
          : [],
    );
  return walk(join(ROOT, dir));
}

/** A file without its comments (their examples are illustrative). */
const code = (f: string) =>
  readFileSync(f, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');

/** The value at a dotted path. */
const at = (o: unknown, k: string) =>
  k.split('.').reduce<unknown>((x, p) => (x as Record<string, unknown> | undefined)?.[p], o);

/**
 * API error codes no screen of the web app shows, so they need no words (docs/i18n.md):
 * the integration API's (API keys), callbacks of outside services, and the background upload
 * of recordings, which retries on its own.
 */
const NEVER_ON_SCREEN: Record<string, string> = {
  BAD_CURSOR: 'integration API (API keys)',
  INVALID_API_KEY: 'integration API (API keys)',
  MISSING_SCOPE: 'integration API (API keys)',
  PROJECT_KEY: 'integration API (API keys)',
  RATE_LIMITED: 'integration API (API keys)',
  BAD_SECRET: 'the SMS provider’s delivery callback',
  UNSUPPORTED_ENCODING: 'transport: the web never compresses what it sends',
  INVALID_BODY: 'transport: the web always sends well-formed JSON',
  IDEMPOTENCY_KEY_INVALID: 'transport: the web sends a UUID as Idempotency-Key',
  IDEMPOTENCY_KEY_REUSED: 'transport: the web makes a new Idempotency-Key for each action',
  BAD_HASH: 'background upload of recordings',
  BAD_HEADERS: 'background upload of recordings',
  BAD_RANGE: 'background upload of recordings',
  BAD_SEGMENT: 'background upload of recordings',
  BAD_SIZE: 'background upload of recordings',
  BAD_TYPE: 'background upload of recordings',
  SEGMENT_EXISTS: 'background upload of recordings',
  INTERVIEW_DECIDED: 'background upload of recordings',
  TOO_MANY_STREAMS: 'the live dashboard’s stream: EventSource reads no body, and tries again later',
  NO_CONTACT: 'a case refused in a download: device.refused words',
  ON_THE_PHONE: 'a case refused in a download: device.refused words',
};

/** Every leaf key of a catalogue, as dotted paths. */
function keys(o: unknown, prefix = ''): string[] {
  if (typeof o !== 'object' || o === null) return [prefix];
  return Object.entries(o).flatMap(([k, v]) => keys(v, prefix ? `${prefix}.${k}` : k));
}

/** Keys in one catalogue and not the other, both ways. */
function difference(a: unknown, b: unknown) {
  const ka = new Set(keys(a));
  const kb = new Set(keys(b));
  return {
    onlyEnglish: [...ka].filter((k) => !kb.has(k)),
    onlySpanish: [...kb].filter((k) => !ka.has(k)),
  };
}

const NONE = { onlyEnglish: [], onlySpanish: [] };

/**
 * The whole staff catalogue, as the app has it once loaded. Added here on purpose: initialising
 * i18next again (as these tests once did) empties it, and the checks then compared two empty
 * catalogues.
 */
function app(lng: 'en' | 'es') {
  i18next.addResourceBundle(lng, 'app', catalogue[lng], true, true);
  registerSamplingText();
  return i18next.getResourceBundle(lng, 'app') as Record<string, unknown>;
}

describe('interface catalogues', () => {
  it('the catalogue is the whole one', () => {
    // The words of each module are there (a few thousand), not only the sampling selector's.
    expect(keys(app('en')).length).toBeGreaterThan(3000);
    expect(Object.keys(app('es'))).toEqual(expect.arrayContaining(['admin', 'cases', 'designer']));
  });

  it('English and Spanish have the same keys, plural forms included', () => {
    expect(difference(app('en'), app('es'))).toEqual(NONE);
    expect(difference(rendererResources.en.renderer, rendererResources.es.renderer)).toEqual(NONE);
    expect(difference(TEXT.en, TEXT.es)).toEqual(NONE);
    expect(difference(FEEDBACK_TEXT.en, FEEDBACK_TEXT.es)).toEqual(NONE);
  });

  it('no translation is left empty', () => {
    for (const lng of ['en', 'es'] as const) {
      const bundle = app(lng);
      const empty = keys(bundle).filter((k) => {
        const v = k
          .split('.')
          .reduce<unknown>((o, p) => (o as Record<string, unknown>)?.[p], bundle);
        return typeof v === 'string' && v.trim() === '';
      });
      expect(empty, lng).toEqual([]);
    }
  });

  it('a placeholder used in English is used in Spanish too', () => {
    const en = app('en');
    const es = app('es');
    const at = (o: Record<string, unknown>, k: string) =>
      k.split('.').reduce<unknown>((x, p) => (x as Record<string, unknown>)?.[p], o);
    const vars = (s: unknown) =>
      typeof s === 'string' ? [...s.matchAll(/\{\{\s*([\w.]+)/g)].map((m) => m[1]).sort() : [];
    const mismatched = keys(en).filter(
      (k) => JSON.stringify(vars(at(en, k))) !== JSON.stringify(vars(at(es, k))),
    );
    expect(mismatched).toEqual([]);
  });

  it('every key the code names is in the catalogue', () => {
    // `t('a.b')` and a note's `{ key: 'a.b' }`: a key missing from the catalogue shows as itself.
    const named = (dir: string) =>
      sources(dir).flatMap((f) =>
        [...code(f).matchAll(/(?:\bt\(\s*|\bkey: )'([a-zA-Z][\w-]*(?:\.[\w-]+)+)'/g)].map((m) => ({
          file: relative(ROOT, f),
          key: m[1]!,
        })),
      );
    const missing = (bundle: Record<string, unknown>, dir: string) =>
      named(dir)
        .filter(
          ({ key }) => !['', '_one', '_other'].some((s) => typeof at(bundle, key + s) === 'string'),
        )
        .map(({ file, key }) => `${file}: ${key}`);
    expect(missing(app('en'), 'apps/web/src')).toEqual([]);
    expect(missing(rendererResources.en.renderer, 'packages/renderer/src')).toEqual([]);
  });

  it('every error code of the API has its words', () => {
    // `localiseError` writes `apiError.<code>`; without it the server's English text shows.
    const codes = new Set(
      sources('apps/api/src').flatMap((f) =>
        [...code(f).matchAll(/\bcode: '([A-Z][A-Z0-9_]+)'|new UnsafeUrlError\('([A-Z_]+)'/g)].map(
          (m) => (m[1] ?? m[2])!,
        ),
      ),
    );
    expect(codes.size).toBeGreaterThan(100);
    const words = (lng: 'en' | 'es') => (app(lng).apiError ?? {}) as Record<string, unknown>;
    for (const lng of ['en', 'es'] as const) {
      const without = [...codes].filter((c) => !(c in words(lng)) && !(c in NEVER_ON_SCREEN));
      expect(without, lng).toEqual([]);
    }
    // An HTTP error thrown with bare text, or none, has no code: the screen shows its English.
    const bare = sources('apps/api/src').flatMap((f) =>
      [...code(f).matchAll(/new \w+Exception\(\s*(?:\)|['`"])/g)].map(
        (m) => `${relative(ROOT, f)}: ${m[0]}`,
      ),
    );
    expect(bare).toEqual([]);
    // An entry of the list that the API no longer sends goes too.
    expect(Object.keys(NEVER_ON_SCREEN).filter((c) => !codes.has(c))).toEqual([]);
  });
});
