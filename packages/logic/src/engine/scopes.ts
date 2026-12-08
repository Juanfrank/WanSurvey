import type { AnswerValue, Mode } from '@wansurvey/schema';
import type { Namespace } from '../ast.js';
import type { CompiledQuestionnaire } from '../compile.js';
import type { Scope } from '../evaluator.js';
import type { Frame } from '../keys.js';
import { own, type Value } from '../values.js';
import type { InterviewContext } from './types.js';

/** What a scope reads from the interview it belongs to. */
export interface ScopeHost {
  readonly mode: Mode;
  readonly today: string;
  readonly context: InterviewContext;
  readonly compiled: CompiledQuestionnaire;
  container(frames: Frame[], create: false): Record<string, AnswerValue> | null;
  labelOf(name: string, code: Value): string | null;
}

// ---------------------------------------------------------------------------
// Scope backed by the interview
// ---------------------------------------------------------------------------

export class InterviewScope implements Scope {
  constructor(
    private readonly s: ScopeHost,
    readonly frames: Frame[],
    private readonly code?: Value,
  ) {}
  get mode() {
    return this.s.mode;
  }
  get today() {
    return this.s.today;
  }
  get(name: string): Value | undefined {
    if (this.code !== undefined && name === 'code') return this.code;
    const info = own(this.s.compiled.vars, name);
    if (!info) return undefined;
    const chain = info.rosterChain;
    for (let i = 0; i < chain.length; i++) if (this.frames[i]?.name !== chain[i]) return null;
    const container = this.s.container(this.frames.slice(0, chain.length), false);
    return own(container, name) ?? null;
  }
  namespace(ns: Namespace) {
    return this.s.context[ns];
  }
  rowIndex() {
    return this.frames.at(-1)?.row ?? null;
  }
  rowScope(rosterName: string, row: number): Scope | null {
    const info = own(this.s.compiled.vars, rosterName);
    if (!info || info.kind !== 'roster') return null;
    const depth = info.rosterChain.length;
    for (let i = 0; i < depth; i++) if (this.frames[i]?.name !== info.rosterChain[i]) return null;
    return new InterviewScope(this.s, [...this.frames.slice(0, depth), { name: rosterName, row }]);
  }
  label(name: string, code: Value) {
    return this.s.labelOf(name, code);
  }
}

/** A scope where one variable reads as a given value, to ask "what if this were the answer". */
export class OverrideScope implements Scope {
  constructor(
    private readonly base: Scope,
    private readonly name: string,
    private readonly value: Value,
  ) {}
  get mode() {
    return this.base.mode;
  }
  get today() {
    return this.base.today;
  }
  get(name: string) {
    return name === this.name ? this.value : this.base.get(name);
  }
  namespace(ns: Namespace) {
    return this.base.namespace(ns);
  }
  rowIndex() {
    return this.base.rowIndex();
  }
  rowScope(rosterName: string, row: number) {
    return this.base.rowScope(rosterName, row);
  }
  label(name: string, code: Value) {
    return this.base.label(name, code);
  }
}
