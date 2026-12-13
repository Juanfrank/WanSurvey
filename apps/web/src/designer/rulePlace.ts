import type { TFunction } from 'i18next';

/**
 * Where in an item an analyzer problem is, in words ("skip 1", "check «check1»"), from the
 * diagnostic's `field`. Null for fields that are not a rule (texts, options).
 */
export function rulePlace(
  t: TFunction,
  field: string | undefined,
  /** The item, to number its checks as the editor does; without it a check is named by id. */
  node?: object | null,
): string | null {
  if (!field) return null;
  const numbered = /^(skips|endIf)\[(\d+)\]$/.exec(field);
  if (numbered) {
    const n = Number(numbered[2]) + 1;
    return numbered[1] === 'skips' ? t('designer.rule.skip', { n }) : t('designer.rule.end', { n });
  }
  const check = /^validations\.([^.]+)$/.exec(field);
  if (check) {
    const checks = (node && 'validations' in node ? node.validations : undefined) as
      { id: string }[] | undefined;
    const n = (checks?.findIndex((c) => c.id === check[1]) ?? -1) + 1;
    return n ? t('designer.rule.check', { n }) : t('designer.rule.checkId', { id: check[1] });
  }
  switch (field) {
    case 'showIf':
    case 'optionFilter':
    case 'prefill':
    case 'formula':
    case 'count':
    case 'rowLabel':
    case 'minDate':
    case 'maxDate':
      return t(`designer.rule.${field}`);
    default:
      return null;
  }
}

/** The editor tab that holds a rule: most are under Logic, a few next to the question. */
export function ruleTab(field: string): 'basics' | 'logic' {
  return ['formula', 'count', 'rowLabel', 'minDate', 'maxDate'].includes(field)
    ? 'basics'
    : 'logic';
}

/**
 * Which text of an item (or of the questionnaire) a problem is about, in words ("option 2", "the
 * text for Phone"), from the diagnostic's `field`. Null for fields that are not a text. A missing
 * translation used to say only "Missing translation: en", with no word of where.
 */
export function textPlace(
  t: TFunction,
  field: string | undefined,
  /** Whether the problem belongs to an item; without one, `title` is the questionnaire's. */
  onItem = true,
): string | null {
  if (!field) return null;
  if (field === 'title')
    return t(onItem ? 'designer.textPlace.title' : 'designer.textPlace.questionnaireTitle');
  if (field === 'text') return t('designer.textPlace.text');
  if (field === 'unit') return t('designer.textPlace.unit');
  if (field === 'scale.minLabel') return t('designer.textPlace.minLabel');
  if (field === 'scale.maxLabel') return t('designer.textPlace.maxLabel');
  const listed = /^(options|rows)\[(\d+)\]\.label$/.exec(field);
  if (listed)
    return t(listed[1] === 'options' ? 'designer.textPlace.option' : 'designer.textPlace.row', {
      n: Number(listed[2]) + 1,
    });
  const message = /^validations\.([^.]+)\.message$/.exec(field);
  if (message)
    return t('designer.textPlace.checkMessage', {
      check: t('designer.rule.checkId', { id: message[1] }),
    });
  const variant = /^variants\.([A-Z]+)\.(text|interviewerInstruction|helpText)$/.exec(field);
  if (variant) {
    const key = { text: 'variant', interviewerInstruction: 'instruction', helpText: 'help' }[
      variant[2] as 'text' | 'interviewerInstruction' | 'helpText'
    ];
    return t(`designer.textPlace.${key}`, {
      mode: t(`designer.modeNames.${variant[1]}`, { defaultValue: variant[1] }),
    });
  }
  const set = /^answerSets\.(.+)\[(\d+)\]\.label$/.exec(field);
  if (set) return t('designer.textPlace.answerSet', { name: set[1], n: Number(set[2]) + 1 });
  const script = /^scripts\.(.+)$/.exec(field);
  if (script) return t('designer.textPlace.script', { id: script[1] });
  return null;
}
