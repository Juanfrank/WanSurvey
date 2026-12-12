import type { AnswerValue, Answers, Mode } from '@wansurvey/schema';
import type { CompiledNode } from '../model.js';
import type { Frame } from '../keys.js';

/**
 * What an interview knows besides its answers. Each part may be absent or undefined: contexts
 * come from parsed scenarios and stored interviews, whose optional members may hold undefined.
 */
export interface InterviewContext {
  case?: Record<string, unknown> | undefined;
  interviewer?: Record<string, unknown> | undefined;
  project?: Record<string, unknown> | undefined;
  respondent?: Record<string, unknown> | undefined;
  /** The link's parameters (`?sede=2`); questions with that `urlParam` take them. */
  params?: Record<string, string> | undefined;
}

/** Answers quota questions; the server counts completes per cell. */
export interface QuotaProvider {
  isFull(quotaId: string): boolean;
}

export interface InterviewState {
  answers: Answers;
  /** Values cleared by a path change, restored automatically if the path returns. */
  stash: Record<string, AnswerValue>;
  /** Soft-check confirmations per answer key. */
  confirmations: Record<string, string[]>;
  visited: string[];
  /** Keys whose prefill has been applied (so clearing a prefilled answer sticks). */
  prefilled: string[];
  position: string | null;
  completed: boolean;
  language: string;
}

export interface InterviewOptions {
  mode: Mode;
  language?: string;
  context?: InterviewContext;
  /** Clock; only the date part is used by today(). Fixed per session for determinism. */
  now?: () => Date;
  /** Seed for option randomisation, normally the interview id. */
  seed?: string;
  quotas?: QuotaProvider;
  state?: Partial<InterviewState>;
}

export type EntryStatus = 'active' | 'hidden' | 'skipped' | 'notInMode' | 'ended';

export interface TraceEntry {
  key: string;
  id: string;
  kind: CompiledNode['kind'];
  status: EntryStatus;
  /** Human-readable reason for the status (English), for the designer's path tracer. */
  reason: string;
  /** The same reason as a code and values, for a translated tracer (e.g. `hidden`, `{ expr }`). */
  why: Why;
  depth: number;
  frames: Frame[];
  /**
   * Answered by the system (a link parameter or fixed case data): it counts for the logic and
   * keeps its value, but is not shown or navigable.
   */
  auto?: 'urlParam' | 'prefill';
}

/** Why a node is on or off the path. `text` is the English wording. */
export interface Why {
  code:
    | 'onPath'
    | 'shown'
    | 'computed'
    | 'rosterFixed'
    | 'rosterFrom'
    | 'rosterAdded'
    | 'ended'
    | 'skippedToEnd'
    | 'skippedBy'
    | 'hidden'
    | 'notInMode';
  params: Record<string, string | number>;
  text: string;
}

export type AnswerSourceKind = 'interviewer' | 'respondent' | 'reviewer' | 'system';

export interface ChangeEvent {
  key: string;
  oldValue: AnswerValue;
  newValue: AnswerValue;
  source: AnswerSourceKind;
  reason?:
    | 'path_change'
    | 'path_restored'
    | 'prefill'
    | 'prefill_restored'
    | 'url_param'
    | 'computed'
    | 'row_removed'
    | 'roster_resized';
}

export interface EndState {
  disposition: string;
  byKey: string;
  reason: 'endIf' | 'quota';
  quotaId?: string;
}

export interface ChangeResult {
  ok: boolean;
  error?: string;
  /** Answers removed because they fell off the path. */
  cleared: { key: string; value: AnswerValue }[];
  /** Answers brought back because the path returned to them. */
  restored: { key: string; value: AnswerValue }[];
  ended: EndState | null;
}

export interface ValidationMessage {
  ruleId: string;
  severity: 'error' | 'warning';
  /** English text for built-in checks; localised, piped text for the questionnaire's own rules. */
  message: string;
  /** Built-in check: clients translate it by `ruleId` with `params`. */
  builtIn: boolean;
  params?: Record<string, string | number>;
  confirmed?: boolean;
}

export interface ValidationResult {
  errors: ValidationMessage[];
  warnings: ValidationMessage[];
  /** True when there are no errors and every warning is confirmed. */
  canProceed: boolean;
}

/** Where an answer would take the interview (for interviewers: "skips to …", "ends …"). */
export type Route =
  | { kind: 'next' }
  | { kind: 'skip'; to: string; name: string }
  | { kind: 'finish' }
  | { kind: 'endRow' }
  | { kind: 'end'; disposition: string };

export interface RenderedOption {
  code: string | number;
  label: string;
  exclusive?: boolean;
  otherSpecify?: boolean;
}

export interface NavigationResult {
  ok: boolean;
  key: string | null;
  done?: boolean;
  validation?: ValidationResult;
}

export class EngineError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EngineError';
  }
}

/** Where scripts are wanted; `item` takes the answer key on screen. */
export type ScriptQuery =
  | { at: 'start' }
  | { at: 'end' }
  | { at: 'section'; sectionId: string }
  | { at: 'item'; key: string }
  | { at: 'callOutcome'; outcome: string };
