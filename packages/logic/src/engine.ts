import type {
  AnswerOption,
  Answers,
  AnswerValue,
  LocalizedText,
  Mode,
  Block,
  Question,
  Questionnaire,
  Roster,
  Section,
  SpecialKind,
  StaticText,
} from '@wansurvey/schema';
import { must } from '@wansurvey/schema';
import { MAX_TEXT_ANSWER, SKIP_END, SKIP_END_ROW } from '@wansurvey/schema/constants';
import type { CompiledQuestionnaire } from './compile.js';
import { evaluate } from './evaluator.js';
import { seededRandom } from './hash.js';
import { formatKey, framesKey, parseKey, type Frame } from './keys.js';
import { questionOptions, type CompiledExpr, type CompiledNode } from './model.js';
import { orderItems } from './order.js';
import { renderTemplate } from './piping.js';
import {
  own,
  isAnswered,
  isSpecial,
  isoDate,
  looseEquals,
  special,
  toNumber,
  truthy,
  type Value,
} from './values.js';
import {
  capText,
  fail,
  fromParam,
  jsonEqual,
  normaliseEmpty,
  pickLanguage,
  structuredCloneJson,
  tidyBlanks,
} from './engine/answers.js';
import { MAX_ROWS, ROW_END } from './engine/constants.js';
import { InterviewScope, OverrideScope } from './engine/scopes.js';
import {
  EngineError,
  type ChangeEvent,
  type ChangeResult,
  type EntryStatus,
  type EndState,
  type InterviewContext,
  type InterviewOptions,
  type InterviewState,
  type NavigationResult,
  type QuotaProvider,
  type RenderedOption,
  type Route,
  type ScriptQuery,
  type TraceEntry,
  type ValidationResult,
  type Why,
  type AnswerSourceKind,
} from './engine/types.js';
import {
  DEFAULT_MESSAGES,
  builtInChecks,
  fitsOptions,
  shapeError,
  type CheckHost,
} from './engine/validate.js';

export * from './engine/types.js';
export { tidyBlanks, respondentFromCase } from './engine/answers.js';

// ---------------------------------------------------------------------------
// The session
// ---------------------------------------------------------------------------

const shownWhy = (node: CompiledNode): Why =>
  node.showIf
    ? {
        code: 'shown',
        params: { expr: node.showIf.src },
        text: `Shown: ${node.showIf.src} is true`,
      }
    : { code: 'onPath', params: {}, text: 'On path' };

interface WalkState {
  entries: TraceEntry[];
  cleared: ChangeResult['cleared'];
  restored: ChangeResult['restored'];
  ended: EndState | null;
  skipToEnd: string | null;
}

/**
 * One interview: answers, routing, validation and navigation. Pure and synchronous; persistence
 * (IndexedDB, sync, server) wraps it. The same class runs in browsers, offline PWAs and on the server.
 */

export class InterviewSession {
  readonly mode: Mode;
  readonly context: InterviewContext;
  readonly today: string;
  language: string;
  /** The regional format of piped dates (see `setFormatLocale`); the language's when unset. */
  formatLocale: string | undefined;

  private answers: Answers;
  private stash: Record<string, AnswerValue>;
  private confirmations: Record<string, string[]>;
  private visited: Set<string>;
  private prefilled: Set<string>;
  private position: string | null;
  private completed: boolean;
  private readonly seed: string;
  private readonly quotas: QuotaProvider | undefined;

  private trace_: TraceEntry[] = [];
  private path_: TraceEntry[] = [];
  private activeKeys = new Map<string, TraceEntry>();
  private ended: EndState | null = null;
  private events: ChangeEvent[] = [];
  /** Dependency-graph cache: node index → (slot|frames → value). */
  private cache = new Map<number, Map<string, Value>>();
  private walking: WalkState | null = null;

  constructor(
    readonly compiled: CompiledQuestionnaire,
    opts: InterviewOptions,
  ) {
    const q = compiled.questionnaire;
    this.mode = opts.mode;
    this.context = opts.context ?? {};
    this.today = isoDate((opts.now ?? (() => new Date()))().getTime());
    this.seed = opts.seed ?? '';
    this.quotas = opts.quotas;
    const st = opts.state ?? {};
    this.language = opts.language ?? st.language ?? q.defaultLanguage;
    this.answers = structuredCloneJson(st.answers ?? {});
    this.stash = structuredCloneJson(st.stash ?? {});
    this.confirmations = structuredCloneJson(st.confirmations ?? {});
    this.visited = new Set(st.visited ?? []);
    this.prefilled = new Set(st.prefilled ?? []);
    this.position = st.position ?? null;
    this.completed = st.completed ?? false;
    this.walk();
    if (this.position === null && !this.completed) this.position = this.path_[0]?.key ?? null;
  }

  // --- state access ----------------------------------------------------------

  getAnswers(): Answers {
    return structuredCloneJson(this.answers);
  }

  getAnswer(key: string): AnswerValue {
    const k = parseKey(key);
    if (!k) return null;
    return this.container(k.frames, false)?.[k.name] ?? null;
  }

  state(): InterviewState {
    return {
      answers: structuredCloneJson(this.answers),
      stash: structuredCloneJson(this.stash),
      confirmations: structuredCloneJson(this.confirmations),
      visited: [...this.visited],
      prefilled: [...this.prefilled],
      position: this.position,
      completed: this.completed,
      language: this.language,
    };
  }

  /** Every node with its status and the reason (path tracer). */
  trace(): TraceEntry[] {
    return this.trace_;
  }

  /** Navigable items (questions and static texts) currently on the path, in order. */
  path(): TraceEntry[] {
    return this.path_;
  }

  pathKeys(): string[] {
    return this.path_.map((e) => e.key);
  }

  /** Change events since the last drain (for AnswerEvent / audit). */
  drainEvents(): ChangeEvent[] {
    const e = this.events;
    this.events = [];
    return e;
  }

