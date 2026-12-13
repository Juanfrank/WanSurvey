import { tryParse } from '@wansurvey/logic';
import {
  DISPOSITIONS,
  type Disposition,
  type EndRule,
  type Question,
  type SkipRule,
  type ValidationRule,
} from '@wansurvey/schema';
import { useId, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { InfoTip } from '../cases/samplingControls.js';
import { ConditionBuilder, unknownNames } from './ConditionBuilder.js';
import {
  FieldError,
  Group,
  Hint,
  controlCls,
  inputCls,
  SelectField,
  smallBtn,
  FoldedHelp,
} from '../ui/fields.js';
import { LocalizedField } from './localized.js';
import { flatten, isSection, locate, type Draft, type TreeNode } from './tree.js';
import { nodeLabel, nodeName, type VarOption } from './vars.js';
import { dispositionLabel } from '../i18n-messages.js';
import { Suggest } from './Suggest.js';
import { LogicGuideLink, SyntaxFix, syntaxErrorText } from './LogicGuide.js';
import { expressionSuggestions } from './suggest.js';

/** A free expression (formula, prefill, option filter) with live syntax checking. */
export function ExpressionField({
  label,
  value,
  onChange,
  variables,
  hint,
  extraNames = [],
}: {
  label: string;
  value: string | undefined;
  onChange(v: string | undefined): void;
  variables: VarOption[];
  hint?: string;
  extraNames?: string[];
}) {
  const { t } = useTranslation();
  const id = useId();
  const src = value ?? '';
  const parsed = src.trim() ? tryParse(src) : null;
  const known = useMemo(
    () => new Set([...variables.map((v) => v.name), ...extraNames]),
    [variables, extraNames],
  );
  const suggestions = useMemo(
    () => expressionSuggestions(variables, extraNames),
    [variables, extraNames],
  );
  const unknown = parsed?.ok ? unknownNames(src, known) : [];
  const error =
    parsed && !parsed.ok
      ? syntaxErrorText(t, parsed.error, src)
      : unknown.length
        ? t('designer.cond.unknown', { names: unknown.join(', ') })
        : null;
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium text-slate-700">
        {label}
      </label>
      <Suggest
        id={id}
        multiline
        rows={2}
        className={`${inputCls} font-mono`}
        value={src}
        suggestions={suggestions}
        aria-invalid={error ? true : undefined}
        aria-describedby={`${id}-hint ${id}-err`}
        onChange={(v) => onChange(v.trim() ? v : undefined)}
      />
      <Hint id={`${id}-hint`}>
        {hint ?? t('designer.cond.exprHelp')} {t('designer.suggest.hint')} <LogicGuideLink />
      </Hint>
      <FieldError id={`${id}-err`}>{error}</FieldError>
      {parsed && !parsed.ok ? (
        <div>
          <SyntaxFix error={parsed.error} src={src} onFix={(next) => onChange(next)} />
        </div>
      ) : null}
    </div>
  );
}

/** Where a skip can go: later items and sections, the end, or (in a roster) the next row. */
export function skipTargets(draft: Draft, fromId: string, lang: string) {
  const list = flatten(draft);
  const i = list.findIndex((x) => x.node.id === fromId);
  const inRoster = (() => {
    let at = locate(draft, fromId);
    while (at && at.parentId) {
      at = locate(draft, at.parentId);
      if (at && !isSection(at.node) && at.node.kind === 'roster') return true;
    }
    return false;
  })();
  const later = list.slice(i + 1).filter((x) => isSection(x.node) || x.node.kind !== 'pagebreak');
  return {
    later,
    inRoster,
    label: (n: TreeNode) => `${nodeName(n)} — ${nodeLabel(n, lang).slice(0, 40)}`,
  };
}

/** A rule's box when "Go to the rule" focuses it: a ring, and room above when scrolled to. */
export const ruleFocusCls =
  'scroll-mt-4 rounded-md focus:outline-none focus-visible:ring-2 focus-visible:ring-indigo-ink-700 focus:ring-2 focus:ring-indigo-ink-700';

