import type { CallOutcome, ExitReason } from '@wansurvey/schema';

export interface Script {
  id: string;
  text: string;
}

export interface CallRow {
  id: string;
  startedAt: string;
  endedAt: string | null;
  outcome: CallOutcome | null;
  disposition: string | null;
  callbackAt: string | null;
  numberMasked: string | null;
  connectedMs: number | null;
  note: string | null;
  interviewer: string | null;
}

export interface Served {
  attempt: { id: string; startedAt: string; outcome: string | null; interviewId: string | null };
  case: {
    id: string;
    externalId: string;
    attempts: number;
    timezone: string;
    sample: Record<string, unknown>;
    /** Labels of the sample fields that have one. */
    fieldLabels?: Record<string, string>;
  };
  /**
   * The case's numbers, read masked (the last digits); `dial` is the `tel:` link that hands the
   * whole number to the phone.
   */
  phones: { id: string; masked: string; dial: string; label: string | null }[];
  history: CallRow[];
  callingHours: { from: string; to: string };
  earlyExit: { reasons: ExitReason[]; required: boolean };
  questionnaires: { id: string; name: string }[];
  questionnaireId: string | null;
  scripts: { intro: Script[]; outcomes: Record<string, Script[]> } | null;
}

export interface Callback {
  caseId: string;
  externalId: string;
  at: string;
  due: boolean;
  mine: boolean;
  /** The caller made this one the next to call. */
  pinned: boolean;
  forUserName: string | null;
  timezone: string;
  kind: 'callback' | 'appointment';
  bookedBy: string | null;
  note: string | null;
  attempts: number;
  callableNow: boolean;
  reason: string | null;
}

export interface Shift {
  calls: number;
  contacts: number;
  completes: number;
  talkMs: number;
}

/** What the queue would serve next, or why nothing; a preview that holds nothing (19). */
export interface Peek {
  next: {
    kind: 'open' | 'pinned' | 'callback' | 'new' | 'retry';
    externalId: string;
    attempts: number;
    at: string | null;
  } | null;
  reason: string | null;
  nextAt: string | null;
  /** Out of calling hours: when the first case's hours open, and the hours (respondent time). */
  opensAt?: string | null;
  hours?: { from: string; to: string } | null;
}
