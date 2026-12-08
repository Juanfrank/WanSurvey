import type { Question } from '@wansurvey/schema';
import { regexProblem } from '../safeRegex.js';
import { type CompiledNode, type Model, questionOptions } from '../model.js';
import { own } from '../values.js';
import type { Diagnostic } from './types.js';

/** The texts of a label, which a draft or an older stored questionnaire may lack. */
export const labelTexts = (label: Record<string, string> | undefined) => Object.values(label ?? {});

export function checkQuestion(
  model: Model,
  node: CompiledNode,
  specialCodes: (string | number)[],
  add: (d: Diagnostic) => void,
) {
  const q = node.def as Question;
  const err = (
    code: string,
    message: string,
    field?: string,
    params: Record<string, string | number> = {},
  ) =>
    add({
      severity: 'error',
      code,
      message,
      msg: { id: code, params: { name: q.name, ...params } },
      itemId: node.id,
      ...(field ? { field } : {}),
    });
  const options = questionOptions(q, model.questionnaire);
  const coded = ['single', 'multi', 'grid', 'ranking'].includes(q.type);
  if (q.answerSetId && !own(model.questionnaire.answerSets, q.answerSetId)) {
    err('unknown_answer_set', `Answer set '${q.answerSetId}' does not exist`, 'answerSetId', {
      set: q.answerSetId,
    });
  }
  if (coded && options.length === 0)
    err('missing_options', `${q.name} has no answer options`, 'options');
  const seen = new Set<string>();
  for (const o of options) {
    const k = String(o.code);
    if (seen.has(k))
      err('duplicate_code', `Code ${k} appears twice in ${q.name}`, 'options', { code: k });
    seen.add(k);
    if (specialCodes.some((c) => String(c) === k)) {
      err(
        'special_code_clash',
        `Code ${k} in ${q.name} clashes with a special code (DK/Refused/NA)`,
        'options',
        { code: k },
      );
    }
  }
  // Options and grid rows need a label: a code alone means nothing to whoever answers.
  const unlabelled = (list: { code: string | number; label: Record<string, string> }[]) =>
    list
      .filter((o) => !labelTexts(o.label).some((v) => v.trim() !== ''))
      .map((o) => String(o.code));
  const noLabel = unlabelled(q.answerSetId ? [] : (q.options ?? []));
  if (noLabel.length)
    add({
      severity: 'warning',
      code: 'empty_option_label',
      message:
        noLabel.length === 1
          ? `Option ${noLabel[0]} of ${q.name} has no label`
          : `Options ${noLabel.join(', ')} of ${q.name} have no label`,
      msg: {
        id: 'empty_option_label',
        params: { name: q.name, codes: noLabel.join(', '), count: noLabel.length },
      },
      itemId: node.id,
      field: 'options',
    });
  const noRowLabel = unlabelled(q.rows ?? []);
  if (noRowLabel.length)
    add({
      severity: 'warning',
      code: 'empty_option_label',
      message:
        noRowLabel.length === 1
          ? `Row ${noRowLabel[0]} of ${q.name} has no label`
          : `Rows ${noRowLabel.join(', ')} of ${q.name} have no label`,
      msg: {
        id: 'empty_row_label',
        params: { name: q.name, codes: noRowLabel.join(', '), count: noRowLabel.length },
      },
      itemId: node.id,
      field: 'rows',
    });
  if (q.type === 'grid' && (!q.rows || q.rows.length === 0))
    err('missing_rows', `Grid ${q.name} has no rows`, 'rows');
  if (q.min !== undefined && q.max !== undefined && q.min > q.max)
    err('invalid_range', `min is greater than max in ${q.name}`, 'min');
  if (q.scale && q.scale.min >= q.scale.max)
    err('invalid_scale', `Scale min must be below max in ${q.name}`, 'scale');
  if (
    q.minSelections !== undefined &&
    q.maxSelections !== undefined &&
    q.minSelections > q.maxSelections
  ) {
    err(
      'invalid_selections',
      `minSelections is greater than maxSelections in ${q.name}`,
      'minSelections',
    );
  }
  // What the survey can run (safeRegex: no look-around or back-references), not what RegExp reads.
  if (q.pattern !== undefined) {
    const problem = regexProblem(`^(?:${q.pattern})$`, { caseSensitive: true });
    if (problem)
      err(
        'invalid_pattern',
        `Pattern of ${q.name} is not a valid regular expression: ${problem}`,
        'pattern',
      );
  }
  if (q.optionFilter && !coded && q.type !== 'yesno') {
    err('invalid_option_filter', 'Option filters only apply to choice questions', 'optionFilter');
  }
}
