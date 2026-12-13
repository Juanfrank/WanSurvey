import * as Tabs from '@radix-ui/react-tabs';
import {
  DEFAULT_SPECIAL_CODES,
  MODES,
  SENSITIVE_CATEGORIES,
  type Mode,
  type Block,
  type Computed,
  type ContainerItem,
  type LocalizedText,
  type Question,
  type QuestionType,
  type Roster,
  type Section,
  type StaticText,
} from '@wansurvey/schema';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ConditionBuilder } from './ConditionBuilder.js';
import {
  CheckField,
  clean,
  Group,
  Hint,
  NumberField,
  SelectField,
  TextField,
  FoldedHelp,
} from '../ui/fields.js';
import { LocalizedField } from './localized.js';
import { ExpressionField, LogicEditor, ruleFocusCls } from './LogicEditor.js';
import { ruleTab } from './rulePlace.js';
import { useRuleTarget } from './context.js';
import { scrollIntoView } from '../browser.js';
import { useOptionRemovalCheck } from './optionRemoval.js';
import { KindIcon, questionMenu } from './kinds.js';
import { below, Menu } from '../ui/Menu.js';
import { PIPE_EXAMPLES } from './i18n.js';
import { OptionsEditor } from './OptionsEditor.js';
import { ScriptsEditor } from './Scripts.js';
import {
  isSection,
  locate,
  renameVariable,
  sectionOf,
  sectionRoot,
  updateNode,
  usedNames,
  type Draft,
  type TreeNode,
} from './tree.js';
import { SimilarQuestions } from './SimilarQuestions.js';
import { VariantsEditor } from './VariantsEditor.js';
import type { VarOption } from './vars.js';
import { useNote } from '../i18n-messages.js';

const NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
const CHOICE: QuestionType[] = ['single', 'multi', 'ranking', 'grid'];

export interface EditorProps {
  draft: Draft;
  id: string;
  lang: string;
  variables: VarOption[];
  change(next: Draft, coalesce?: string): void;
  /** Bumped to move focus to the name field (F2 in the outline). */
  focusNameSignal: number;
  /** Renaming can change the item id; the selection follows it. */
  select(id: string): void;
}

/**
 * The inspector's parts (question, logic, modes) are a segmented control, not underlined tabs:
 * it reads as a switch inside the editor, not as yet another level of page navigation.
 */
const segmentCls =
  'rounded-md px-3 py-1 text-sm font-medium text-slate-700 hover:text-navy data-[state=active]:bg-white data-[state=active]:font-semibold data-[state=active]:text-indigo-ink-700 data-[state=active]:shadow-sm';

/** Property panel for the node selected in the outline. */
export function ItemEditor(props: EditorProps) {
  const { t } = useTranslation();
  const at = locate(props.draft, props.id);
  if (!at) return <p className="text-sm text-slate-600">{t('designer.nothingSelected')}</p>;
  const node = at.node;
  const patch = <T extends TreeNode>(p: Partial<T>, coalesce?: string) =>
    props.change(
      updateNode(props.draft, props.id, (n) => clean({ ...n, ...p })),
      coalesce ? `${props.id}:${coalesce}` : undefined,
    );

  if (isSection(node)) return <SectionEditor {...props} node={node} patch={patch} />;
  switch (node.kind) {
    case 'question':
      return <QuestionEditor {...props} node={node} patch={patch} />;
    case 'static':
      return <StaticEditor {...props} node={node} patch={patch} />;
    case 'computed':
      return <ComputedEditor {...props} node={node} patch={patch} />;
    case 'block':
      return <BlockEditor {...props} node={node} patch={patch} />;
    case 'roster':
      return <RosterEditor {...props} node={node} patch={patch} />;
    case 'pagebreak':
      return (
        <div className="flex flex-col gap-3">
          <Hint>{t('designer.pagebreakHelp')}</Hint>
          <NameField {...props} node={node} />
        </div>
      );
  }
}

type Patch = <T extends TreeNode>(p: Partial<T>, coalesce?: string) => void;

