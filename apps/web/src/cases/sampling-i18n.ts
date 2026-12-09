import i18next from 'i18next';
import { samplingEn } from './sampling-i18n.en.js';
import { samplingEs } from './sampling-i18n.es.js';
export * from './sampling-i18n.en.js';
export * from './sampling-i18n.es.js';

/** Adds `cases.sampling.*` to the interface catalogue; safe to call more than once. */
export function registerSamplingText() {
  i18next.addResourceBundle('en', 'app', { cases: { sampling: samplingEn } }, true, true);
  i18next.addResourceBundle('es', 'app', { cases: { sampling: samplingEs } }, true, true);
}

// Initialising replaces the catalogue, so the words go in once i18next is ready.
if (i18next.isInitialized) registerSamplingText();
else i18next.on('initialized', registerSamplingText);