  currentKey(): string | null {
    return this.completed ? null : this.position;
  }

  endState(): EndState | null {
    return this.ended;
  }

  status() {
    const questions = this.path_.filter((e) => e.kind === 'question');
    // Optional questions count as done once passed.
    const answered = questions.filter(
      (e) =>
        isAnswered(this.getAnswer(e.key) as Value) ||
        (this.visited.has(e.key) && (this.nodeById(e.id).def as Question).required === false),
    ).length;
    return {
      state: this.completed ? (this.ended ? 'ended' : 'completed') : 'in_progress',
      disposition: this.completed ? (this.ended?.disposition ?? 'COMPLETE') : null,
      answered,
      total: questions.length,
      /** Progress over the estimated path (not item count). */
      progress: questions.length === 0 ? 1 : answered / questions.length,
    } as const;
  }

  // --- answering -----------------------------------------------------------

  setAnswer(
    key: string,
    value: AnswerValue,
    source: AnswerSourceKind = 'interviewer',
  ): ChangeResult {
    const parsed = parseKey(key);
    if (!parsed) return fail(`Invalid key '${key}'`);
    const info = own(this.compiled.vars, parsed.name);
    if (!info || (info.kind !== 'question' && info.kind !== 'other'))
      return fail(`'${parsed.name}' is not a question`);
    const node = this.nodeAt(info.node);
    const questionKey = formatKey(parsed.frames, must(node.name, 'the name of a question node'));
    const active = this.activeKeys.get(questionKey);
    if (!active) return fail(`${questionKey} is not on the current path`);
    if (active.auto && source !== 'system') return fail(`${questionKey} is answered automatically`);
    // No text longer than the server keeps: the change would be refused when sent.
    if (typeof value === 'string' && value.length > MAX_TEXT_ANSWER)
      return fail(DEFAULT_MESSAGES.maxLength(MAX_TEXT_ANSWER));
    if (info.kind === 'question') {
      const err = shapeError(node, value);
      if (err) return fail(err);
    } else if (value !== null && typeof value !== 'string') {
      return fail('Other-specify answers are text');
    }
    const normalised = normaliseEmpty(value);
    const old = this.container(parsed.frames, false)?.[parsed.name] ?? null;
    if (jsonEqual(old, normalised))
      return { ok: true, cleared: [], restored: [], ended: this.ended };

    this.write(parsed.frames, parsed.name, normalised);
    delete this.stash[key];
    delete this.confirmations[key];
    this.events.push({ key, oldValue: old, newValue: normalised, source });
    // Deselecting an other-specify option clears its text.
    if (info.kind === 'question') this.syncOtherSpecify(node, parsed.frames, normalised, source);
    this.completed = false;
    return this.rewalk();
  }

  setSpecial(
    key: string,
    kind: SpecialKind,
    source: AnswerSourceKind = 'interviewer',
  ): ChangeResult {
    return this.setAnswer(key, special(kind), source);
  }

  clearAnswer(key: string, source: AnswerSourceKind = 'interviewer'): ChangeResult {
    return this.setAnswer(key, null, source);
  }

  /**
   * The value the question's prefill gives right now (from sample data or earlier answers),
   * or null when it has no prefill or the prefill is empty.
   */
  prefillValue(key: string): AnswerValue {
    const parsed = parseKey(key);
    if (!parsed) return null;
    const info = own(this.compiled.vars, parsed.name);
    if (!info || info.kind !== 'question') return null;
    const node = this.nodeAt(info.node);
    if (!node.prefill?.ast) return null;
    const v = evaluate(node.prefill.ast, new InterviewScope(this, parsed.frames));
    return isAnswered(v) && !shapeError(node, v as AnswerValue) ? (v as AnswerValue) : null;
  }

  /** True when the question has a prefill and its answer differs from it (L11). */
  canRevertToPrefill(key: string): boolean {
    const v = this.prefillValue(key);
    return v !== null && !jsonEqual(v, this.getAnswer(key));
  }

  /** True when the question has a prefill and its answer is that value, still as it came. */
  matchesPrefill(key: string): boolean {
    const v = this.prefillValue(key);
    return v !== null && jsonEqual(v, this.getAnswer(key));
  }

  /** Puts the prefilled value back after the interviewer changed or cleared it (L11). */
  revertToPrefill(key: string, source: AnswerSourceKind = 'interviewer'): ChangeResult {
    const v = this.prefillValue(key);
    if (v === null) return fail(`${key} has no prefilled value`);
    const from = this.events.length;
    const r = this.setAnswer(key, v, source);
    const ev = this.events.slice(from).find((e) => e.key === key && !e.reason);
    if (r.ok && ev) ev.reason = 'prefill_restored';
    return r;
  }

  confirmWarning(key: string, ruleId: string): void {
    const list = (this.confirmations[key] ??= []);
    if (!list.includes(ruleId)) list.push(ruleId);
  }

  /** Takes back a confirmed warning: it blocks Next again until confirmed or fixed. */
  unconfirmWarning(key: string, ruleId: string): void {
    const list = this.confirmations[key];
    if (!list) return;
    const rest = list.filter((r) => r !== ruleId);
    if (rest.length) this.confirmations[key] = rest;
    else delete this.confirmations[key];
  }

  /** Adds a row to an open roster ("add another"). Returns the new 1-based row number. */
  addRosterRow(rosterKey: string, source: AnswerSourceKind = 'interviewer'): number {
    const { frames, node } = this.rosterAt(rosterKey);
    const r = node.def as Roster;
    if (r.count.type !== 'open') throw new EngineError(`Roster ${r.name} does not accept new rows`);
    const container = this.container(frames, true);
    const rows = Array.isArray(container[r.name]) ? (container[r.name] as AnswerValue[]) : [];
    if (rows.length >= (r.count.max ?? MAX_ROWS)) throw new EngineError(`Roster ${r.name} is full`);
    rows.push({});
    container[r.name] = rows as AnswerValue;
    this.events.push({
      key: `${rosterKey}[${rows.length}]`,
      oldValue: null,
      newValue: {},
      source,
      reason: 'roster_resized',
    });
    this.invalidate(r.name);
    this.rewalk();
    return rows.length;
  }

