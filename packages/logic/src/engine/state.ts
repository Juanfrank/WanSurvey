import type { Answers, AnswerValue } from '@wansurvey/schema';
import type { Value } from '../values.js';
import type { ChangeEvent, ChangeResult, EndState, TraceEntry } from './types.js';

/** What one routing walk records while it runs. */
export interface WalkState {
  entries: TraceEntry[];
  cleared: ChangeResult['cleared'];
  restored: ChangeResult['restored'];
  ended: EndState | null;
  skipToEnd: string | null;
}

/**
 * Everything that changes during an interview. The session owns one and hands it to the walker,
 * so both read and write the same fields.
 */
export interface SessionState {
  answers: Answers;
  /** Answers moved off the path, kept so they come back if the path does. */
  stash: Record<string, AnswerValue>;
  confirmations: Record<string, string[]>;
  visited: Set<string>;
  prefilled: Set<string>;
  position: string | null;
  completed: boolean;
  /** The last walk's trace: every node with its status. */
  trace: TraceEntry[];
  /** Navigable items currently on the path, in order. */
  path: TraceEntry[];
  activeKeys: Map<string, TraceEntry>;
  ended: EndState | null;
  events: ChangeEvent[];
  /** Dependency-graph cache: node index → (slot|frames → value). */
  cache: Map<number, Map<string, Value>>;
  /** The walk in progress, while there is one. */
  walking: WalkState | null;
}