/**
 * Variable name (or id): checked for format and clashes; renaming updates every reference.
 * Variables start with the root of their section (A in SEC_A), shown fixed before the part
 * that can be edited; together they are the name.
 */
function NameField({
  draft,
  id,
  node,
  change,
  focusNameSignal,
  select,
}: EditorProps & { node: TreeNode }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDivElement>(null);
  const inputId = useId();
  const [error, setError] = useNote();
  useEffect(() => setError(null), [id, setError]);
  // Focus only when F2 is pressed after this editor opened, not when it mounts.
  const signalAtMount = useRef(focusNameSignal);
  useEffect(() => {
    if (focusNameSignal !== signalAtMount.current) ref.current?.querySelector('input')?.focus();
  }, [focusNameSignal]);
  const hasName = 'name' in node && typeof node.name === 'string';
  const current = hasName ? (node as { name: string }).name : node.id;
  const label = hasName ? t('designer.variableName') : t('designer.itemId');
  const section = hasName && !isSection(node) ? sectionOf(draft, id) : null;
  const root = section ? sectionRoot(section) : '';
  const rooted = !root || current.startsWith(root);
  const suffix = root && rooted ? current.slice(root.length) : current;

  const commit = (typed: string) => {
    const name = `${root}${typed.trim()}`;
    if (name === current) return setError(null);
    if (!NAME_RE.test(name)) {
      setError({ key: 'designer.badName' });
      return;
    }
    const used = usedNames(draft);
    used.delete(current);
    used.delete(node.id);
    if (used.has(name)) {
      setError({ key: 'designer.nameTaken', vars: { name } });
      return;
    }
    setError(null);
    if (hasName) {
      const next = renameVariable(draft, id, name);
      change(next);
      if (!locate(next, id)) select(name);
    } else {
      change(updateNode(draft, id, (n) => ({ ...n, id: name })));
      select(name);
    }
  };

  if (!section || !root)
    return (
      <div ref={ref}>
        <TextField
          label={label}
          mono
          value={current}
          hint={hasName ? t('designer.renameHelp') : undefined}
          error={error}
          onCommit={commit}
        />
      </div>
    );
  return (
    <div ref={ref} className="flex flex-col gap-1">
      <label htmlFor={inputId} className="text-sm font-medium text-slate-700">
        {label}
      </label>
      <div className="flex items-stretch">
        <span
          className="flex items-center rounded-l-md border border-r-0 border-slate-300 bg-slate-100 px-2.5 font-mono text-sm text-slate-700"
          title={t('designer.rootFixed', { root, section: section.id })}
          data-testid="name-root"
        >
          {root}
        </span>
        <SuffixInput
          id={inputId}
          value={suffix}
          invalid={!!error}
          describedBy={`${inputId}-root ${inputId}-hint${error ? ` ${inputId}-err` : ''}`}
          onCommit={commit}
        />
      </div>
      {/* Where names start, and the warning that this one does not yet: in view. */}
      <p id={`${inputId}-root`} className="text-xs text-slate-600">
        {t('designer.rootHelp', { root, section: section.id })}{' '}
        {!rooted ? (
          <span className="font-medium text-amber-ink-900">
            {t('designer.rootMissing', { root })}
          </span>
        ) : null}
      </p>
      <FoldedHelp id={`${inputId}-hint`}>{t('designer.renameHelp')}</FoldedHelp>
      {error ? (
        <p id={`${inputId}-err`} className="text-sm text-red-ink-800">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function SuffixInput({
  id,
  value,
  invalid,
  describedBy,
  onCommit,
}: {
  id: string;
  value: string;
  invalid: boolean;
  describedBy: string;
  onCommit(v: string): void;
}) {
  const [local, setLocal] = useState(value);
  useEffect(() => setLocal(value), [value]);
  return (
    <input
      id={id}
      className="min-w-0 flex-1 rounded-r-md border border-slate-300 bg-white px-3 py-2 font-mono text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-focus aria-[invalid=true]:border-red-600"
      value={local}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      autoComplete="off"
      spellCheck={false}
      onChange={(e) => setLocal(e.target.value)}
      onBlur={() => onCommit(local)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          onCommit(local);
        }
      }}
    />
  );
}

/** The question type as a menu button: the same grouped list, with icons, as the add button. */
function TypePicker({ value, onChange }: { value: QuestionType; onChange(t: QuestionType): void }) {
  const { t } = useTranslation();
  const ref = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <div className="flex flex-col gap-1">
      <span id={id} className="text-sm font-medium text-slate-700">
        {t('designer.questionType')}
      </span>
      <button
        ref={ref}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-labelledby={`${id} ${id}-v`}
        className="flex w-full items-center gap-2 rounded-md border border-slate-300 bg-white px-3 py-2 text-left text-sm hover:border-slate-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus disabled:opacity-60"
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setOpen(true);
          }
        }}
        data-testid="type-picker"
      >
        <KindIcon k={value} />
        <span id={`${id}-v`} className="flex-1">
          {t(`designer.type.${value}`)}
        </span>
        <span aria-hidden className="text-slate-500">
          ▾
        </span>
      </button>
      {open ? (
        <Menu
          label={t('designer.questionType')}
          entries={questionMenu(t, onChange, value)}
          at={below(ref.current)}
          minWidth={Math.max(240, ref.current?.offsetWidth ?? 0)}
          onClose={() => {
            setOpen(false);
            ref.current?.focus();
          }}
        />
      ) : null}
    </div>
  );
}

