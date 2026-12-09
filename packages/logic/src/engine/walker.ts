import type { AnswerValue, Block, Question, Roster, Section } from '@wansurvey/schema';
import { must } from '@wansurvey/schema';
import { SKIP_END, SKIP_END_ROW } from '@wansurvey/schema/constants';
import { evaluate } from '../evaluator.js';
import { formatKey, type Frame } from '../keys.js';
import { questionOptions, type CompiledExpr, type CompiledNode } from '../model.js';
import { orderItems } from '../order.js';
import { isAnswered, own, toNumber, truthy, type Value } from '../values.js';
import { capText, fromParam, jsonEqual } from './answers.js';
import { MAX_ROWS, ROW_END } from './constants.js';
import { InterviewScope, type ScopeHost } from './scopes.js';
import type { SessionState, WalkState } from './state.js';
import type { EntryStatus, QuotaProvider, TraceEntry, Why } from './types.js';
import { builtInChecks, fitsOptions, shapeError, type CheckHost } from './validate.js';

/** What the walk reads from the interview besides its state. */
export interface WalkHost extends ScopeHost {
  readonly seed: string;
  readonly quotas: QuotaProvider | undefined;
  container(frames: Frame[], create: boolean): Record<string, AnswerValue> | null;
  write(frames: Frame[], name: string, value: AnswerValue): void;
  invalidate(root: string): void;
  cached(node: CompiledNode, slot: string, expr: CompiledExpr, frames: Frame[]): Value;
  nodeAt(index: number): CompiledNode;
  checkHost(): CheckHost;
}

const shownWhy = (node: CompiledNode): Why =>
  node.showIf
    ? {
        code: 'shown',
        params: { expr: node.showIf.src },
        text: `Shown: ${node.showIf.src} is true`,
      }
    : { code: 'onPath', params: {}, text: 'On path' };

/** The routing walk of one interview: decides each node's status and clears or restores answers. */
export class Walker {
  constructor(
    private readonly st: SessionState,
    private readonly h: WalkHost,
  ) {}

