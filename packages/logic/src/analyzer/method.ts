import { MODES, type Question, type Roster } from '@wansurvey/schema';
import type { CompiledNode, Model } from '../model.js';
import type { Diagnostic } from './types.js';
import { labelTexts } from './questions.js';

// --- methodological quality (warnings only) ----------------------------------

/** Grid rows beyond which a grid tires respondents, and scrolls sideways on a phone. */
export const MAX_GRID_ROWS = 7;
/**
 * Points beyond which a scale of buttons is hard to tell apart (0–10 is the usual longest) and
 * takes several rows on a phone. A slider is not counted: it holds any number of points.
 */
export const MAX_SCALE_POINTS = 11;

export const CONSENT_NAME = /consent|recontact|recontacto|autoriza/i;
export const OTHER_LABEL = /^\s*(otro|otra|otros|otras|other|others)\b|especifi|specify/i;
/** Words that join two questions in one (per language), checked in Yes/No questions. */
export const JOINERS: Record<string, RegExp> = {
  es: /\s(y|e|o|u)\s/i,
  en: /\s(and|or)\s/i,
  pt: /\s(e|ou)\s/i,
  fr: /\s(et|ou)\s/i,
};

/**
 * Warnings about the method rather than the logic: an order effect, an answer that cannot be
 * true, a forced answer, a grid too long for a phone, a scale with too many points, an "Other" with nowhere to write, a
 * double question.
 */
export function checkMethod(model: Model, node: CompiledNode, add: (d: Diagnostic) => void) {
  const q = node.def as Question;
  const questionnaire = model.questionnaire;
  const warn = (
    code: string,
    message: string,
    field?: string,
    params: Record<string, string | number> = {},
  ) =>
    add({
      severity: 'warning',
      code,
      message,
      msg: { id: code, params: { name: q.name, ...params } },
      itemId: node.id,
      ...(field ? { field } : {}),
    });
  const modes = questionnaire.modes;
  const { specialCodes, cawiShowSpecialCodes } = questionnaire.settings;
  const offered = (kind: 'DK' | 'RF') =>
    modes.some(
      (m) => specialCodes[kind].offeredIn.includes(m) || (m === 'CAWI' && cawiShowSpecialCodes),
    );

  const webOffers = (kind: 'DK' | 'RF') =>
    specialCodes[kind].offeredIn.includes('CAWI') || cawiShowSpecialCodes;

  // The columns of a grid and the points of a scale are ordered: shuffling them breaks the scale.
  if (q.randomizeOptions && (q.type === 'grid' || q.type === 'scale' || q.scale))
    warn('random_ordinal', `${q.name} shuffles the points of an ordered scale`, 'randomizeOptions');

  // "Don't know" makes no sense for a consent, a phone number or an e-mail address.
  const consent =
    (q.endIf ?? []).some((e) => e.disposition === 'REFUSAL') ||
    ((q.type === 'yesno' || q.type === 'single') && CONSENT_NAME.test(q.name));
  if (q.allowDK !== false && offered('DK') && (consent || q.format))
    add({
      severity: 'warning',
      code: 'dk_not_meaningful',
      message: `${q.name} offers "Don't know", which is not a meaningful answer to ${consent ? 'a consent' : 'a contact detail'}`,
      msg: { id: consent ? 'dk_on_consent' : 'dk_on_contact', params: { name: q.name } },
      itemId: node.id,
      field: 'allowDK',
    });

  // A required sensitive question with no way out in a web survey forces an answer.
  if (
    q.sensitive &&
    q.required !== false &&
    modes.includes('CAWI') &&
    !((q.allowDK !== false && webOffers('DK')) || (q.allowRefused !== false && webOffers('RF')))
  )
    warn(
      'forced_response',
      `${q.name} is sensitive and required, and web respondents cannot decline to answer`,
      'required',
    );

  // Long grids tire respondents and do not fit a phone.
  const gridRows = q.rows?.length ?? 0;
  if (
    q.type === 'grid' &&
    gridRows > MAX_GRID_ROWS &&
    modes.some((m) => m === 'CAWI' || m === 'CAPI')
  )
    warn(
      'grid_too_long',
      `Grid ${q.name} has ${gridRows} rows; more than ${MAX_GRID_ROWS} is hard to answer on a phone`,
      'rows',
      { rows: gridRows, max: MAX_GRID_ROWS },
    );

  // A scale of buttons with more points than people tell apart, which no phone shows in a row.
  const scale = q.scale;
  if (scale && scale.style !== 'slider' && scale.max > scale.min) {
    const points = Math.floor((scale.max - scale.min) / (scale.step ?? 1)) + 1;
    if (points > MAX_SCALE_POINTS)
      warn(
        'scale_too_many_points',
        `Scale ${q.name} has ${points} points; more than ${MAX_SCALE_POINTS} are hard to tell apart and take several rows on a phone`,
        'scale',
        { points, max: MAX_SCALE_POINTS },
      );
  }

  // An "Other" option should ask what the other thing is.
  if (!q.answerSetId) {
    const other = (q.options ?? []).filter(
      (o) => !o.otherSpecify && labelTexts(o.label).some((l) => OTHER_LABEL.test(l)),
    );
    if (other.length)
      warn(
        'other_without_specify',
        `Option ${other.map((o) => String(o.code)).join(', ')} of ${q.name} looks like "Other" but does not ask to specify`,
        'options',
        { codes: other.map((o) => String(o.code)).join(', ') },
      );
  }

  // "Do you own a car and a house?": one Yes or No cannot answer two questions.
  if (q.type === 'yesno') {
    const double = Object.entries(q.text).some(([lang, text]) => {
      const joiner = JOINERS[lang.slice(0, 2)];
      return !!joiner && joiner.test(text.replace(/\{\{[^}]*\}\}/g, ' '));
    });
    if (double)
      warn(
        'double_barreled',
        `${q.name} may ask two things at once (it joins them with "and" or "or")`,
        'text',
      );
  }
}

export function checkRoster(node: CompiledNode, add: (d: Diagnostic) => void) {
  const r = node.def as Roster;
  if (r.items.length === 0)
    add({
      severity: 'warning',
      code: 'empty_container',
      message: `Roster ${r.name} has no items`,
      msg: { id: 'empty_roster', params: { name: r.name } },
      itemId: r.id,
    });
}

export function checkVariants(
  node: CompiledNode,
  modes: readonly string[],
  add: (d: Diagnostic) => void,
) {
  const def = node.def as { variants?: Partial<Record<string, { visibleInMode?: boolean }>> };
  if (!def.variants) return;
  // Wording for a mode the questionnaire is not fielded in is never shown (Q1).
  for (const m of Object.keys(def.variants))
    if (!modes.includes(m))
      add({
        severity: 'warning',
        code: 'variant_unused_mode',
        message: `${node.id} has wording for ${m}, which this questionnaire does not use`,
        msg: { id: 'variant_unused_mode', params: { name: node.id, mode: m } },
        itemId: node.id,
      });
  const hiddenEverywhere = (modes.length ? modes : MODES).every(
    (m) => def.variants?.[m]?.visibleInMode === false,
  );
  if (hiddenEverywhere) {
    add({
      severity: 'warning',
      code: 'hidden_in_all_modes',
      message: `${node.id} is hidden in every mode`,
      msg: { id: 'hidden_in_all_modes', params: { name: node.id } },
      itemId: node.id,
    });
  }
}