function ShowIf(props: EditorProps & { value: string | undefined; patch: Patch }) {
  const { t } = useTranslation();
  return (
    <div data-rule="showIf" tabIndex={-1} className={ruleFocusCls}>
      <ConditionBuilder
        label={t('designer.logic.showIf')}
        hint={t('designer.logic.showIfHelp')}
        value={props.value}
        variables={props.variables}
        onChange={(showIf) => props.patch({ showIf })}
      />
    </div>
  );
}

function SectionEditor(props: EditorProps & { node: Section; patch: Patch }) {
  const { t } = useTranslation();
  const langs = props.draft.languages;
  return (
    <div className="flex flex-col gap-4">
      <NameField {...props} node={props.node} />
      <LocalizedField
        label={t('designer.title')}
        value={props.node.title}
        languages={langs}
        onChange={(title) => props.patch<Section>({ title: title ?? {} }, 'title')}
      />
      <TextField
        label={t('designer.sectionRoot')}
        mono
        value={sectionRoot(props.node)}
        hint={t('designer.sectionRootHelp')}
        onCommit={(v) => {
          const prefix = v.trim();
          if (prefix && !/^[A-Za-z][A-Za-z0-9_]{0,15}$/.test(prefix)) return;
          props.patch<Section>({ prefix: prefix || undefined });
        }}
      />
      <ShowIf {...props} value={props.node.showIf} />
      <ItemOrderFields node={props.node} patch={props.patch} />
      <ScriptsEditor
        draft={props.draft}
        change={props.change}
        place={{ sectionId: props.node.id }}
        title={t('designer.scriptsHere')}
        hint={t('designer.scriptsSectionHelp')}
      />
    </div>
  );
}

function BlockEditor(props: EditorProps & { node: Block; patch: Patch }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-4">
      <Hint>{t('designer.blockHelp')}</Hint>
      <NameField {...props} node={props.node} />
      <LocalizedField
        label={t('designer.title')}
        value={props.node.title}
        languages={props.draft.languages}
        keepEmpty={false}
        onChange={(title) => props.patch<Block>({ title }, 'title')}
      />
      <ShowIf {...props} value={props.node.showIf} />
      <ItemOrderFields node={props.node} patch={props.patch} />
    </div>
  );
}

