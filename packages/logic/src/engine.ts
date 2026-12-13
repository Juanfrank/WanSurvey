import type {
  AnswerOption,
  Answers,
  AnswerValue,
  LocalizedText,
  Mode,
  Question,
  Questionnaire,
  Roster,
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
import { renderTemplate } from './piping.js';
import {
  own,
  isAnswered,
  isSpecial,
  isoDate,
  looseEquals,
  special,
  truthy,
  type Value,
} from './values.js';
import {
  fail,
  jsonEqual,
  normaliseEmpty,
  pickLanguage,
  structuredCloneJson,
  tidyBlanks,
} from './engine/answers.js';
import { MAX_ROWS } from './engine/constants.js';
import { InterviewScope, OverrideScope } from './engine/scopes.js';
import {
  EngineError,
  type ChangeEvent,
  type ChangeResult,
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
  type AnswerSourceKind,
} from './engine/types.js';
import { Walker } from './engine/walker.js';
import type { SessionState } from './engine/state.js';
import { DEFAULT_MESSAGES, builtInChecks, shapeError, type CheckHost } from './engine/validate.js';

export * from './engine/types.js';
export { tidyBlanks, respondentFromCase } from './engine/answers.js';

// ---------------------------------------------------------------------------
// The session
// ---------------------------------------------------------------------------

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

  private readonly seed: string;
  private readonly quotas: QuotaProvider | undefined;
  private readonly st: SessionState;
  private readonly walker: Walker;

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
    const given = opts.state ?? {};
    this.language = opts.language ?? given.language ?? q.defaultLanguage;
    this.st = {
      answers: structuredCloneJson(given.answers ?? {}),
      stash: structuredCloneJson(given.stash ?? {}),
      confirmations: structuredCloneJson(given.confirmations ?? {}),
      visited: new Set(given.visited ?? []),
      prefilled: new Set(given.prefilled ?? []),
      position: given.position ?? null,
      completed: given.completed ?? false,
      trace: [],
      path: [],
      activeKeys: new Map(),
      ended: null,
      events: [],
      cache: new Map(),
      walking: null,
    };
    this.walker = new Walker(this.st, {
      mode: this.mode,
      today: this.today,
      context: this.context,
      compiled: this.compiled,
      seed: this.seed,
      quotas: this.quotas,
      container: (frames, create) => this.container(frames, create),
      labelOf: (name, code) => this.labelOf(name, code),
      write: (frames, name, value) => this.write(frames, name, value),
      invalidate: (root) => this.invalidate(root),
      cached: (node, slot, expr, frames) => this.cached(node, slot, expr, frames),
      nodeAt: (index) => this.nodeAt(index),
      checkHost: () => this.checkHost(),
    });
    this.walker.walk();
    if (this.st.position === null && !this.st.completed)
      this.st.position = this.st.path[0]?.key ?? null;
  }

  // --- state access ----------------------------------------------------------

  getAnswers(): Answers {
    return structuredCloneJson(this.st.answers);
  }

  getAnswer(key: string): AnswerValue {
    const k = parseKey(key);
    if (!k) return null;
    return this.container(k.frames, false)?.[k.name] ?? null;
  }

  state(): InterviewState {
    return {
      answers: structuredCloneJson(this.st.answers),
      stash: structuredCloneJson(this.st.stash),
      confirmations: structuredCloneJson(this.st.confirmations),
      visited: [...this.st.visited],
      prefilled: [...this.st.prefilled],
      position: this.st.position,
      completed: this.st.completed,
      language: this.language,
    };
  }

  /** Every node with its status and the reason (path tracer). */
  trace(): TraceEntry[] {
    return this.st.trace;
  }

  /** Navigable items (questions and static texts) currently on the path, in order. */
  path(): TraceEntry[] {
    return this.st.path;
  }

  pathKeys(): string[] {
    return this.st.path.map((e) => e.key);
  }

  /** Change events since the last drain (for AnswerEvent / audit). */
  drainEvents(): ChangeEvent[] {
    const e = this.st.events;
    this.st.events = [];
    return e;
  }

  currentKey(): string | null {
    return this.st.completed ? null : this.st.position;
  }

  endState(): EndState | null {
    return this.st.ended;
  }

  status() {
    const questions = this.st.path.filter((e) => e.kind === 'question');
    // Optional questions count as done once passed.
    const answered = questions.filter(
      (e) =>
        isAnswered(this.getAnswer(e.key) as Value) ||
        (this.st.visited.has(e.key) && (this.nodeById(e.id).def as Question).required === false),
    ).length;
    return {
      state: this.st.completed ? (this.st.ended ? 'ended' : 'completed') : 'in_progress',
      disposition: this.st.completed ? (this.st.ended?.disposition ?? 'COMPLETE') : null,
      answered,
      total: questions.length,
      /** Progress over the estimated path (not item count). */
      progress: questions.length === 0 ? 1 : answered / questions.length,
    } as const;
  }

  /**
   * How much of the interview was answered, for the AAPOR complete / partial / break-off
   * thresholds (`interviewOutcome` in @wansurvey/schema). Applicable: the questions on the path
   * as the routing leaves it with the answers given (a skipped question is not applicable), less
   * those answered "not applicable". Answered: with anything other than a refusal, so "don't
   * know" counts (AAPOR: "answered with other than a refusal or no answer").
   */
  completeness(): { applicable: number; answered: number } {
    let applicable = 0;
    let answered = 0;
    for (const e of this.st.path) {
      if (e.kind !== 'question') continue;
      const v = this.getAnswer(e.key);
      if (isSpecial(v) && v.$special === 'NA') continue;
      applicable++;
      if (isAnswered(v) && !(isSpecial(v) && v.$special === 'RF')) answered++;
    }
    return { applicable, answered };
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
    const active = this.st.activeKeys.get(questionKey);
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
      return { ok: true, cleared: [], restored: [], ended: this.st.ended };

    this.write(parsed.frames, parsed.name, normalised);
    delete this.st.stash[key];
    delete this.st.confirmations[key];
    this.st.events.push({ key, oldValue: old, newValue: normalised, source });
    // Deselecting an other-specify option clears its text.
    if (info.kind === 'question') this.syncOtherSpecify(node, parsed.frames, normalised, source);
    this.st.completed = false;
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
    const from = this.st.events.length;
    const r = this.setAnswer(key, v, source);
    const ev = this.st.events.slice(from).find((e) => e.key === key && !e.reason);
    if (r.ok && ev) ev.reason = 'prefill_restored';
    return r;
  }

  confirmWarning(key: string, ruleId: string): void {
    const list = (this.st.confirmations[key] ??= []);
    if (!list.includes(ruleId)) list.push(ruleId);
  }

  /** Takes back a confirmed warning: it blocks Next again until confirmed or fixed. */
  unconfirmWarning(key: string, ruleId: string): void {
    const list = this.st.confirmations[key];
    if (!list) return;
    const rest = list.filter((r) => r !== ruleId);
    if (rest.length) this.st.confirmations[key] = rest;
    else delete this.st.confirmations[key];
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
    this.st.events.push({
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
    this.st.events.push({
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
    this.st.cache.clear();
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
    const entry = this.st.activeKeys.get(key);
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
          const confirmed = (this.st.confirmations[key] ?? []).includes(rule.id);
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
    if (this.st.completed) return { ok: true, key: null, done: true };
    const idx = this.indexOnPath(this.st.position);
    if (idx === -1) {
      // Nothing to ask (e.g. a full quota on sample fields ended it before the first question).
      if (this.st.path.length === 0) {
        this.st.completed = true;
        return { ok: true, key: null, done: true };
      }
      this.reposition();
      return { ok: false, key: this.st.position };
    }
    const key = must(this.st.position, 'the position, found on the path');
    const validation = this.validate(key);
    if (!validation.canProceed) return { ok: false, key, validation };
    this.st.visited.add(key);
    const nextEntry = this.st.path[idx + 1];
    if (!nextEntry) {
      this.st.completed = true;
      return { ok: true, key: null, done: true, validation };
    }
    this.st.position = nextEntry.key;
    return { ok: true, key: this.st.position, validation };
  }

  prev(): NavigationResult {
    if (this.st.completed) {
      this.st.completed = false;
      this.st.position = this.st.path[this.st.path.length - 1]?.key ?? null;
      return { ok: true, key: this.st.position };
    }
    const idx = this.indexOnPath(this.st.position);
    if (idx <= 0) return { ok: false, key: this.st.position };
    this.st.position = must(this.st.path[idx - 1], 'the previous item on the path').key;
    return { ok: true, key: this.st.position };
  }

  /** Back to any answered/visited item; forward only to items already visited on this path. */
  canJumpTo(key: string): boolean {
    const target = this.indexOnPath(key);
    if (target === -1) return false;
    const current = this.st.completed ? this.st.path.length : this.indexOnPath(this.st.position);
    if (target <= current) return true;
    return this.st.visited.has(key);
  }

  jumpTo(key: string): NavigationResult {
    if (!this.canJumpTo(key)) return { ok: false, key: this.st.position };
    this.st.completed = false;
    this.st.position = key;
    return { ok: true, key };
  }

  // --- presentation helpers ---------------------------------------------------

  /** Question/static text for the active mode and language, with pipes resolved. */
  text(key: string, field: 'text' | 'interviewerInstruction' | 'helpText' = 'text'): string | null {
    const entry = this.st.activeKeys.get(key);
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
      anchor.at === 'item' ? (this.st.activeKeys.get(anchor.key)?.frames ?? []) : ([] as Frame[]);
    const itemId = anchor.at === 'item' ? this.st.activeKeys.get(anchor.key)?.id : undefined;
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
    const entry = this.st.activeKeys.get(key);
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
    const entry = this.st.activeKeys.get(key);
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
    const entry = this.st.activeKeys.get(key);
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

  /**
   * The label of a row of a grid question (a grid's answer is `{ row code: column code }`), in
   * the interview's language; null when the variable is not a grid or has no such row.
   */
  rowLabelOf(name: string, row: string): string | null {
    const info = own(this.compiled.vars, name);
    if (!info || info.kind !== 'question') return null;
    const q = this.nodeAt(info.node).def as Question;
    const found = q.rows?.find((r) => String(r.code) === row);
    return found
      ? pickLanguage(found.label, this.language, this.compiled.questionnaire.defaultLanguage)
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
    let obj: Record<string, AnswerValue> = this.st.answers;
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
    for (const n of own(this.compiled.dependents, root) ?? []) this.st.cache.delete(n);
  }

  private cached(node: CompiledNode, slot: string, expr: CompiledExpr, frames: Frame[]): Value {
    if (!expr.ast) return null;
    let m = this.st.cache.get(node.index);
    if (!m) {
      m = new Map();
      this.st.cache.set(node.index, m);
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
    const w = this.walker.walk();
    if (this.st.position !== null && !this.st.activeKeys.has(this.st.position)) this.reposition();
    return { ok: true, cleared: w.cleared, restored: w.restored, ended: w.ended };
  }

  private reposition() {
    const firstOpen = this.st.path.find(
      (e) => !this.st.visited.has(e.key) && !isAnswered(this.getAnswer(e.key) as Value),
    );
    this.st.position = firstOpen?.key ?? this.st.path[this.st.path.length - 1]?.key ?? null;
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
    return this.st.path.findIndex((e) => e.key === key);
  }

  private rosterAt(rosterKey: string): { frames: Frame[]; node: CompiledNode } {
    const parsed = parseKey(rosterKey);
    const info = parsed ? own(this.compiled.vars, parsed.name) : undefined;
    if (!parsed || !info || info.kind !== 'roster')
      throw new EngineError(`'${rosterKey}' is not a roster`);
    if (!this.st.activeKeys.has(rosterKey))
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
      this.st.events.push({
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
