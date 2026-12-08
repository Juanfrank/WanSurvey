import type { Span } from '../ast.js';
import type { Model } from '../model.js';
import type { MessageRef } from '../typecheck.js';

export interface Diagnostic {
  severity: 'error' | 'warning';
  code: string;
  /** English text; `msg` identifies the translatable message. */
  message: string;
  msg?: MessageRef;
  itemId?: string;
  field?: string;
  span?: Span;
}

export interface AnalysisResult {
  model: Model;
  diagnostics: Diagnostic[];
  canPublish: boolean;
}