  /**
   * Walks the questionnaire in document order and decides each node's status. Clearing happens
   * during the walk, so later conditions never see answers that fell off the path.
   */
  walk(): WalkState {
    const w: WalkState = { entries: [], cleared: [], restored: [], ended: null, skipToEnd: null };
    this.st.walking = w;
    const roots = this.h.compiled.nodes.filter((n) => n.parent === null);
    const skip = { target: null as number | null, from: '' };
    // Quotas on sample fields alone are decided before the first question.
    const first = roots[0];
    if (first)
      this.checkQuotas(
        formatKey([], first.id),
        (refs) => !refs.some((r) => own(this.h.compiled.vars, r)),
      );
    for (const n of roots) this.visit(n, [], skip, 0);
    this.st.walking = null;
    this.st.trace = w.entries;
    this.st.path = w.entries.filter(
      (e) => e.status === 'active' && !e.auto && (e.kind === 'question' || e.kind === 'static'),
    );
    this.st.activeKeys = new Map(
      w.entries.filter((e) => e.status === 'active').map((e) => [e.key, e]),
    );
    this.st.ended = w.ended;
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
    if (node.showIf && !truthy(this.h.cached(node, 'showIf', node.showIf, frames))) {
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
    if (variants?.[this.h.mode]?.visibleInMode === false) {
      return this.off(
        node,
        frames,
        'notInMode',
        { code: 'notInMode', params: { mode: this.h.mode }, text: `Not shown in ${this.h.mode}` },
        depth,
      );
    }

    switch (node.kind) {
      case 'section':
      case 'block': {
        this.entry(node, frames, 'active', shownWhy(node), depth);
        for (const c of this.childOrder(node, frames))
          this.visit(this.h.nodeAt(c), frames, skip, depth + 1);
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
        const v = this.h.cached(node, 'formula', formula, frames);
        const value = capText((isAnswered(v) ? v : null) as AnswerValue);
        const old = this.h.container(frames, false)?.[name] ?? null;
        if (!jsonEqual(old, value)) {
          this.h.write(frames, name, value);
          this.st.events.push({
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
    const byId = new Map(node.children.map((c) => [this.h.nodeAt(c).id, c]));
    const ids = orderItems(
      [...byId.keys()],
      order,
      `${this.h.seed}:order:${formatKey(frames, node.id)}`,
    );
    if (order.variable) {
      const shown = ids.join(',');
      const old = this.h.container(frames, false)?.[order.variable] ?? null;
      if (old !== shown) {
        this.h.write(frames, order.variable, shown);
        this.st.events.push({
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
    const container = this.h.container(frames, false);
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
      const v = toNumber(this.h.cached(node, 'count', count, frames));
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
      for (const c of node.children) this.visit(this.h.nodeAt(c), rowFrames, rowSkip, depth + 1);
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
    const container = this.h.container(frames, n > 0);
    const rows = existing.slice();
    if (rows.length > n) {
      for (let row = rows.length; row > n; row--) {
        const removed = rows.pop();
        const rowKey = `${key}[${row}]`;
        if (removed && typeof removed === 'object' && Object.keys(removed).length > 0) {
          this.st.stash[rowKey] = removed;
          w.cleared.push({ key: rowKey, value: removed });
          this.st.events.push({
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
        const back = this.st.stash[rowKey];
        if (back !== undefined) {
          delete this.st.stash[rowKey];
          rows.push(back);
          w.restored.push({ key: rowKey, value: back });
          this.st.events.push({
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
    const info = own(this.h.compiled.vars, name);
    this.h.invalidate(info?.rosterChain[0] ?? name);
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

    let value = (this.h.container(frames, false)?.[q.name] as Value | undefined) ?? null;
    // Answered automatically: by the link (urlParam), or by case data used as fixed or as
    // "ask only if missing". Such questions count for the logic but are never shown.
    let auto: TraceEntry['auto'];
    const setAuto = (given: AnswerValue, reason: 'url_param' | 'prefill') => {
      const v = capText(given);
      if (!jsonEqual(v, value)) {
        this.h.write(frames, q.name, v);
        this.st.events.push({
          key,
          oldValue: value as AnswerValue,
          newValue: v,
          source: 'system',
          reason,
        });
      }
      value = v;
    };
    const raw = q.urlParam && frames.length === 0 ? this.h.context.params?.[q.urlParam] : undefined;
    const fromLink = raw === undefined ? undefined : fromParam(q, raw);
    // A link value must pass the question's own checks (range, pattern, format, dates);
    // otherwise it is dropped and the question is asked.
    if (
      fromLink !== undefined &&
      !shapeError(node, fromLink) &&
      fitsOptions(q, questionOptions(q, this.h.compiled.questionnaire), fromLink) &&
      builtInChecks(node, frames, fromLink, this.h.checkHost()).length === 0
    ) {
      setAuto(fromLink, 'url_param');
      auto = 'urlParam';
    } else if (node.prefill && (q.prefillMode === 'fixed' || q.prefillMode === 'ifMissing')) {
      // An expression that did not parse gives no value, as everywhere else in the walk.
      const v = node.prefill.ast
        ? evaluate(node.prefill.ast, new InterviewScope(this.h, frames))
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
    } else if (!isAnswered(value) && node.prefill?.ast && !this.st.prefilled.has(key)) {
      const v = capText(
        evaluate(node.prefill.ast, new InterviewScope(this.h, frames)) as AnswerValue,
      );
      if (isAnswered(v) && !shapeError(node, v)) {
        this.h.write(frames, q.name, v);
        this.st.prefilled.add(key);
        this.st.events.push({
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
      if (truthy(this.h.cached(node, `endIf:${rule.expr.src}`, rule.expr, frames))) {
        w.ended = { disposition: rule.disposition, byKey: key, reason: 'endIf' };
        return;
      }
    }
    if (frames.length === 0 && this.checkQuotas(key, (refs) => refs.includes(q.name))) return;
    for (const s of node.skips) {
      if (!truthy(this.h.cached(node, `skip:${s.to}:${s.expr.src}`, s.expr, frames))) continue;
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
    if (!this.h.quotas) return false;
    for (const quota of this.h.compiled.quotas) {
      if (!quota.expr.ast || !reads(quota.expr.refs)) continue;
      if (
        truthy(evaluate(quota.expr.ast, new InterviewScope(this.h, []))) &&
        this.h.quotas.isFull(quota.id)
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
    const back = this.st.stash[key];
    if (back === undefined) return;
    const current = this.h.container(frames, false)?.[name];
    if (current !== undefined && current !== null) return;
    delete this.st.stash[key];
    this.h.write(frames, name, back);
    this.currentWalk().restored.push({ key, value: back });
    this.st.events.push({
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
      const c = this.h.container(frames, false);
      const v = own(c, name);
      if (v === undefined || v === null) return;
      const key = formatKey(frames, name);
      this.h.write(frames, name, null);
      if (node.kind !== 'computed') {
        this.st.stash[key] = v;
        w.cleared.push({ key, value: v });
      }
      this.st.events.push({
        key,
        oldValue: v,
        newValue: null,
        source: 'system',
        reason: 'path_change',
      });
      delete this.st.confirmations[key];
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
        const shown = orderVar ? own(this.h.container(frames, false), orderVar) : undefined;
        if (orderVar && shown !== undefined && shown !== null) {
          this.h.write(frames, orderVar, null);
          this.st.events.push({
            key: formatKey(frames, orderVar),
            oldValue: shown,
            newValue: null,
            source: 'system',
            reason: 'path_change',
          });
        }
        for (const c of node.children)
          this.off(this.h.nodeAt(c), frames, status, reason, depth + 1);
        return;
      }
      default:
        return;
    }
  }

  /** The walk in progress: set by `walk` around the visits that record into it. */
  private currentWalk(): WalkState {
    if (!this.st.walking) throw new Error('Expected a walk in progress');
    return this.st.walking;
  }
}