  /** Removes a row from an open roster; later rows shift up. */
  removeRosterRow(
    rosterKey: string,
    row: number,
    source: AnswerSourceKind = 'interviewer',
  ): ChangeResult {
    const { frames, node } = this.rosterAt(rosterKey);
    const r = node.def as Roster;
    if (r.count.type !== 'open') return fail(`Rows of ${r.name} are controlled by its count`);
    const container = this.container(frames, false);
    const rows = own(container, r.name);
    if (!Array.isArray(rows) || row < 1 || row > rows.length)
      return fail(`Row ${row} does not exist`);
    const [removed] = rows.splice(row - 1, 1);
    this.events.push({
      key: `${rosterKey}[${row}]`,
      oldValue: (removed ?? null) as AnswerValue,
      newValue: null,
      source,
      reason: 'row_removed',
    });
    this.invalidate(r.name);
    return this.rewalk();
  }

  setLanguage(lang: string): void {
    this.language = lang;
    this.cache.clear();
    this.rewalk();
  }

  /**
   * How piped dates are written: the organisation's regional format (BCP 47), apart from the
   * language of the text; null writes them the language's way. Texts are piped as they are
   * read, so nothing is walked again.
   */
  setFormatLocale(locale: string | null): void {
    this.formatLocale = locale ?? undefined;
  }

  // --- validation ------------------------------------------------------------

  validate(key: string): ValidationResult {
    const entry = this.activeKeys.get(key);
    const result: ValidationResult = { errors: [], warnings: [], canProceed: true };
    if (!entry || entry.kind !== 'question') return result;
    const node = this.nodeById(entry.id);
    const q = node.def as Question;
    const value = this.getAnswer(key) as Value;
    const scope = new InterviewScope(this, entry.frames);
    const error = (
      ruleId: string,
      message: string,
      builtIn: boolean,
      params?: Record<string, string | number>,
    ) =>
      result.errors.push({
        ruleId,
        severity: 'error',
        message,
        builtIn,
        ...(params ? { params } : {}),
      });

    if (!isAnswered(value)) {
      if (q.required !== false) error('required', DEFAULT_MESSAGES.required, true);
    } else {
      for (const m of builtInChecks(node, entry.frames, value, this.checkHost()))
        error(m.ruleId, m.message, true, m.params);
      if (q.options?.some((o) => o.otherSpecify)) {
        const selected = Array.isArray(value) ? value : [value];
        const other = q.options.find(
          (o) => o.otherSpecify && selected.some((v) => looseEquals(v, o.code)),
        );
        const otherText = this.getAnswer(formatKey(entry.frames, `${q.name}_OTHER`));
        if (other && !isAnswered(otherText)) error('other_specify', 'Please specify "other"', true);
      }
      for (const rule of node.validations) {
        if (!rule.expr.ast || !truthy(evaluate(rule.expr.ast, scope))) continue;
        const def = must(
          q.validations?.find((v) => v.id === rule.id),
          `the definition of validation ${rule.id} of ${q.name}`,
        );
        const message = this.renderText(def.message, entry.frames) ?? rule.id;
        if (rule.severity === 'error') error(rule.id, message, false);
        else {
          const confirmed = (this.confirmations[key] ?? []).includes(rule.id);
          result.warnings.push({
            ruleId: rule.id,
            severity: 'warning',
            message,
            builtIn: false,
            confirmed,
          });
        }
      }
    }
    result.canProceed = result.errors.length === 0 && result.warnings.every((w) => w.confirmed);
    return result;
  }

  // --- navigation ------------------------------------------------------------

  /** Validates the current item and moves to the next one on the path. */
  next(): NavigationResult {
    if (this.completed) return { ok: true, key: null, done: true };
    const idx = this.indexOnPath(this.position);
    if (idx === -1) {
      // Nothing to ask (e.g. a full quota on sample fields ended it before the first question).
      if (this.path_.length === 0) {
        this.completed = true;
        return { ok: true, key: null, done: true };
      }
      this.reposition();
      return { ok: false, key: this.position };
    }
    const key = must(this.position, 'the position, found on the path');
    const validation = this.validate(key);
    if (!validation.canProceed) return { ok: false, key, validation };
    this.visited.add(key);
    const nextEntry = this.path_[idx + 1];
    if (!nextEntry) {
      this.completed = true;
      return { ok: true, key: null, done: true, validation };
    }
    this.position = nextEntry.key;
    return { ok: true, key: this.position, validation };
  }

  prev(): NavigationResult {
    if (this.completed) {
      this.completed = false;
      this.position = this.path_[this.path_.length - 1]?.key ?? null;
      return { ok: true, key: this.position };
    }
    const idx = this.indexOnPath(this.position);
    if (idx <= 0) return { ok: false, key: this.position };
    this.position = must(this.path_[idx - 1], 'the previous item on the path').key;
    return { ok: true, key: this.position };
  }

  /** Back to any answered/visited item; forward only to items already visited on this path. */
  canJumpTo(key: string): boolean {
    const target = this.indexOnPath(key);
    if (target === -1) return false;
    const current = this.completed ? this.path_.length : this.indexOnPath(this.position);
    if (target <= current) return true;
    return this.visited.has(key);
  }

  jumpTo(key: string): NavigationResult {
    if (!this.canJumpTo(key)) return { ok: false, key: this.position };
    this.completed = false;
    this.position = key;
    return { ok: true, key };
  }

  // --- presentation helpers ---------------------------------------------------

