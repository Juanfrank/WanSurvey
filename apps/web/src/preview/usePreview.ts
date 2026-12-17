import { SAMPLES } from '@wansurvey/fixtures';
import {
  analyze,
  compile,
  createInterview,
  interviewOutcome,
  type CompiledQuestionnaire,
  type Diagnostic,
  type InterviewContext,
  type InterviewSession,
  type InterviewState,
} from '@wansurvey/logic';
import { Questionnaire, type AnswerValue, type Mode, type Scenario, must } from '@wansurvey/schema';
import { useCallback, useEffect, useMemo, useState } from 'react';

export type Source =
  | { kind: 'sample'; id: string }
  | { kind: 'json'; text: string; name: string }
  /** A questionnaire object already in memory (the designer's draft). */
  | { kind: 'draft'; questionnaire: unknown; name: string };

export interface Loaded {
  questionnaire: Questionnaire | null;
  /** Zod format problems, when the JSON is not a questionnaire at all. */
  schemaIssues: string[];
  jsonError: string | null;
  diagnostics: Diagnostic[];
  compiled: CompiledQuestionnaire | null;
}

export type Step = Scenario['steps'][number];

const todayIso = () => new Date().toISOString().slice(0, 10);

export const DEFAULT_CONTEXT: InterviewContext = {
  case: { city: 'Lima', region: 1 },
  respondent: { firstName: 'Rosa' },
  interviewer: { firstName: 'Juan' },
};

