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