  /** Question/static text for the active mode and language, with pipes resolved. */
  text(key: string, field: 'text' | 'interviewerInstruction' | 'helpText' = 'text'): string | null {
    const entry = this.activeKeys.get(key);
    if (!entry) return null;
    const node = this.nodeById(entry.id);
    const def = node.def as Question | StaticText;
    const variant = def.variants?.[this.mode];
    const source = variant?.[field] ?? (field === 'text' ? def.text : undefined);
    return source ? this.renderText(source, entry.frames) : null;
  }

  /**
   * Interviewer scripts for this mode at an anchor (start, end, a section, an item or a call
   * outcome), piped in the current language. Respondent mode (CAWI) has none.
   */
  scriptsFor(anchor: ScriptQuery): { id: string; text: string }[] {
    const frames =
      anchor.at === 'item' ? (this.activeKeys.get(anchor.key)?.frames ?? []) : ([] as Frame[]);
    const itemId = anchor.at === 'item' ? this.activeKeys.get(anchor.key)?.id : undefined;
    // A questionnaire compiled before scripts existed has none.
    const q: { scripts?: Questionnaire['scripts'] } = this.compiled.questionnaire;
    return (q.scripts ?? [])
      .filter((sc) => (sc.modes as string[]).includes(this.mode))
      .filter((sc) => {
        const a = sc.anchor;
        if (a.at !== anchor.at) return false;
        if (a.at === 'section') return anchor.at === 'section' && a.sectionId === anchor.sectionId;
        if (a.at === 'item') return a.itemId === itemId;
        if (a.at === 'callOutcome')
          return anchor.at === 'callOutcome' && a.outcome === anchor.outcome;
        return true;
      })
      .map((sc) => ({ id: sc.id, text: this.renderText(sc.body, frames) ?? '' }))
      .filter((sc) => sc.text);
  }

  renderText(
    text: LocalizedText,
    frames: Frame[] = [],
    placeholder?: (src: string) => string,
  ): string | null {
    const src = pickLanguage(text, this.language, this.compiled.questionnaire.defaultLanguage);
    if (src === null) return null;
    // A value not known (yet): respondents see nothing, interviewers a blank to fill or say;
    // never the raw reference.
    const blank = this.mode === 'CAWI' ? '' : '____';
    const out = renderTemplate(src, new InterviewScope(this, frames), {
      lang: this.language,
      ...(this.formatLocale ? { locale: this.formatLocale } : {}),
      placeholder: placeholder ?? (() => blank),
      specialLabel: (k) => this.specialLabel(k as SpecialKind),
    });
    return blank === '' && !placeholder ? tidyBlanks(out) : out;
  }

  /** Options to display for a question: filtered, randomised (seeded) and labelled. */
  optionsFor(key: string): { options: RenderedOption[]; special: SpecialKind[] } {
    const entry = this.activeKeys.get(key);
    if (!entry || entry.kind !== 'question') return { options: [], special: [] };
    const node = this.nodeById(entry.id);
    const q = node.def as Question;
    const visible = this.visibleOptions(node, entry.frames, key);
    return {
      options: visible.map((o) => ({
        code: o.code,
        label: this.renderText(o.label, entry.frames) ?? String(o.code),
        ...(o.exclusive ? { exclusive: true } : {}),
        ...(o.otherSpecify ? { otherSpecify: true } : {}),
      })),
      special: this.offeredSpecials(q),
    };
  }

  /**
   * Where answering `value` at `key` would lead, without answering: the question's end rules,
   * then its skips, read as the engine reads them on the way through. Quotas are not counted.
   */
  routeFor(key: string, value: AnswerValue): Route {
    const entry = this.activeKeys.get(key);
    if (!entry || entry.kind !== 'question') return { kind: 'next' };
    const node = this.nodeById(entry.id);
    const q = node.def as Question;
    const scope = new OverrideScope(
      new InterviewScope(this, entry.frames),
      q.name,
      normaliseEmpty(value),
    );
    const holds = (ast: CompiledExpr['ast']) => {
      try {
        return !!ast && truthy(evaluate(ast, scope));
      } catch {
        return false;
      }
    };
    for (const rule of node.endIf)
      if (holds(rule.expr.ast)) return { kind: 'end', disposition: rule.disposition };
    for (const s of node.skips) {
      if (!holds(s.expr.ast)) continue;
      if (s.target === SKIP_END) return { kind: 'finish' };
      if (s.target === SKIP_END_ROW) return { kind: 'endRow' };
      if (typeof s.target === 'number') {
        const target = this.nodeAt(s.target);
        return { kind: 'skip', to: target.id, name: target.name ?? target.id };
      }
    }
    return { kind: 'next' };
  }

  /** Whether the question at `key` has skips or end rules (so its answers can route). */
  hasRouting(key: string): boolean {
    const entry = this.activeKeys.get(key);
    if (!entry || entry.kind !== 'question') return false;
    const node = this.nodeById(entry.id);
    return node.skips.length > 0 || node.endIf.length > 0;
  }

  labelOf(name: string, code: Value): string | null {
    if (isSpecial(code)) return this.specialLabel(code.$special);
    const info = own(this.compiled.vars, name);
    if (!info || info.kind !== 'question') return null;
    const q = this.nodeAt(info.node).def as Question;
    const option = questionOptions(q, this.compiled.questionnaire).find((o) =>
      looseEquals(o.code, code),
    );
    return option
      ? pickLanguage(option.label, this.language, this.compiled.questionnaire.defaultLanguage)
      : null;
  }

  specialLabel(kind: SpecialKind): string {
    const cfg = this.compiled.questionnaire.settings.specialCodes[kind];
    return (
      pickLanguage(cfg.label, this.language, this.compiled.questionnaire.defaultLanguage) ?? kind
    );
  }

  // --- internals: storage ------------------------------------------------------