const DISPOSITION_KEYS = Object.keys(DISPOSITIONS) as Disposition[];

const EXTRAS = ['filter', 'data', 'url'] as const;
type Extra = (typeof EXTRAS)[number];

export function LogicEditor({
  node,
  draft,
  variables,
  lang,
  onPatch,
}: {
  node: Question;
  draft: Draft;
  variables: VarOption[];
  lang: string;
  onPatch(patch: Partial<Question>): void;
}) {
  const { t } = useTranslation();
  const languages = draft.languages;
  const targets = skipTargets(draft, node.id, lang);
  const skips = node.skips ?? [];
  const ends = node.endIf ?? [];
  const checks = node.validations ?? [];
  const setSkips = (s: SkipRule[]) => onPatch({ skips: s.length ? s : undefined });
  const setEnds = (e: EndRule[]) => onPatch({ endIf: e.length ? e : undefined });
  const setChecks = (c: ValidationRule[]) => onPatch({ validations: c.length ? c : undefined });
  // Optional parts with nothing in them are folded into "Add …" buttons.
  const [opened, setOpened] = useState<ReadonlySet<Extra>>(new Set());
  const open = (x: Extra) => setOpened((s) => new Set(s).add(x));
  const hasOptions = !!(node.options || node.answerSetId || node.type === 'yesno');
  const shown: Record<Extra, boolean> = {
    filter: hasOptions && (!!node.optionFilter || opened.has('filter')),
    data: !!node.prefill || opened.has('data'),
    url: !!node.urlParam || opened.has('url'),
  };
  const folded = EXTRAS.filter((x) => !shown[x] && (x !== 'filter' || hasOptions));
  const nextCheckId = () => {
    const used = new Set(checks.map((c) => c.id));
    let n = checks.length + 1;
    while (used.has(`check${n}`)) n++;
    return `check${n}`;
  };

  return (
    <div className="flex flex-col gap-6">
      <div data-rule="showIf" tabIndex={-1} className={ruleFocusCls}>
        <ConditionBuilder
          label={t('designer.logic.showIf')}
          hint={t('designer.logic.showIfHelp')}
          value={node.showIf}
          variables={variables}
          onChange={(showIf) => onPatch({ showIf })}
        />
      </div>

      <Group
        title={t('designer.logic.skips')}
        // That the skipped answers are cleared is general help: behind the (i) of "Skips".
        tip={
          <InfoTip
            id="skip-clears"
            term={t('designer.logic.skips')}
            text={t('designer.logic.skipClears')}
            align="start"
          />
        }
      >
        <Hint>{t('designer.logic.skipsHelp')}</Hint>
        {skips.map((s, i) => (
          <div
            key={i}
            className={`flex flex-col gap-2 rounded-md border border-slate-200 p-3 max-sm:p-2 ${ruleFocusCls}`}
            data-testid="skip-rule"
            data-rule={`skips[${i}]`}
            tabIndex={-1}
          >
            <ConditionBuilder
              label={t('designer.logic.skipWhen', { n: i + 1 })}
              value={s.when}
              variables={variables}
              onChange={(when) =>
                setSkips(skips.map((x, j) => (j === i ? { ...x, when: when ?? '' } : x)))
              }
            />
            <SelectField
              label={t('designer.logic.skipTo', { n: i + 1 })}
              value={s.to}
              options={[
                ...targets.later.map((x) => ({ value: x.node.id, label: targets.label(x.node) })),
                ...(targets.inRoster
                  ? [{ value: 'END_ROW', label: t('designer.logic.endRow') }]
                  : []),
                { value: 'END', label: t('designer.logic.end') },
              ]}
              onChange={(to) => setSkips(skips.map((x, j) => (j === i ? { ...x, to } : x)))}
            />
            <div>
              <button
                type="button"
                className={smallBtn}
                onClick={() => setSkips(skips.filter((_, j) => j !== i))}
              >
                {t('designer.logic.removeSkip', { n: i + 1 })}
              </button>
            </div>
          </div>
        ))}
        <div>
          <button
            type="button"
            className={smallBtn}
            onClick={() =>
              setSkips([
                ...skips,
                { when: `${node.name} == 1`, to: targets.later[0]?.node.id ?? 'END' },
              ])
            }
          >
            {t('designer.logic.addSkip')}
          </button>
        </div>
      </Group>

      <Group title={t('designer.logic.checks')}>
        <Hint>{t('designer.logic.checksHelp')}</Hint>
        {checks.map((c, i) => (
          <div
            key={i}
            className={`flex flex-col gap-2 rounded-md border border-slate-200 p-3 max-sm:p-2 ${ruleFocusCls}`}
            data-testid="check-rule"
            data-rule={`validations.${c.id}`}
            tabIndex={-1}
          >
            <SelectField
              label={t('designer.logic.severity', { n: i + 1 })}
              value={c.severity}
              options={[
                { value: 'error', label: t('designer.logic.error') },
                { value: 'warning', label: t('designer.logic.warning') },
              ]}
              onChange={(severity) =>
                setChecks(checks.map((x, j) => (j === i ? { ...x, severity } : x)))
              }
            />
            <ConditionBuilder
              label={t('designer.logic.checkWhen', { n: i + 1 })}
              value={c.when}
              variables={variables}
              onChange={(when) =>
                setChecks(checks.map((x, j) => (j === i ? { ...x, when: when ?? '' } : x)))
              }
            />
            <LocalizedField
              label={t('designer.logic.message', { n: i + 1 })}
              value={c.message}
              languages={languages}
              onChange={(message) =>
                setChecks(checks.map((x, j) => (j === i ? { ...x, message: message ?? {} } : x)))
              }
            />
            <div>
              <button
                type="button"
                className={smallBtn}
                onClick={() => setChecks(checks.filter((_, j) => j !== i))}
              >
                {t('designer.logic.removeCheck', { n: i + 1 })}
              </button>
            </div>
          </div>
        ))}
        <div>
          <button
            type="button"
            className={smallBtn}
            onClick={() =>
              setChecks([
                ...checks,
                {
                  id: nextCheckId(),
                  severity: 'error',
                  when: `${node.name} == 1`,
                  message: Object.fromEntries(languages.map((l) => [l, ''])),
                },
              ])
            }
          >
            {t('designer.logic.addCheck')}
          </button>
        </div>
      </Group>

      <Group title={t('designer.logic.ends')}>
        <Hint>{t('designer.logic.endsHelp')}</Hint>
        {ends.map((e, i) => (
          <div
            key={i}
            className={`flex flex-col gap-2 rounded-md border border-slate-200 p-3 max-sm:p-2 ${ruleFocusCls}`}
            data-rule={`endIf[${i}]`}
            tabIndex={-1}
          >
            <ConditionBuilder
              label={t('designer.logic.endWhen', { n: i + 1 })}
              value={e.when}
              variables={variables}
              onChange={(when) =>
                setEnds(ends.map((x, j) => (j === i ? { ...x, when: when ?? '' } : x)))
              }
            />
            <SelectField
              label={t('designer.logic.disposition', { n: i + 1 })}
              value={e.disposition}
              options={DISPOSITION_KEYS.map((d) => ({
                value: d,
                label: `${dispositionLabel(t, d)} (${d})`,
              }))}
              onChange={(disposition) =>
                setEnds(ends.map((x, j) => (j === i ? { ...x, disposition } : x)))
              }
            />
            <div>
              <button
                type="button"
                className={smallBtn}
                onClick={() => setEnds(ends.filter((_, j) => j !== i))}
              >
                {t('designer.logic.removeEnd', { n: i + 1 })}
              </button>
            </div>
          </div>
        ))}
        <div>
          <button
            type="button"
            className={smallBtn}
            onClick={() =>
              setEnds([...ends, { when: `${node.name} == 2`, disposition: 'SCREENED_OUT' }])
            }
          >
            {t('designer.logic.addEnd')}
          </button>
        </div>
      </Group>

      {shown.filter ? (
        <div data-rule="optionFilter" tabIndex={-1} className={ruleFocusCls}>
          <ExpressionField
            label={t('designer.logic.optionFilter')}
            hint={t('designer.logic.optionFilterHelp')}
            value={node.optionFilter}
            variables={variables}
            extraNames={['code']}
            onChange={(optionFilter) => onPatch({ optionFilter })}
          />
        </div>
      ) : null}
      {shown.data ? (
        <Group title={t('designer.logic.fromData')}>
          <FoldedHelp>{t('designer.logic.fromDataHelp')}</FoldedHelp>
          {variables.some((v) => v.kind === 'case') ? (
            <label className="flex flex-col gap-1 text-sm">
              <span className="font-medium">{t('designer.logic.caseField')}</span>
              <select
                className={`${controlCls} w-auto`}
                value={
                  variables.some((v) => v.kind === 'case' && v.name === node.prefill)
                    ? node.prefill
                    : ''
                }
                onChange={(e) => onPatch({ prefill: e.target.value || undefined })}
              >
                <option value="">{t('designer.logic.caseFieldNone')}</option>
                {variables
                  .filter((v) => v.kind === 'case')
                  .map((v) => (
                    <option key={v.name} value={v.name}>
                      {v.text} ({v.name})
                    </option>
                  ))}
              </select>
            </label>
          ) : null}
          <div data-rule="prefill" tabIndex={-1} className={ruleFocusCls}>
            <ExpressionField
              label={t('designer.logic.prefill')}
              hint={t('designer.logic.prefillHelp')}
              value={node.prefill}
              variables={variables}
              onChange={(prefill) => onPatch({ prefill })}
            />
          </div>
          {node.prefill ? (
            <fieldset className="flex flex-col gap-1.5 text-sm">
              <legend className="mb-1 font-medium">{t('designer.logic.prefillMode')}</legend>
              {(['confirm', 'ifMissing', 'fixed'] as const).map((m) => (
                <label key={m} className="flex items-start gap-2">
                  <input
                    type="radio"
                    className="mt-1"
                    name={`prefill-mode-${node.id}`}
                    checked={(node.prefillMode ?? 'confirm') === m}
                    onChange={() => onPatch({ prefillMode: m === 'confirm' ? undefined : m })}
                  />
                  <span>
                    <span className="font-medium">{t(`designer.logic.prefillModes.${m}`)}</span>
                    <span className="block text-xs text-slate-600">
                      {t(`designer.logic.prefillModeHints.${m}`)}
                    </span>
                  </span>
                </label>
              ))}
            </fieldset>
          ) : null}
        </Group>
      ) : null}
      {shown.url ? (
        <label className="flex max-w-md flex-col gap-1 text-sm">
          <span className="font-medium">{t('designer.logic.urlParam')}</span>
          <input
            className={`${controlCls} font-mono`}
            value={node.urlParam ?? ''}
            placeholder="sede"
            onChange={(e) =>
              onPatch({
                urlParam: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '') || undefined,
              })
            }
          />
          <span className="text-xs text-slate-600">
            {node.urlParam
              ? t('designer.logic.urlParamExample', { param: node.urlParam })
              : t('designer.logic.urlParamHelp')}
          </span>
        </label>
      ) : null}
      {folded.length ? (
        <div className="flex flex-wrap gap-2" data-testid="logic-more">
          {folded.map((x) => (
            <button key={x} type="button" className={smallBtn} onClick={() => open(x)}>
              {t(`designer.logic.more.${x}`)}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