/** Rotation or randomisation of a section's or block's items, and where the order is kept. */
function ItemOrderFields({ node, patch }: { node: Section | Block; patch: Patch }) {
  const { t } = useTranslation();
  const order = node.itemOrder;
  const set = (next: Section['itemOrder']) => patch<Section | Block>({ itemOrder: next });
  return (
    <>
      <SelectField
        label={t('designer.itemOrder')}
        hint={t('designer.itemOrderHelp')}
        value={order?.type ?? 'none'}
        options={[
          { value: 'none', label: t('designer.itemOrderNone') },
          { value: 'random', label: t('designer.itemOrderRandom') },
          { value: 'rotate', label: t('designer.itemOrderRotate') },
        ]}
        onChange={(type) => set(type === 'none' ? undefined : { ...order, type })}
      />
      {order ? (
        <TextField
          label={t('designer.itemOrderVariable')}
          hint={t('designer.itemOrderVariableHelp')}
          mono
          value={order.variable ?? ''}
          onCommit={(v) => {
            const variable = v.trim();
            if (variable && !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(variable)) return;
            set({ ...order, variable: variable || undefined });
          }}
        />
      ) : null}
    </>
  );
}

function RosterEditor(props: EditorProps & { node: Roster; patch: Patch }) {
  const { t } = useTranslation();
  const c = props.node.count;
  const max = c.type === 'fixed' ? undefined : c.max;
  return (
    <div className="flex flex-col gap-4">
      <Hint>{t('designer.rosterHelp')}</Hint>
      <NameField {...props} node={props.node} />
      <LocalizedField
        label={t('designer.title')}
        value={props.node.title}
        languages={props.draft.languages}
        keepEmpty={false}
        onChange={(title) => props.patch<Roster>({ title }, 'title')}
      />
      <Group title={t('designer.roster.count')}>
        <SelectField
          label={t('designer.roster.countType')}
          value={c.type}
          options={[
            { value: 'fixed', label: t('designer.roster.fixed') },
            { value: 'expression', label: t('designer.roster.expression') },
            { value: 'open', label: t('designer.roster.open') },
          ]}
          onChange={(type) =>
            props.patch<Roster>({
              count:
                type === 'fixed'
                  ? { type, n: 3 }
                  : type === 'expression'
                    ? { type, expr: props.variables.find((v) => v.numeric)?.name ?? '1', max: 20 }
                    : { type, max: 20 },
            })
          }
        />
        {c.type === 'fixed' ? (
          <NumberField
            label={t('designer.roster.rows')}
            integer
            value={c.n}
            onChange={(n) => props.patch<Roster>({ count: { type: 'fixed', n: n ?? 0 } })}
          />
        ) : null}
        {c.type === 'expression' ? (
          <ExpressionField
            label={t('designer.roster.fromAnswer')}
            value={c.expr}
            variables={props.variables}
            onChange={(expr) => props.patch<Roster>({ count: { ...c, expr: expr ?? '' } }, 'count')}
          />
        ) : null}
        {c.type !== 'fixed' ? (
          <NumberField
            label={t('designer.roster.max')}
            integer
            value={max}
            onChange={(m) => props.patch<Roster>({ count: clean({ ...c, max: m }) })}
          />
        ) : null}
      </Group>
      <ExpressionField
        label={t('designer.roster.rowLabel')}
        hint={t('designer.roster.rowLabelHelp')}
        value={props.node.rowLabel}
        variables={props.variables}
        onChange={(rowLabel) => props.patch<Roster>({ rowLabel }, 'rowLabel')}
      />
      <ShowIf {...props} value={props.node.showIf} />
    </div>
  );
}

function ComputedEditor(props: EditorProps & { node: Computed; patch: Patch }) {
  const { t } = useTranslation();
  return (
    <div className="flex flex-col gap-4">
      <Hint>{t('designer.computedHelp')}</Hint>
      <NameField {...props} node={props.node} />
      <SelectField
        label={t('designer.valueType')}
        value={props.node.valueType}
        options={(['number', 'string', 'boolean', 'date', 'code'] as const).map((v) => ({
          value: v,
          label: t(`designer.valueTypes.${v}`),
        }))}
        onChange={(valueType) => props.patch<Computed>({ valueType })}
      />
      <ExpressionField
        label={t('designer.formula')}
        value={props.node.formula}
        variables={props.variables.filter((v) => v.name !== props.node.name)}
        onChange={(formula) => props.patch<Computed>({ formula: formula ?? '' }, 'formula')}
      />
      <ShowIf {...props} value={props.node.showIf} />
    </div>
  );
}