  /** Object holding the variables of the given roster rows (the answers root for no frames). */
  container(frames: Frame[], create: true): Record<string, AnswerValue>;
  container(frames: Frame[], create: boolean): Record<string, AnswerValue> | null;
  container(frames: Frame[], create: boolean): Record<string, AnswerValue> | null {
    let obj: Record<string, AnswerValue> = this.answers;
    for (const f of frames) {
      let rows = own(obj, f.name);
      if (!Array.isArray(rows)) {
        if (!create) return null;
        rows = [];
        obj[f.name] = rows;
      }
      let row = (rows as AnswerValue[])[f.row - 1];
      if (row === undefined || row === null || typeof row !== 'object' || Array.isArray(row)) {
        if (!create) return null;
        while ((rows as AnswerValue[]).length < f.row) (rows as AnswerValue[]).push({});
        row = must((rows as AnswerValue[])[f.row - 1], `row ${f.row} of ${f.name} to be an object`);
      }
      obj = row as Record<string, AnswerValue>;
    }
    return obj;
  }

  private write(frames: Frame[], name: string, value: AnswerValue) {
    const c = this.container(frames, value !== null);
    if (c) {
      if (value === null) delete c[name];
      else c[name] = value;
    }
    const info = own(this.compiled.vars, name);
    this.invalidate(info?.rosterChain[0] ?? name);
  }

  private invalidate(root: string) {
    for (const n of own(this.compiled.dependents, root) ?? []) this.cache.delete(n);
  }

  private cached(node: CompiledNode, slot: string, expr: CompiledExpr, frames: Frame[]): Value {
    if (!expr.ast) return null;
    let m = this.cache.get(node.index);
    if (!m) {
      m = new Map();
      this.cache.set(node.index, m);
    }
    const k = `${slot}|${framesKey(frames)}`;
    const hit = m.get(k);
    if (hit !== undefined) return hit;
    const v = evaluate(expr.ast, new InterviewScope(this, frames));
    m.set(k, v);
    return v;
  }

  // --- internals: routing walk ----------------------------------------------------

  private rewalk(): ChangeResult {
    const w = this.walk();
    if (this.position !== null && !this.activeKeys.has(this.position)) this.reposition();
    return { ok: true, cleared: w.cleared, restored: w.restored, ended: w.ended };
  }

  /**
   * Walks the questionnaire in document order and decides each node's status. Clearing happens
   * during the walk, so later conditions never see answers that fell off the path.
   */
  private walk(): WalkState {
    const w: WalkState = { entries: [], cleared: [], restored: [], ended: null, skipToEnd: null };
    this.walking = w;
    const roots = this.compiled.nodes.filter((n) => n.parent === null);
    const skip = { target: null as number | null, from: '' };
    // Quotas on sample fields alone are decided before the first question.
    const first = roots[0];
    if (first)
      this.checkQuotas(
        formatKey([], first.id),
        (refs) => !refs.some((r) => own(this.compiled.vars, r)),
      );
    for (const n of roots) this.visit(n, [], skip, 0);
    this.walking = null;
    this.trace_ = w.entries;
    this.path_ = w.entries.filter(
      (e) => e.status === 'active' && !e.auto && (e.kind === 'question' || e.kind === 'static'),
    );
    this.activeKeys = new Map(
      w.entries.filter((e) => e.status === 'active').map((e) => [e.key, e]),
    );
    this.ended = w.ended;
    return w;
  }

  private entry(
    node: CompiledNode,
    frames: Frame[],
    status: EntryStatus,
    why: Why,
    depth: number,
  ): TraceEntry {
    const key = node.name ? formatKey(frames, node.name) : formatKey(frames, node.id);
    const e: TraceEntry = {
      key,
      id: node.id,
      kind: node.kind,
      status,
      reason: why.text,
      why,
      depth,
      frames,
    };
    this.currentWalk().entries.push(e);
    return e;
  }

  private visit(
    node: CompiledNode,
    frames: Frame[],
    skip: { target: number | null; from: string },
    depth: number,
  ): void {
    const w = this.currentWalk();
    if (w.ended)
      return this.off(
        node,
        frames,
        'ended',
        {
          code: 'ended',
          params: { disposition: w.ended.disposition, key: w.ended.byKey },
          text: `Interview ended (${w.ended.disposition}) at ${w.ended.byKey}`,
        },
        depth,
      );
    if (w.skipToEnd)
      return this.off(
        node,
        frames,
        'skipped',
        {
          code: 'skippedToEnd',
          params: { key: w.skipToEnd },
          text: `Skipped to end by ${w.skipToEnd}`,
        },
        depth,
      );
    if (skip.target !== null) {
      if (skip.target === node.index) skip.target = null;
      else if (!(skip.target > node.index && skip.target <= node.end)) {
        return this.off(
          node,
          frames,
          'skipped',
          {
            code: 'skippedBy',
            params: { key: skip.from },
            text: `Skipped by rule on ${skip.from}`,
          },
          depth,
        );
      }
    }
    if (node.showIf && !truthy(this.cached(node, 'showIf', node.showIf, frames))) {
      if (skip.target !== null && skip.target > node.index && skip.target <= node.end)
        skip.target = null;
      return this.off(
        node,
        frames,
        'hidden',
        {
          code: 'hidden',
          params: { expr: node.showIf.src },
          text: `Hidden: show if ${node.showIf.src} is false`,
        },
        depth,
      );
    }
    const variants = (node.def as Question).variants;
    if (variants?.[this.mode]?.visibleInMode === false) {
      return this.off(
        node,
        frames,
        'notInMode',
        { code: 'notInMode', params: { mode: this.mode }, text: `Not shown in ${this.mode}` },
        depth,
      );
    }

    switch (node.kind) {
      case 'section':
      case 'block': {
        this.entry(node, frames, 'active', shownWhy(node), depth);
        for (const c of this.childOrder(node, frames))
          this.visit(this.nodeAt(c), frames, skip, depth + 1);
        return;
      }
      case 'roster':
        return this.visitRoster(node, frames, depth);
      case 'question':
        return this.visitQuestion(node, frames, skip, depth);
      case 'computed': {
        const formula = must(node.formula, 'the formula of a computed node');
        const name = must(node.name, 'the name of a computed node');
        this.entry(
          node,
          frames,
          'active',
          {
            code: 'computed',
            params: { expr: formula.src },
            text: `Computed: ${formula.src}`,
          },
          depth,
        );
        const v = this.cached(node, 'formula', formula, frames);
        const value = capText((isAnswered(v) ? v : null) as AnswerValue);
        const old = this.container(frames, false)?.[name] ?? null;
        if (!jsonEqual(old, value)) {
          this.write(frames, name, value);
          this.events.push({
            key: formatKey(frames, name),
            oldValue: old,
            newValue: value,
            source: 'system',
            reason: 'computed',
          });
        }
        if (frames.length === 0 && isAnswered(value))
          this.checkQuotas(formatKey(frames, name), (refs) => refs.includes(name));
        return;
      }
      default:
        this.entry(node, frames, 'active', shownWhy(node), depth);
        return;
    }
  }

