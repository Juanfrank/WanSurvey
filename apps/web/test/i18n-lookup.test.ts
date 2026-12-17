import {
  API_KEY_SCOPES,
  APP_LOGO_PLACES,
  CALL_OUTCOMES,
  INSTALLATION_GROUPS,
  INSTALLATION_KEYS,
  LAWFUL_BASES,
  MODES,
  QUESTION_TYPES,
  ROLES,
  SPECIAL_KINDS,
} from '@wansurvey/schema';
import {
  NONPROBABILITY_METHODS,
  PROBABILITY_METHODS,
  SPECIAL_METHODS,
} from '@wansurvey/schema/sampling';
import { FEEDBACK_ITEM_TYPES } from '@wansurvey/schema/feedback';
import { rendererResources } from '@wansurvey/renderer';
import i18next from 'i18next';
import { beforeAll, describe, expect, it } from 'vitest';
import { AUDIT_ACTIONS } from '../src/admin/audit-actions.js';
import { PERMISSION_AREAS } from '../src/admin/permissions.js';
import { scopeKey } from '../src/admin/ApiKeysPage.js';
import { WEBHOOK_EVENTS } from '../src/admin/WebhooksPage.js';
import { WAVE_CHANNELS } from '../src/cawi/CawiTab.js';
import { registerSamplingText } from '../src/cases/sampling-i18n.js';
import { catalogue } from '../src/i18n-catalogue.js';

/**
 * Words are looked up by a dotted path, and i18next reads two characters of it as its own: `.`
 * goes one level down and `:` separates a namespace. A key holding either (`cases:read`,
 * `interview.submitted`) is never found that way: the screen shows a piece of the key instead
 * (the API keys page showed «read» for every scope). These tests look every word up as the
 * app does, so such a key, or a value of the app that has no word, fails here.
 */
const LANGS = ['en', 'es'] as const;

beforeAll(() => {
  for (const lng of LANGS) {
    i18next.addResourceBundle(lng, 'app', catalogue[lng], true, true);
    i18next.addResourceBundle(lng, 'renderer', rendererResources[lng].renderer, true, true);
  }
  registerSamplingText();
});

/** Every leaf of a catalogue, as the path the app would ask for. */
function leaves(o: unknown, prefix = ''): string[] {
  if (typeof o !== 'object' || o === null) return [prefix];
  return Object.entries(o).flatMap(([k, v]) => leaves(v, prefix ? `${prefix}.${k}` : k));
}

/** The paths of a language and namespace that i18next does not find where they are. */
function unreachable(lng: (typeof LANGS)[number], ns: 'app' | 'renderer') {
  const bundle = i18next.getResourceBundle(lng, ns) as Record<string, unknown>;
  return leaves(bundle).filter((path) => !i18next.exists(path, { lng, ns }));
}

describe('every word is found by its path', () => {
  it.each(LANGS.flatMap((lng) => (['app', 'renderer'] as const).map((ns) => [lng, ns] as const)))(
    '%s, %s: no key is out of reach (no ":" or "." inside a key)',
    (lng, ns) => {
      // Not an empty catalogue checked by mistake.
      expect(leaves(i18next.getResourceBundle(lng, ns)).length).toBeGreaterThan(50);
      expect(unreachable(lng, ns)).toEqual([]);
    },
  );
});

/** A family of words looked up as `${prefix}.${value}` for every value the app can have. */
const FAMILIES: { prefix: string; values: readonly string[]; key?: (v: string) => string }[] = [
  { prefix: 'admin.apiKeysPage.scopeNames', values: API_KEY_SCOPES, key: scopeKey },
  { prefix: 'admin.apiKeysPage.scopeShort', values: API_KEY_SCOPES, key: scopeKey },
  { prefix: 'admin.webhooksPage.events', values: WEBHOOK_EVENTS },
  { prefix: 'admin.log.actions', values: AUDIT_ACTIONS },
  { prefix: 'admin.installationPage.groups', values: INSTALLATION_GROUPS },
  {
    prefix: 'admin.installationPage.fields',
    values: INSTALLATION_KEYS,
    key: (k) => `${k}.label`,
  },
  {
    prefix: 'admin.installationPage.fields',
    values: INSTALLATION_KEYS,
    key: (k) => `${k}.hint`,
  },
  { prefix: 'admin.permAreas', values: PERMISSION_AREAS.map((a) => a.area) },
  { prefix: 'admin.org.appearance.appLogos', values: APP_LOGO_PLACES },
  { prefix: 'team.roleNames', values: ROLES },
  { prefix: 'analysis.modes', values: MODES },
  { prefix: 'designer.modeNames', values: MODES },
  { prefix: 'designer.type', values: QUESTION_TYPES },
  { prefix: 'designer.settings.special', values: SPECIAL_KINDS },
  { prefix: 'cati.outcomes', values: CALL_OUTCOMES },
  { prefix: 'feedback.design.types', values: FEEDBACK_ITEM_TYPES },
  { prefix: 'cawi.links.channels', values: WAVE_CHANNELS },
  { prefix: 'cawi.settings.bases', values: LAWFUL_BASES },
  {
    prefix: 'cases.sampling.methods',
    values: [...PROBABILITY_METHODS, ...NONPROBABILITY_METHODS, ...SPECIAL_METHODS],
  },
];

describe('every value the app shows by name has its words', () => {
  it.each(FAMILIES.flatMap((f) => LANGS.map((lng) => [f.prefix, lng, f] as const)))(
    '%s (%s)',
    (_prefix, lng, f) => {
      const missing = f.values.filter(
        (v) => !i18next.exists(`${f.prefix}.${f.key ? f.key(v) : v}`, { lng, ns: 'app' }),
      );
      expect(missing).toEqual([]);
    },
  );
});