function StaticEditor(props: EditorProps & { node: StaticText; patch: Patch }) {
  const { t } = useTranslation();
  return (
    <EditorTabs
      basics={
        <>
          <NameField {...props} node={props.node} />
          <SelectField
            label={t('designer.static.role')}
            value={props.node.role ?? 'info'}
            options={(['info', 'instruction', 'consent'] as const).map((r) => ({
              value: r,
              label: t(`designer.static.${r}`),
            }))}
            onChange={(role) =>
              props.patch<StaticText>({ role: role === 'info' ? undefined : role })
            }
          />
          <LocalizedField
            label={t('designer.text')}
            value={props.node.text}
            languages={props.draft.languages}
            multiline
            hint={t('designer.pipingHelp', PIPE_EXAMPLES)}
            onChange={(text) => props.patch<StaticText>({ text: text ?? {} }, 'text')}
          />
          <ScriptsEditor
            draft={props.draft}
            change={props.change}
            place={{ itemId: props.node.id }}
            title={t('designer.scriptsHere')}
            hint={t('designer.scriptsItemHelp')}
          />
        </>
      }
      logic={<ShowIf {...props} value={props.node.showIf} />}
      modes={
        <VariantsEditor
          variants={props.node.variants}
          baseText={props.node.text}
          languages={props.draft.languages}
          modes={props.draft.modes}
          isQuestion={false}
          onChange={(variants) => props.patch<StaticText>({ variants }, 'variants')}
        />
      }
    />
  );
}

function EditorTabs({
  basics,
  logic,
  modes,
}: {
  basics: ReactNode;
  logic: ReactNode;
  modes: ReactNode;
}) {
  const { t } = useTranslation();
  // "Go to the rule" beside a problem opens the tab that holds the rule and focuses it.
  const target = useRuleTarget();
  const [tab, setTab] = useState<string>(() => (target ? ruleTab(target.field) : 'basics'));
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!target) return;
    setTab(ruleTab(target.field));
    const frame = requestAnimationFrame(() => {
      const rule = root.current?.querySelector<HTMLElement>(
        `[data-rule="${CSS.escape(target.field)}"]`,
      );
      scrollIntoView(rule ?? null, { block: 'center' });
      rule?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [target]);
  return (
    <Tabs.Root ref={root} value={tab} onValueChange={setTab} className="flex flex-col gap-4">
      <Tabs.List
        aria-label={t('designer.editorTabs')}
        className="inline-flex gap-0.5 self-start rounded-lg border border-slate-200 bg-slate-100 p-0.5"
        data-testid="inspector-segments"
      >
        <Tabs.Trigger value="basics" className={segmentCls}>
          {t('designer.tab.basics')}
        </Tabs.Trigger>
        <Tabs.Trigger value="logic" className={segmentCls}>
          {t('designer.tab.logic')}
        </Tabs.Trigger>
        <Tabs.Trigger value="modes" className={segmentCls}>
          {t('designer.tab.modes')}
        </Tabs.Trigger>
      </Tabs.List>
      <Tabs.Content value="basics" className="flex flex-col gap-4">
        {basics}
      </Tabs.Content>
      <Tabs.Content value="logic">{logic}</Tabs.Content>
      <Tabs.Content value="modes">{modes}</Tabs.Content>
    </Tabs.Root>
  );
}

/**
 * The modes of this questionnaire in which a special answer (Don't know, Refused) is offered:
 * the questionnaire's modes that its settings list for it, and the web when the settings show
 * special answers to web respondents. The same rule as the interview engine.
 */
export function specialModes(draft: Draft, kind: 'DK' | 'RF'): Mode[] {
  const settings = draft.settings;
  const offeredIn =
    settings?.specialCodes?.[kind].offeredIn ?? DEFAULT_SPECIAL_CODES[kind].offeredIn;
  return (draft.modes ?? MODES).filter(
    (m) => offeredIn.includes(m) || (m === 'CAWI' && !!settings?.cawiShowSpecialCodes),
  );
}