  /**
   * The children of a section or block in the order shown in this interview (rotated or
   * shuffled when it has an item order), recording that order in its variable.
   */
  private childOrder(node: CompiledNode, frames: Frame[]): number[] {
    const order = (node.def as Section | Block).itemOrder;
    if (!order) return node.children;
    const byId = new Map(node.children.map((c) => [this.nodeAt(c).id, c]));
    const ids = orderItems(
      [...byId.keys()],
      order,
      `${this.seed}:order:${formatKey(frames, node.id)}`,
    );
    if (order.variable) {
      const shown = ids.join(',');
      const old = this.container(frames, false)?.[order.variable] ?? null;
      if (old !== shown) {
        this.write(frames, order.variable, shown);
        this.events.push({
          key: formatKey(frames, order.variable),
          oldValue: old,
          newValue: shown,
          source: 'system',
          reason: 'computed',
        });
      }
    }
    return ids.map((id) => {
      const child = byId.get(id);
      if (child === undefined) throw new Error(`Expected item ${id} among those of ${node.id}`);
      return child;
    });
  }

  private visitRoster(node: CompiledNode, frames: Frame[], depth: number) {
    const r = node.def as Roster;
    const key = formatKey(frames, r.name);
    this.restoreIfMissing(frames, r.name, key);
    const container = this.container(frames, false);
    const existing = Array.isArray(own(container, r.name))
      ? (own(container, r.name) as AnswerValue[])
      : [];
    let n: number;
    let reason: Why;
    if (r.count.type === 'fixed') {
      n = r.count.n;
      reason = { code: 'rosterFixed', params: { n }, text: `${n} fixed row(s)` };
    } else if (r.count.type === 'expression') {
      const count = must(node.rosterCount, 'the count expression of a roster node');
      const v = toNumber(this.cached(node, 'count', count, frames));
      n = v === null ? 0 : Math.max(0, Math.min(r.count.max ?? MAX_ROWS, Math.trunc(v)));
      reason = {
        code: 'rosterFrom',
        params: { n, expr: r.count.expr },
        text: `${n} row(s) from ${r.count.expr}`,
      };
    } else {
      n = Math.min(existing.length, r.count.max ?? MAX_ROWS);
      reason = { code: 'rosterAdded', params: { n }, text: `${n} row(s) added` };
    }
    this.entry(node, frames, 'active', reason, depth);
    this.resizeRows(frames, r.name, key, existing, n);
    for (let row = 1; row <= n; row++) {
      const rowFrames = [...frames, { name: r.name, row }];
      const rowSkip = { target: null as number | null, from: '' };
      for (const c of node.children) this.visit(this.nodeAt(c), rowFrames, rowSkip, depth + 1);
    }
  }

  private resizeRows(
    frames: Frame[],
    name: string,
    key: string,
    existing: AnswerValue[],
    n: number,
  ) {
    const w = this.currentWalk();
    if (existing.length === n) return;
    const container = this.container(frames, n > 0);
    const rows = existing.slice();
    if (rows.length > n) {
      for (let row = rows.length; row > n; row--) {
        const removed = rows.pop();
        const rowKey = `${key}[${row}]`;
        if (removed && typeof removed === 'object' && Object.keys(removed).length > 0) {
          this.stash[rowKey] = removed;
          w.cleared.push({ key: rowKey, value: removed });
          this.events.push({
            key: rowKey,
            oldValue: removed,
            newValue: null,
            source: 'system',
            reason: 'path_change',
          });
        }
      }
    } else {
      for (let row = rows.length + 1; row <= n; row++) {
        const rowKey = `${key}[${row}]`;
        const back = this.stash[rowKey];
        if (back !== undefined) {
          delete this.stash[rowKey];
          rows.push(back);
          w.restored.push({ key: rowKey, value: back });
          this.events.push({
            key: rowKey,
            oldValue: null,
            newValue: back,
            source: 'system',
            reason: 'path_restored',
          });
        } else rows.push({});
      }
    }
    if (container) {
      if (rows.length === 0) delete container[name];
      else container[name] = rows as AnswerValue;
    }
    const info = own(this.compiled.vars, name);
    this.invalidate(info?.rosterChain[0] ?? name);
  }