/** Validates (Zod), analyses and compiles a questionnaire in the browser. */
export function loadSource(source: Source): Loaded {
  const empty: Loaded = {
    questionnaire: null,
    schemaIssues: [],
    jsonError: null,
    diagnostics: [],
    compiled: null,
  };
  let raw: unknown;
  if (source.kind === 'sample') {
    raw = SAMPLES.find((s) => s.id === source.id)?.questionnaire;
  } else if (source.kind === 'draft') {
    raw = source.questionnaire;
  } else {
    try {
      raw = JSON.parse(source.text);
    } catch (e) {
      return { ...empty, jsonError: (e as Error).message };
    }
  }
  const parsed = Questionnaire.safeParse(raw);
  if (!parsed.success) {
    return {
      ...empty,
      schemaIssues: parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`),
    };
  }
  const { diagnostics, canPublish } = analyze(parsed.data);
  return {
    ...empty,
    questionnaire: parsed.data,
    diagnostics,
    compiled: canPublish ? compile(parsed.data) : null,
  };
}

export interface RunOptions {
  mode: Mode;
  language: string;
  today: string;
  context: InterviewContext;
  quotasFull: string[];
}

function newSession(
  compiled: CompiledQuestionnaire,
  o: RunOptions,
  from?: InterviewSession | InterviewState,
): InterviewSession {
  const full = new Set(o.quotasFull);
  const state = from && 'state' in from && typeof from.state === 'function' ? from.state() : from;
  return createInterview(compiled, {
    mode: o.mode,
    language: o.language,
    context: o.context,
    now: () => new Date(`${o.today}T12:00:00Z`),
    seed: 'preview',
    quotas: { isFull: (id) => full.has(id) },
    ...(state ? { state: { ...(state as InterviewState), language: o.language } } : {}),
  });
}

// --- the run in progress, kept in the browser --------------------------------------------

const SAVED_PREFIX = 'ws.preview.';

/** Where a run is kept: per questionnaire (id and content) and per mode. */
export function savedRunKey(compiled: CompiledQuestionnaire, mode: Mode): string {
  // The hash changes with the questionnaire's content: a changed questionnaire never gets old
  // answers.
  return `${SAVED_PREFIX}${compiled.questionnaire.id}.${compiled.hash}.${mode}`;
}

/** What is kept of a run: the interview's state, the steps (for scenarios) and its options. */
interface SavedRun {
  v: 1;
  state: InterviewState;
  steps: Step[];
  language: string;
  context: InterviewContext;
  quotasFull: string[];
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const isStringList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((x) => typeof x === 'string');

/** The kept run, or null when there is none or it is not readable (old or damaged data). */
export function readSavedRun(key: string): SavedRun | null {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (!isRecord(raw) || raw.v !== 1) return null;
    const st = raw.state;
    if (
      !isRecord(st) ||
      !isRecord(st.answers) ||
      !isRecord(st.stash) ||
      !isRecord(st.confirmations) ||
      !isStringList(st.visited) ||
      !isStringList(st.prefilled) ||
      !(st.position === null || typeof st.position === 'string') ||
      typeof st.completed !== 'boolean' ||
      typeof raw.language !== 'string' ||
      !isRecord(raw.context) ||
      !isStringList(raw.quotasFull) ||
      !Array.isArray(raw.steps)
    )
      return null;
    return raw as unknown as SavedRun;
  } catch {
    return null;
  }
}

function writeSavedRun(compiled: CompiledQuestionnaire, mode: Mode, run: SavedRun | null) {
  const key = savedRunKey(compiled, mode);
  try {
    if (!run) {
      localStorage.removeItem(key);
      return;
    }
    // Runs of an earlier version of the same questionnaire in this mode are of no use now.
    const id = `${SAVED_PREFIX}${compiled.questionnaire.id}.`;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      const rest = k?.startsWith(id) ? k.slice(id.length).split('.') : [];
      if (k && k !== key && rest.length === 2 && rest[1] === mode) localStorage.removeItem(k);
    }
    localStorage.setItem(key, JSON.stringify(run));
  } catch {
    /* storage unavailable or full: the run just is not kept */
  }
}

/** Removes the kept runs of a questionnaire, in every mode (the restart). */
function clearSavedRuns(compiled: CompiledQuestionnaire) {
  try {
    const prefix = `${SAVED_PREFIX}${compiled.questionnaire.id}.${compiled.hash}.`;
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith(prefix)) localStorage.removeItem(k);
    }
  } catch {
    /* storage unavailable */
  }
}

interface Started {
  options: RunOptions;
  session: InterviewSession | null;
  steps: Step[];
}

/** A new run, or the one kept in the browser for this questionnaire and mode. */
function start(compiled: CompiledQuestionnaire | null, options: RunOptions): Started {
  if (!compiled) return { options, session: null, steps: [] };
  const saved = readSavedRun(savedRunKey(compiled, options.mode));
  if (saved) {
    const restored: RunOptions = {
      ...options,
      language: compiled.questionnaire.languages.includes(saved.language)
        ? saved.language
        : options.language,
      context: saved.context,
      quotasFull: saved.quotasFull,
    };
    try {
      return {
        options: restored,
        session: newSession(compiled, restored, saved.state),
        steps: saved.steps,
      };
    } catch {
      /* not a state of this questionnaire: start over */
    }
  }
  return { options, session: newSession(compiled, options), steps: [] };
}

const isFresh = (session: InterviewSession) => {
  const st = session.state();
  return Object.keys(st.answers).length === 0 && !st.completed;
};

/**
 * State of the designer's test mode. Changing mode, date, context or quotas keeps the
 * answers given so far (the interview is rebuilt from its state), so one run can be
 * inspected in every mode.
 */
export function usePreview(initial?: Source, mode: Mode = 'CATI') {
  const [source, setSourceState] = useState<Source>(
    () => initial ?? { kind: 'sample', id: must(SAMPLES[0], 'a sample questionnaire').id },
  );
  const loaded = useMemo(() => loadSource(source), [source]);
  // The run in progress is kept in the browser, so closing the preview does not lose it.
  const [first] = useState<Started>(() =>
    start(loaded.compiled, {
      mode,
      language: loaded.questionnaire?.defaultLanguage ?? 'en',
      today: todayIso(),
      context: DEFAULT_CONTEXT,
      quotasFull: [],
    }),
  );
  const [options, setOptions] = useState<RunOptions>(first.options);
  const [session, setSession] = useState<InterviewSession | null>(first.session);
  const [steps, setSteps] = useState<Step[]>(first.steps);
  const [rev, setRev] = useState(0);

  // Kept after every change; a run with no answers is not kept (a restart removes it).
  useEffect(() => {
    if (!loaded.compiled || !session) return;
    const state = session.state();
    writeSavedRun(
      loaded.compiled,
      options.mode,
      isFresh(session) && !steps.length
        ? null
        : {
            v: 1,
            state,
            steps,
            language: options.language,
            context: options.context,
            quotasFull: options.quotasFull,
          },
    );
  }, [rev, session, steps, options, loaded.compiled]);

  const setSource = useCallback(
    (s: Source) => {
      const next = loadSource(s);
      const started = start(next.compiled, {
        ...options,
        language: next.questionnaire?.defaultLanguage ?? 'en',
        context: options.context,
        quotasFull: [],
      });
      setSourceState(s);
      setOptions(started.options);
      setSession(started.session);
      setSteps(started.steps);
      setRev((r) => r + 1);
    },
    [options],
  );

  const update = useCallback(
    (patch: Partial<RunOptions>) => {
      const opts = { ...options, ...patch };
      // A run not begun yet, moved to another mode, picks up the run kept for that mode.
      if (
        loaded.compiled &&
        patch.mode &&
        patch.mode !== options.mode &&
        session &&
        isFresh(session)
      ) {
        const started = start(loaded.compiled, opts);
        setOptions(started.options);
        setSession(started.session);
        setSteps(started.steps);
      } else {
        setOptions(opts);
        if (loaded.compiled) setSession(newSession(loaded.compiled, opts, session ?? undefined));
      }
      setRev((r) => r + 1);
    },
    [options, loaded.compiled, session],
  );

  const reset = useCallback(() => {
    if (loaded.compiled) {
      clearSavedRuns(loaded.compiled);
      setSession(newSession(loaded.compiled, options));
    }
    setSteps([]);
    setRev((r) => r + 1);
  }, [loaded.compiled, options]);

  /** Called after every change in the runner: records what the person did, for scenarios. */
  const onChange = useCallback(() => {
    if (!session) return;
    const recorded: Step[] = [];
    for (const e of session.drainEvents()) {
      if (e.source === 'system') continue;
      if (e.reason === 'roster_resized') recorded.push({ addRow: e.key.replace(/\[\d+\]$/, '') });
      else if (!e.reason) recorded.push({ answer: e.key, value: e.newValue });
    }
    if (recorded.length) setSteps((s) => [...s, ...recorded]);
    setRev((r) => r + 1);
  }, [session]);

  /** Snapshot of this run as a regression scenario. */
  const toScenario = useCallback(
    (name: string): Scenario | null => {
      if (!session) return null;
      const ended = session.endState();
      const answers: Record<string, AnswerValue> = {};
      for (const e of session.path())
        if (e.kind === 'question') answers[e.key] = session.getAnswer(e.key);
      return {
        name,
        mode: options.mode,
        language: options.language,
        context: options.context,
        today: options.today,
        quotasFull: options.quotasFull,
        steps,
        expect: {
          outcome: interviewOutcome(session),
          ...(ended ? { disposition: ended.disposition } : {}),
          pathIncludes: session.pathKeys(),
          answers,
        },
      };
    },
    [session, options, steps],
  );

  return {
    source,
    setSource,
    loaded,
    options,
    update,
    session,
    reset,
    onChange,
    rev,
    steps,
    toScenario,
  };
}