/** Says, under the Don't know / Refused boxes, in which modes they are really offered. */
function SpecialsWhere({ draft, question }: { draft: Draft; question: Question }) {
  const { t } = useTranslation();
  const kinds = (['DK', 'RF'] as const).filter((k) =>
    k === 'DK' ? question.allowDK !== false : question.allowRefused !== false,
  );
  if (!kinds.length) return null;
  // Kinds offered in the same modes share a line.
  const lines = new Map<string, string[]>();
  for (const k of kinds) {
    const key = specialModes(draft, k).join(', ');
    lines.set(key, [...(lines.get(key) ?? []), t(`designer.settings.special.${k}`)]);
  }
  return (
    <FoldedHelp>
      <span data-testid="specials-where">
        {[...lines]
          .map(([modes, what]) =>
            modes
              ? t('designer.specialsWhere', { modes, what: what.join(', ') })
              : t('designer.specialsNowhere', { what: what.join(', ') }),
          )
          .join(' ')}{' '}
        {t('designer.specialsWhereHelp')}
      </span>
    </FoldedHelp>
  );
}

/** The wording in `lang`, else in its first language; a question in a draft may lack it. */
const wordingIn = (text: LocalizedText | undefined, lang: string) =>
  text?.[lang] ?? text?.[Object.keys(text)[0] ?? ''] ?? '';