  private visitQuestion(
    node: CompiledNode,
    frames: Frame[],
    skip: { target: number | null; from: string },
    depth: number,
  ) {
    const w = this.currentWalk();
    const q = node.def as Question;
    const key = formatKey(frames, q.name);
    this.restoreIfMissing(frames, q.name, key);
    this.restoreIfMissing(frames, `${q.name}_OTHER`, formatKey(frames, `${q.name}_OTHER`));

    let value = (this.container(frames, false)?.[q.name] as Value | undefined) ?? null;
    // Answered automatically: by the link (urlParam), or by case data used as fixed or as
    // "ask only if missing". Such questions count for the logic but are never shown.
    let auto: TraceEntry['auto'];
    const setAuto = (given: AnswerValue, reason: 'url_param' | 'prefill') => {
      const v = capText(given);
      if (!jsonEqual(v, value)) {
        this.write(frames, q.name, v);
        this.events.push({
          key,
          oldValue: value as AnswerValue,
          newValue: v,
          source: 'system',
          reason,
        });
      }
      value = v;
    };
    const raw = q.urlParam && frames.length === 0 ? this.context.params?.[q.urlParam] : undefined;
    const fromLink = raw === undefined ? undefined : fromParam(q, raw);
    // A link value must pass the question's own checks (range, pattern, format, dates);
    // otherwise it is dropped and the question is asked.
    if (
      fromLink !== undefined &&
      !shapeError(node, fromLink) &&
      fitsOptions(q, questionOptions(q, this.compiled.questionnaire), fromLink) &&
      builtInChecks(node, frames, fromLink, this.checkHost()).length === 0
    ) {
      setAuto(fromLink, 'url_param');
      auto = 'urlParam';
    } else if (node.prefill && (q.prefillMode === 'fixed' || q.prefillMode === 'ifMissing')) {
      // An expression that did not parse gives no value, as everywhere else in the walk.
      const v = node.prefill.ast
        ? evaluate(node.prefill.ast, new InterviewScope(this, frames))
        : null;
      const ok = isAnswered(v) && !shapeError(node, v as AnswerValue);
      if (ok) {
        setAuto(v as AnswerValue, 'prefill');
        auto = 'prefill';
      } else if (q.prefillMode === 'fixed') auto = 'prefill';
    }
    if (auto) {
      const e = this.entry(node, frames, 'active', shownWhy(node), depth);
      e.auto = auto;
    } else if (!isAnswered(value) && node.prefill?.ast && !this.prefilled.has(key)) {
      const v = capText(
        evaluate(node.prefill.ast, new InterviewScope(this, frames)) as AnswerValue,
      );
      if (isAnswered(v) && !shapeError(node, v)) {
        this.write(frames, q.name, v);
        this.prefilled.add(key);
        this.events.push({
          key,
          oldValue: null,
          newValue: v,
          source: 'system',
          reason: 'prefill',
        });
        value = v;
      }
    }
    if (!auto) this.entry(node, frames, 'active', shownWhy(node), depth);
    if (!isAnswered(value)) return;

    for (const rule of node.endIf) {
      if (truthy(this.cached(node, `endIf:${rule.expr.src}`, rule.expr, frames))) {
        w.ended = { disposition: rule.disposition, byKey: key, reason: 'endIf' };
        return;
      }
    }
    if (frames.length === 0 && this.checkQuotas(key, (refs) => refs.includes(q.name))) return;
    for (const s of node.skips) {
      if (!truthy(this.cached(node, `skip:${s.to}:${s.expr.src}`, s.expr, frames))) continue;
      if (s.target === SKIP_END) w.skipToEnd = key;
      else if (s.target === SKIP_END_ROW) {
        skip.target = ROW_END;
        skip.from = key;
      } else if (typeof s.target === 'number') {
        skip.target = s.target;
        skip.from = key;
      }
      return;
    }
  }

  /**
   * Ends the interview when a full quota's condition holds. `reads` picks the quotas to check
   * (by their references): those reading the variable just set, or those reading none at all
   * (sample fields, mode) at the start of the walk.
   */
  private checkQuotas(byKey: string, reads: (refs: string[]) => boolean): boolean {
    if (!this.quotas) return false;
    for (const quota of this.compiled.quotas) {
      if (!quota.expr.ast || !reads(quota.expr.refs)) continue;
      if (
        truthy(evaluate(quota.expr.ast, new InterviewScope(this, []))) &&
        this.quotas.isFull(quota.id)
      ) {
        this.currentWalk().ended = {
          disposition: quota.disposition,
          byKey,
          reason: 'quota',
          quotaId: quota.id,
        };
        return true;
      }
    }
    return false;
  }

  private restoreIfMissing(frames: Frame[], name: string, key: string) {
    const back = this.stash[key];
    if (back === undefined) return;
    const current = this.container(frames, false)?.[name];
    if (current !== undefined && current !== null) return;
    delete this.stash[key];
    this.write(frames, name, back);
    this.currentWalk().restored.push({ key, value: back });
    this.events.push({
      key,
      oldValue: null,
      newValue: back,
      source: 'system',
      reason: 'path_restored',
    });
  }

  /** Marks a node (and its subtree) off the path and moves its answers to the stash. */
  private off(
    node: CompiledNode,
    frames: Frame[],
    status: EntryStatus,
    reason: Why,
    depth: number,
  ) {
    const w = this.currentWalk();
    this.entry(node, frames, status, reason, depth);
    const clear = (name: string) => {
      const c = this.container(frames, false);
      const v = own(c, name);
      if (v === undefined || v === null) return;
      const key = formatKey(frames, name);
      this.write(frames, name, null);
      if (node.kind !== 'computed') {
        this.stash[key] = v;
        w.cleared.push({ key, value: v });
      }
      this.events.push({
        key,
        oldValue: v,
        newValue: null,
        source: 'system',
        reason: 'path_change',
      });
      delete this.confirmations[key];
    };
    switch (node.kind) {
      case 'question': {
        const name = must(node.name, 'the name of a question node');
        clear(name);
        clear(`${name}_OTHER`);
        return;
      }
      case 'computed':
      case 'roster':
        clear(must(node.name, 'the name of a computed or roster node'));
        return;
      case 'section':
      case 'block': {
        // The order is recorded only while the items are shown.
        const orderVar = (node.def as Section | Block).itemOrder?.variable;
        const shown = orderVar ? own(this.container(frames, false), orderVar) : undefined;
        if (orderVar && shown !== undefined && shown !== null) {
          this.write(frames, orderVar, null);
          this.events.push({
            key: formatKey(frames, orderVar),
            oldValue: shown,
            newValue: null,
            source: 'system',
            reason: 'path_change',
          });
        }
        for (const c of node.children) this.off(this.nodeAt(c), frames, status, reason, depth + 1);
        return;
      }
      default:
        return;
    }
  }

