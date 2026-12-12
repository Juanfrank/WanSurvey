import { isAnswered, isSpecial, type CompiledQuestionnaire } from '@wansurvey/logic';
import { must, type Question, type ReviewSettings } from '@wansurvey/schema';
import { createHash } from 'node:crypto';
import { baseName } from '../common/text.js';

/** Quality flags on a submitted interview (R3). Absent keys are not flagged. */
export interface Flags {
  /** Average active time per answered question below the threshold (ms per question). */
  speeding?: number;
  /** Variables answered with the same code across too many rows or items in a row. */
  straightlining?: string[];
  /** Soft warnings the interviewer confirmed to go on. */
  warningsOverridden?: number;
  /** "Other, specify" texts given. */
  otherText?: number;
  /** PAPI double-entry differences found. */
  doubleEntry?: number;
  /** Questions answered far faster than the project's median: how many of how many timed. */
  shortPages?: { short: number; of: number };
  /** Interviews of the same interviewer started within a few metres of this one (this included). */
  positionCluster?: { interviews: number; metres: number };
  /** Metres between the interview's position and the case's geocoded address. */
  farFromAddress?: { metres: number };
  /** Metres between where the interview started and where it ended (face to face). */
  positionMoved?: { metres: number };
  /**
   * The same interviewer's interview whose answers this one's match most: the share (%) of
   * the questions answered in either that have the same answer in both, of how many.
   */
  nearDuplicate?: { percent: number; of: number; interview: string };
  /** Sum of the weights of the fired risk flags (0–100+); the reviewer sees the flags as reasons. */
  risk?: number;
}

export const FLAG_KINDS = [
  'speeding',
  'straightlining',
  'warningsOverridden',
  'otherText',
  'doubleEntry',
  'shortPages',
  'positionCluster',
  'farFromAddress',
  'positionMoved',
  'nearDuplicate',
] as const;
export type FlagKind = (typeof FLAG_KINDS)[number];

/** Answer keys whose base variable is a question of `type`, in path order. */
function questionVars(compiled: CompiledQuestionnaire) {
  const out = new Map<string, Question>();
  for (const n of compiled.nodes)
    if (n.kind === 'question') out.set((n.def as Question).name, n.def as Question);
  return out;
}

// The last dotted part, without row numbers: `HH[1].AGE` is `AGE`.

/**
 * Completes of the same questionnaire version and mode needed before an interview's length is
 * compared with their median: fewer say little about the usual length.
 */
export const MIN_MEDIAN_SAMPLE = 20;

/** The median active time of recent completes of the same version and mode, and how many. */
export interface DurationMedian {
  n: number;
  medianMs: number;
}

export function computeFlags(input: {
  compiled: CompiledQuestionnaire;
  answers: Record<string, unknown>;
  /** Answer keys on the path, in order. */
  path: string[];
  activeMs: number;
  warningsConfirmed: number;
  doubleEntryDifferences?: number;
  settings: ReviewSettings;
  /** The interview reached the end as a complete (its length can be compared with others'). */
  complete?: boolean;
  /** Other completes of the version and mode, for the speeding check; null: not known. */
  durationMedian?: DurationMedian | null;
}): Flags {
  const { compiled, answers, path, settings } = input;
  const flags: Flags = {};
  const qs = questionVars(compiled);
  const onPath = path.filter((k) => qs.has(baseName(k)) && isAnswered(answers[k]));

  // Speeding. A complete is compared with the median length of the same version and mode
  // (routing, rosters and the mode's pace make a fixed time per question too strict for some
  // questionnaires and too loose for others); until there are enough completes, and for other
  // results, the active time spread over answered questions counts. The flag holds the time
  // per question either way.
  if (onPath.length >= 3 && input.activeMs > 0) {
    const per = Math.round(input.activeMs / onPath.length);
    const m = input.durationMedian;
    const byMedian =
      input.complete &&
      settings.speedingMedianPercent > 0 &&
      m &&
      m.n >= MIN_MEDIAN_SAMPLE &&
      m.medianMs > 0
        ? input.activeMs < (m.medianMs * settings.speedingMedianPercent) / 100
        : null;
    if (byMedian ?? per < settings.speedingMsPerQuestion) flags.speeding = per;
  }

  // Straight-lining: a grid with every row on the same code, or a run of single-choice
  // questions sharing an answer set and the same code.
  const lined: string[] = [];
  for (const k of onPath) {
    const q = must(qs.get(baseName(k)), `the question of ${k}`);
    const v = answers[k];
    if (q.type === 'grid' && v && typeof v === 'object' && !Array.isArray(v)) {
      const codes = Object.values(v as Record<string, unknown>).filter((x) => !isSpecial(x));
      if (codes.length >= settings.straightlineMinItems && new Set(codes.map(String)).size === 1)
        lined.push(k);
    }
  }
  let run: string[] = [];
  let runSet: string | null = null;
  let runCode: string | null = null;
  const closeRun = () => {
    if (run.length >= settings.straightlineMinItems) lined.push(...run);
    run = [];
    runSet = null;
    runCode = null;
  };
  for (const k of onPath) {
    const q = must(qs.get(baseName(k)), `the question of ${k}`);
    const set = q.type === 'single' && q.answerSetId ? q.answerSetId : null;
    const v = answers[k];
    const code = set && !isSpecial(v) ? String(v) : null;
    if (set && code !== null && set === runSet && code === runCode) run.push(k);
    else {
      closeRun();
      if (set && code !== null) {
        run = [k];
        runSet = set;
        runCode = code;
      }
    }
  }
  closeRun();
  if (lined.length) flags.straightlining = lined;

  if (input.warningsConfirmed > 0) flags.warningsOverridden = input.warningsConfirmed;
  const others = Object.entries(answers).filter(
    ([k, v]) => /_OTHER$/.test(baseName(k)) && typeof v === 'string' && v.trim(),
  ).length;
  if (others) flags.otherText = others;
  if (input.doubleEntryDifferences) flags.doubleEntry = input.doubleEntryDifferences;
  return flags;
}

/** Picks an interview for the random review sample: stable for the same id (R2). */
export function inSample(interviewId: string, percent: number): boolean {
  if (percent <= 0) return false;
  if (percent >= 100) return true;
  const h = createHash('sha256').update(interviewId).digest().readUInt32BE(0);
  return h % 100 < percent;
}