function QuestionEditor(props: EditorProps & { node: Question; patch: Patch }) {
  const { t } = useTranslation();
  const q = props.node;
  const scale = q.type === 'scale' ? q.scale : undefined;
  const langs = props.draft.languages;
  const answerSets = Object.keys(props.draft.answerSets ?? {});
  const p = (x: Partial<Question>, coalesce?: string) => props.patch<Question>(x, coalesce);
  // Removing an answer that data or a rule uses asks first, saying where.
  const removalCheck = useOptionRemovalCheck(props.draft, q.id);

  const changeType = (type: QuestionType) => {
    const next: Partial<Question> = { type };
    const empty = Object.fromEntries(langs.map((l) => [l, '']));
    if (CHOICE.includes(type) && !q.options?.length && !q.answerSetId) {
      next.options = [
        { code: 1, label: { ...empty } },
        { code: 2, label: { ...empty } },
      ];
    }
    if (type === 'grid' && !q.rows?.length) next.rows = [{ code: 1, label: { ...empty } }];
    if (type === 'scale' && !q.scale) next.scale = { style: 'likert', min: 1, max: 5 };
    props.change(
      updateNode(props.draft, props.id, (n) => clean({ ...n, ...next }) as ContainerItem),
    );
  };

  const basics = (
    <>
      <NameField {...props} node={q} />
      <TypePicker value={q.type} onChange={changeType} />
      <LocalizedField
        label={t('designer.wording')}
        value={q.text}
        languages={langs}
        multiline
        hint={t('designer.pipingHelp', PIPE_EXAMPLES)}
        onChange={(text) => p({ text: text ?? {} }, 'text')}
      />
      <SimilarQuestions text={wordingIn(q.text, props.lang)} lang={props.lang} />
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        <CheckField
          label={t('designer.required')}
          checked={q.required !== false}
          onChange={(on) => p({ required: on ? undefined : false })}
        />
        <CheckField
          label={t('designer.allowDK')}
          checked={q.allowDK !== false}
          onChange={(on) => p({ allowDK: on ? undefined : false })}
        />
        <CheckField
          label={t('designer.allowRefused')}
          checked={q.allowRefused !== false}
          onChange={(on) => p({ allowRefused: on ? undefined : false })}
        />
        <CheckField
          label={t('designer.personal')}
          checked={!!q.personal || !!q.sensitive}
          disabled={!!q.sensitive}
          onChange={(on) => p({ personal: on || undefined })}
        />
      </div>
      <SpecialsWhere draft={props.draft} question={q} />
      <SelectField
        label={t('designer.sensitive.label')}
        value={q.sensitive ?? ''}
        hint={q.sensitive ? t('designer.sensitive.warning') : t('designer.sensitive.hint')}
        options={[
          { value: '', label: t('designer.sensitive.none') },
          ...SENSITIVE_CATEGORIES.map((c) => ({
            value: c,
            label: t(`designer.sensitive.categories.${c}`),
          })),
        ]}
        onChange={(v) => p({ sensitive: v === '' ? undefined : v, personal: undefined })}
      />

      {CHOICE.includes(q.type) ? (
        <Group title={t('designer.answers')}>
          {answerSets.length ? (
            <SelectField
              label={t('designer.answerSet')}
              value={q.answerSetId ?? ''}
              options={[
                { value: '', label: t('designer.ownOptions') },
                ...answerSets.map((s) => ({ value: s, label: s })),
              ]}
              onChange={(answerSetId) =>
                p(
                  answerSetId
                    ? { answerSetId, options: undefined }
                    : {
                        answerSetId: undefined,
                        options: structuredClone(
                          props.draft.answerSets?.[q.answerSetId ?? ''] ?? [],
                        ),
                      },
                )
              }
            />
          ) : null}
          {!q.answerSetId ? (
            <OptionsEditor
              label={t('designer.options')}
              rows={q.options ?? []}
              languages={langs}
              onChange={(options) => p({ options }, 'options')}
              onRemove={removalCheck}
            />
          ) : null}
          {q.type !== 'grid' ? (
            <CheckField
              label={t('designer.randomize')}
              checked={!!q.randomizeOptions}
              onChange={(on) => p({ randomizeOptions: on || undefined })}
            />
          ) : null}
          {q.type === 'multi' ? (
            <div className="grid grid-cols-2 gap-3">
              <NumberField
                label={t('designer.minSelections')}
                integer
                value={q.minSelections}
                onChange={(minSelections) => p({ minSelections })}
              />
              <NumberField
                label={t('designer.maxSelections')}
                integer
                value={q.maxSelections}
                onChange={(maxSelections) => p({ maxSelections })}
              />
            </div>
          ) : null}
        </Group>
      ) : null}

      {q.type === 'grid' ? (
        <OptionsEditor
          label={t('designer.gridRows')}
          rows={q.rows ?? []}
          languages={langs}
          flags={false}
          addLabel={t('designer.opt.addRow')}
          onChange={(rows) => p({ rows }, 'rows')}
        />
      ) : null}

      {q.type === 'numeric' ? (
        <Group title={t('designer.numberRules')}>
          <div className="grid grid-cols-3 gap-3">
            <NumberField label={t('designer.min')} value={q.min} onChange={(min) => p({ min })} />
            <NumberField label={t('designer.max')} value={q.max} onChange={(max) => p({ max })} />
            <NumberField
              label={t('designer.decimals')}
              integer
              value={q.decimals}
              onChange={(decimals) => p({ decimals })}
            />
          </div>
          <LocalizedField
            label={t('designer.unit')}
            value={q.unit}
            languages={langs}
            keepEmpty={false}
            onChange={(unit) => p({ unit }, 'unit')}
          />
          <Hint>{t('designer.softRangeHelp')}</Hint>
        </Group>
      ) : null}

      {q.type === 'text' ? (
        <Group title={t('designer.textRules')}>
          <SelectField
            label={t('designer.textFormat')}
            value={q.format ?? ''}
            options={(['', 'phone', 'email'] as const).map((f) => ({
              value: f,
              label: t(`designer.textFormats.${f || 'plain'}`),
            }))}
            onChange={(format) => p({ format: format || undefined })}
          />
          <NumberField
            label={t('designer.maxLength')}
            integer
            value={q.maxLength}
            onChange={(maxLength) => p({ maxLength })}
          />
          <TextField
            label={t('designer.pattern')}
            mono
            value={q.pattern}
            hint={t('designer.patternHelp')}
            onChange={(pattern) => p({ pattern: pattern || undefined }, 'pattern')}
          />
        </Group>
      ) : null}

      {q.type === 'date' || q.type === 'datetime' ? (
        <Group title={t('designer.dateRules')}>
          <TextField
            label={t('designer.minDate')}
            mono
            value={q.minDate}
            hint={t('designer.dateHelp')}
            onChange={(minDate) => p({ minDate: minDate || undefined }, 'minDate')}
          />
          <TextField
            label={t('designer.maxDate')}
            mono
            value={q.maxDate}
            hint={t('designer.dateHelp')}
            onChange={(maxDate) => p({ maxDate: maxDate || undefined }, 'maxDate')}
          />
          {q.type === 'date' ? (
            <CheckField
              label={t('designer.approximateDate')}
              checked={!!q.approximateDate}
              onChange={(on) => p({ approximateDate: on || undefined })}
            />
          ) : null}
        </Group>
      ) : null}

      {scale ? (
        <Group title={t('designer.scale')}>
          <SelectField
            label={t('designer.scaleStyle')}
            value={scale.style}
            options={(['likert', 'nps', 'slider'] as const).map((s) => ({
              value: s,
              label: t(`designer.scaleStyles.${s}`),
            }))}
            onChange={(style) =>
              p({
                scale: style === 'nps' ? { ...scale, style, min: 0, max: 10 } : { ...scale, style },
              })
            }
          />
          {scale.style !== 'slider' ? (
            <SelectField
              label={t('designer.palette')}
              value={scale.palette ?? ''}
              hint={scale.palette === 'diverging' ? undefined : t('designer.paletteHelp')}
              options={(['', 'sequential', 'nps', 'diverging'] as const).map((v) => ({
                value: v,
                label: t(`designer.palettes.${v || 'none'}`),
              }))}
              onChange={(palette) =>
                p({ scale: clean({ ...scale, palette: palette || undefined }) })
              }
            />
          ) : null}
          {scale.style !== 'slider' && scale.palette === 'diverging' ? (
            <p
              role="note"
              data-testid="palette-warning"
              className="rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-ink-900"
            >
              {t('designer.paletteWarning')}
            </p>
          ) : null}
          <div className="grid grid-cols-3 gap-3">
            <NumberField
              label={t('designer.min')}
              value={scale.min}
              onChange={(min) => p({ scale: { ...scale, min: min ?? 0 } })}
            />
            <NumberField
              label={t('designer.max')}
              value={scale.max}
              onChange={(max) => p({ scale: { ...scale, max: max ?? 0 } })}
            />
            <NumberField
              label={t('designer.step')}
              value={scale.step}
              onChange={(step) => p({ scale: clean({ ...scale, step }) })}
            />
          </div>
          <LocalizedField
            label={t('designer.minLabel')}
            value={scale.minLabel}
            languages={langs}
            keepEmpty={false}
            onChange={(minLabel) => p({ scale: clean({ ...scale, minLabel }) }, 'minLabel')}
          />
          <LocalizedField
            label={t('designer.maxLabel')}
            value={scale.maxLabel}
            languages={langs}
            keepEmpty={false}
            onChange={(maxLabel) => p({ scale: clean({ ...scale, maxLabel }) }, 'maxLabel')}
          />
        </Group>
      ) : null}
      <ScriptsEditor
        draft={props.draft}
        change={props.change}
        place={{ itemId: q.id }}
        title={t('designer.scriptsHere')}
        hint={t('designer.scriptsItemHelp')}
      />
    </>
  );

  return (
    <EditorTabs
      basics={basics}
      logic={
        <LogicEditor
          node={q}
          draft={props.draft}
          variables={props.variables}
          lang={props.lang}
          onPatch={(x) => p(x, 'logic')}
        />
      }
      modes={
        <VariantsEditor
          variants={q.variants}
          baseText={q.text}
          languages={langs}
          modes={props.draft.modes}
          isQuestion
          onChange={(variants) => p({ variants }, 'variants')}
        />
      }
    />
  );
}