  private reposition() {
    const firstOpen = this.path_.find(
      (e) => !this.visited.has(e.key) && !isAnswered(this.getAnswer(e.key) as Value),
    );
    this.position = firstOpen?.key ?? this.path_[this.path_.length - 1]?.key ?? null;
  }

  /** The walk in progress: set by `walk` around the visits that record into it. */
  private currentWalk(): WalkState {
    if (!this.walking) throw new Error('Expected a walk in progress');
    return this.walking;
  }

  /** A compiled node by its index (from the compiled questionnaire itself). */
  private nodeAt(index: number): CompiledNode {
    const node = this.compiled.nodes[index];
    if (!node) throw new Error(`Expected compiled node ${index}`);
    return node;
  }

  /** The compiled node of an item the walk put on the trace. */
  private nodeById(id: string): CompiledNode {
    const index = own(this.compiled.byId, id);
    if (index === undefined) throw new Error(`Expected a compiled node for item ${id}`);
    return this.nodeAt(index);
  }

  private indexOnPath(key: string | null): number {
    if (key === null) return -1;
    return this.path_.findIndex((e) => e.key === key);
  }

  private rosterAt(rosterKey: string): { frames: Frame[]; node: CompiledNode } {
    const parsed = parseKey(rosterKey);
    const info = parsed ? own(this.compiled.vars, parsed.name) : undefined;
    if (!parsed || !info || info.kind !== 'roster')
      throw new EngineError(`'${rosterKey}' is not a roster`);
    if (!this.activeKeys.has(rosterKey))
      throw new EngineError(`${rosterKey} is not on the current path`);
    return { frames: parsed.frames, node: this.nodeAt(info.node) };
  }

  // --- internals: answer checks ---------------------------------------------------

  /** The parts of this interview the built-in checks read. */
  private checkHost(): CheckHost {
    return {
      offeredSpecials: (q) => this.offeredSpecials(q),
      visibleOptions: (node, frames, key) => this.visibleOptions(node, frames, key),
      cached: (node, slot, expr, frames) => this.cached(node, slot, expr, frames),
    };
  }

  private offeredSpecials(q: Question): SpecialKind[] {
    const settings = this.compiled.questionnaire.settings;
    const out: SpecialKind[] = [];
    const offered = (kind: 'DK' | 'RF') =>
      settings.specialCodes[kind].offeredIn.includes(this.mode) ||
      (this.mode === 'CAWI' && settings.cawiShowSpecialCodes);
    if (q.allowDK !== false && offered('DK')) out.push('DK');
    if (q.allowRefused !== false && offered('RF')) out.push('RF');
    return out;
  }

  private visibleOptions(node: CompiledNode, frames: Frame[], key: string): AnswerOption[] {
    const q = node.def as Question;
    let options = questionOptions(q, this.compiled.questionnaire);
    if (node.optionFilter?.ast) {
      const ast = node.optionFilter.ast;
      options = options.filter((o) =>
        truthy(evaluate(ast, new InterviewScope(this, frames, o.code))),
      );
    }
    if (q.randomizeOptions) {
      const rnd = seededRandom(`${this.seed}:${key}`);
      const movable = options.filter((o) => !o.fixedPosition);
      for (let i = movable.length - 1; i > 0; i--) {
        const j = Math.floor(rnd() * (i + 1));
        const a = must(movable[i], 'a movable option');
        movable[i] = must(movable[j], 'a movable option');
        movable[j] = a;
      }
      let m = 0;
      options = options.map((o) => (o.fixedPosition ? o : must(movable[m++], 'a movable option')));
    }
    return options;
  }

  private syncOtherSpecify(
    node: CompiledNode,
    frames: Frame[],
    value: AnswerValue,
    source: AnswerSourceKind,
  ) {
    const q = node.def as Question;
    const others = (q.options ?? []).filter((o) => o.otherSpecify);
    if (others.length === 0) return;
    const selected = Array.isArray(value) ? value : [value];
    const stillOther = others.some((o) => selected.some((v) => looseEquals(v, o.code)));
    const otherName = `${q.name}_OTHER`;
    const current = this.container(frames, false)?.[otherName];
    if (!stillOther && current !== undefined && current !== null) {
      this.write(frames, otherName, null);
      this.events.push({
        key: formatKey(frames, otherName),
        oldValue: current,
        newValue: null,
        source,
      });
    }
  }
}

// ---------------------------------------------------------------------------

export function createInterview(
  compiled: CompiledQuestionnaire,
  opts: InterviewOptions,
): InterviewSession {
  return new InterviewSession(compiled, opts);
}

export interface VerificationResult {
  match: boolean;
  serverPath: string[];
  /** On the client path but not the server's. */
  unexpected: string[];
  /** On the server path but missing from the client's. */
  missing: string[];
  /** Answers the server would clear (off its path). */
  offPathAnswers: string[];
}

/**
 * Server-side re-run on submit: replays the submitted answers and compares the resulting path
 * with the one the client reported. Any mismatch is flagged for review.
 */
export function verifySubmission(
  compiled: CompiledQuestionnaire,
  opts: Omit<InterviewOptions, 'state'>,
  answers: Answers,
  clientPath: string[],
): VerificationResult {
  const session = new InterviewSession(compiled, { ...opts, state: { answers } });
  const serverPath = session.pathKeys();
  const server = new Set(serverPath);
  const client = new Set(clientPath);
  const offPath = session
    .drainEvents()
    .filter((e) => e.reason === 'path_change')
    .map((e) => e.key);
  const unexpected = clientPath.filter((k) => !server.has(k));
  const missing = serverPath.filter((k) => !client.has(k));
  return {
    match: unexpected.length === 0 && missing.length === 0 && offPath.length === 0,
    serverPath,
    unexpected,
    missing,
    offPathAnswers: offPath,
  };
}

// ---------------------------------------------------------------------------
