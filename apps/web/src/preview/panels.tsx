import {
  createInterview,
  own,
  runScenario,
  type CompiledQuestionnaire,
  type Diagnostic,
  type InterviewSession,
  type ScenarioResult,
  tryParse,
} from '@wansurvey/logic';
import { pick } from '@wansurvey/renderer';
import { MODES, Scenario, type Question, type StaticText, must } from '@wansurvey/schema';
import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { RunOptions } from './usePreview.js';
import { localiseCheck, localiseDiagnostic, modeLabel, useNote } from '../i18n-messages.js';
import { answerText } from '../answerText.js';
import { ErrorText } from '../routes/ui.js';
import { makeDescriber } from '../designer/useRouting.js';

const STATUS_STYLE: Record<string, string> = {
  active: 'bg-emerald-100 text-emerald-ink-900',
  hidden: 'bg-slate-200 text-slate-800',
  skipped: 'bg-amber-100 text-amber-ink-900',
  notInMode: 'bg-violet-100 text-violet-ink-900',
  ended: 'bg-red-100 text-red-ink-900',
};

export function DiagnosticsPanel({ diagnostics }: { diagnostics: Diagnostic[] }) {
  const { t } = useTranslation();
  const errors = diagnostics.filter((d) => d.severity === 'error');
  const warnings = diagnostics.filter((d) => d.severity === 'warning');
  return (
    <section aria-labelledby="diag-h" className="flex flex-col gap-2">
      <h2 id="diag-h" className="font-semibold">
        {t('preview.diagnostics')}
      </h2>
      {diagnostics.length === 0 ? (
        <p className="text-sm text-emerald-ink-800">{t('preview.noIssues')}</p>
      ) : null}
      {errors.length ? (
        <p className="text-sm font-medium text-red-ink-800">
          {t('preview.errorsCount', { count: errors.length })}
        </p>
      ) : null}
      {warnings.length ? (
        <p className="text-sm text-amber-ink-900">
          {t('preview.warningsCount', { count: warnings.length })}
        </p>
      ) : null}
      {diagnostics.length ? (
        <ul
          tabIndex={0}
          className="max-h-48 overflow-auto rounded-md border border-slate-200 bg-white text-sm"
        >
          {diagnostics.map((d, i) => (
            <li key={i} className="flex gap-2 border-b border-slate-100 px-3 py-1.5 last:border-0">
              <span
                className={
                  d.severity === 'error' ? 'font-semibold text-red-ink-800' : 'text-amber-ink-900'
                }
              >
                {d.severity === 'error' ? '✕' : '!'}
              </span>
              {d.itemId ? <span className="font-mono text-slate-600">{d.itemId}</span> : null}
              <span>{localiseDiagnostic(t, d)}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}

/** An answer as the review shows it (labels, days, grid rows), cut short for the tracer. */
function valuePreview(session: InterviewSession, key: string): string {
  const v = session.getAnswer(key);
  if (v === null || v === '') return '';
  const s = answerText(v, session, key);
  return s.length > 60 ? `${s.slice(0, 59)}…` : s;
}

/** Every item with its status and the reason for it; answered items can be jumped to. */
export function PathTracer({
  session,
  onJump,
}: {
  session: InterviewSession;
  onJump(key: string): void;
}) {
  const { t } = useTranslation();
  const current = session.currentKey();
  const describe = useMemo(
    () => makeDescriber(session.compiled.questionnaire, t),
    [session.compiled.questionnaire, t],
  );
  // A condition in words ("Age is at least 18"), as the designer's outline says it; the
  // formulas of computed items and roster counts stay as written.
  const params = (code: string, raw: Record<string, string | number>) => {
    const out: Record<string, string | number> = { ...raw };
    if ((code === 'shown' || code === 'hidden') && typeof raw.expr === 'string') {
      const r = tryParse(raw.expr);
      out.expr = describe(r.ok ? r.node : null, raw.expr);
    }
    if (typeof raw.mode === 'string') out.mode = modeLabel(t, raw.mode);
    return out;
  };
  return (
    <section aria-labelledby="tracer-h" className="flex flex-col gap-2">
      <h2 id="tracer-h" className="font-semibold">
        {t('preview.tracer')}
      </h2>
      <p className="text-sm text-slate-600">{t('preview.tracerHelp')}</p>
      <ol
        className="max-h-[32rem] overflow-auto rounded-md border border-slate-200 bg-white text-sm"
        data-testid="tracer"
      >
        {session.trace().map((e) => {
          const jumpable =
            e.status === 'active' &&
            (e.kind === 'question' || e.kind === 'static') &&
            session.canJumpTo(e.key);
          const value =
            e.kind === 'question' || e.kind === 'computed' ? valuePreview(session, e.key) : '';
          const body = (
            <>
              <span className="flex items-center gap-2">
                <span className="font-mono">{e.key}</span>
                <span className={`rounded px-1.5 text-xs ${STATUS_STYLE[e.status]}`}>
                  {e.auto ? t(`preview.auto.${e.auto}`) : t(`preview.status.${e.status}`)}
                </span>
                {e.key === current ? (
                  <span className="rounded bg-indigo-600 px-1.5 text-xs text-on-fill">
                    {t('preview.current')}
                  </span>
                ) : null}
                {value ? <span className="ml-auto truncate text-slate-700">{value}</span> : null}
              </span>
              <span className="block text-xs text-slate-600">
                {t(`preview.why.${e.why.code}`, {
                  ...params(e.why.code, e.why.params),
                  count: Number(e.why.params.n ?? 0),
                  defaultValue: e.reason,
                })}
              </span>
            </>
          );
          return (
            <li
              key={`${e.key}:${e.id}`}
              data-status={e.status}
              data-key={e.key}
              className="border-b border-slate-100 last:border-0"
              style={{ paddingLeft: `${0.75 + e.depth * 0.75}rem` }}
            >
              {jumpable ? (
                <button
                  type="button"
                  className="block w-full py-1.5 pr-3 text-left hover:bg-indigo-50"
                  onClick={() => onJump(e.key)}
                >
                  {body}
                </button>
              ) : (
                <div className="py-1.5 pr-3">{body}</div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

/** The current item as each mode presents it, flagging wording that differs from the base text. */
export function ComparePanel({
  session,
  compiled,
  options,
}: {
  session: InterviewSession;
  compiled: CompiledQuestionnaire;
  options: RunOptions;
}) {
  const { t } = useTranslation();
  const key = session.currentKey() ?? session.path()[0]?.key;
  const entry = key ? session.trace().find((e) => e.key === key) : undefined;
  if (!key || !entry) return null;
  const at = must(own(compiled.byId, entry.id), `item ${entry.id} in the questionnaire`);
  const def = must(compiled.nodes[at], `node ${at} of ${entry.id}`).def as Question | StaticText;
  return (
    <section className="flex flex-col gap-3">
      <p className="text-sm text-slate-600">{t('preview.compareHelp')}</p>
      <div className="grid gap-3 md:grid-cols-2">
        {(compiled.questionnaire.modes.length ? compiled.questionnaire.modes : MODES).map(
          (mode) => {
            const s = createInterview(compiled, {
              mode,
              language: options.language,
              context: options.context,
              now: () => new Date(`${options.today}T12:00:00Z`),
              // The same seed as the preview itself, so shuffled options come in the same order.
              seed: 'preview',
              state: session.state(),
            });
            const inMode = s.trace().find((e) => e.key === key);
            const variant = def.variants?.[mode];
            const differs = !!variant?.text;
            return (
              <article
                key={mode}
                className="rounded-lg border border-slate-200 bg-white p-4"
                data-compare-mode={mode}
              >
                <h3 className="mb-2 flex items-center gap-2 font-semibold">
                  {modeLabel(t, mode)}
                  <span
                    className={`rounded px-1.5 text-xs ${differs ? 'bg-amber-100 text-amber-ink-900' : 'bg-slate-100 text-slate-700'}`}
                  >
                    {differs ? t('preview.differs') : t('preview.base')}
                  </span>
                </h3>
                {inMode?.status === 'notInMode' ? (
                  <p className="text-sm italic text-slate-600">{t('preview.hiddenInMode')}</p>
                ) : (
                  <>
                    <p>{s.text(key) ?? pick(def.text, options.language)}</p>
                    {mode !== 'CAWI' && s.text(key, 'interviewerInstruction') ? (
                      <p className="mt-2 text-sm font-semibold uppercase text-amber-ink-900">
                        {s.text(key, 'interviewerInstruction')}
                      </p>
                    ) : null}
                  </>
                )}
              </article>
            );
          },
        )}
      </div>
    </section>
  );
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const isEmptyAnswer = (v: unknown) =>
  v === null ||
  v === undefined ||
  v === '' ||
  (Array.isArray(v) && v.length === 0) ||
  (isRecord(v) && Object.keys(v).length === 0);

/**
 * One answer as the answers table shows it: what it means (the option's label, Don't know…)
 * and the code that is stored (special answers by their numeric code). A value with no label
 * (a number, a text) is its own answer and has no code.
 */
export function answerParts(
  v: unknown,
  session: InterviewSession,
  key: string,
  compiled: CompiledQuestionnaire,
): { label: string; code: string } {
  const name = key.replace(/\[\d+\]/g, '').replace(/^.*\./s, '');
  const codeOf = (x: unknown): string => {
    if (isRecord(x) && typeof x.$special === 'string') {
      const cfg = own(compiled.questionnaire.settings.specialCodes, x.$special);
      return cfg ? String(cfg.code) : x.$special;
    }
    return typeof x === 'object' ? JSON.stringify(x) : String(x);
  };
  if (isRecord(v) && '$special' in v)
    return { label: answerText(v, session, key), code: codeOf(v) };
  if (typeof v === 'number' || typeof v === 'string') {
    const label = session.labelOf(name, v);
    return label ? { label, code: String(v) } : { label: answerText(v, session, key), code: '' };
  }
  if (Array.isArray(v) && v.every((x) => typeof x !== 'object' || isRecord(x))) {
    const coded = v.some((x) => session.labelOf(name, x as string) !== null);
    return {
      label: answerText(v, session, key),
      code: coded ? v.map(codeOf).join(', ') : '',
    };
  }
  if (isRecord(v))
    return {
      label: answerText(v, session, key),
      code: Object.entries(v)
        .map(([row, col]) => `${row}: ${isEmptyAnswer(col) ? '—' : codeOf(col)}`)
        .join(' · '),
    };
  return { label: answerText(v, session, key), code: '' };
}

/** The answers so far as a table (question, answer, code), and as JSON on request. */
export function AnswersPanel({
  session,
  compiled,
}: {
  session: InterviewSession;
  compiled: CompiledQuestionnaire;
}) {
  const { t } = useTranslation();
  const answers = session.getAnswers();
  if (Object.keys(answers).length === 0)
    return <p className="text-slate-600">{t('preview.noAnswers')}</p>;
  const seen = new Set<string>();
  const rows = session.trace().flatMap((e) => {
    if ((e.kind !== 'question' && e.kind !== 'computed') || seen.has(e.key)) return [];
    seen.add(e.key);
    const v = session.getAnswer(e.key);
    if (isEmptyAnswer(v)) return [];
    const text = e.kind === 'question' ? (session.text(e.key) ?? '') : '';
    return [{ key: e.key, text, ...answerParts(v, session, e.key, compiled) }];
  });
  return (
    <div className="flex flex-col gap-3">
      <div className="max-h-[32rem] overflow-auto rounded-md border border-slate-200 bg-white">
        <table className="w-full text-left text-sm" data-testid="answers-table">
          <thead className="sticky top-0 bg-slate-50 text-xs text-slate-600">
            <tr>
              <th scope="col" className="px-3 py-2 font-medium">
                {t('preview.answersTable.question')}
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                {t('preview.answersTable.answer')}
              </th>
              <th scope="col" className="px-3 py-2 font-medium">
                {t('preview.answersTable.code')}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} data-key={r.key} className="border-t border-slate-100 align-top">
                <th scope="row" className="px-3 py-2 font-normal">
                  <span className="block font-mono text-xs text-slate-600">{r.key}</span>
                  {r.text ? (
                    <span className="block" title={r.text.length > 120 ? r.text : undefined}>
                      {r.text.length > 120 ? `${r.text.slice(0, 119)}…` : r.text}
                    </span>
                  ) : null}
                </th>
                <td className="px-3 py-2">{r.label}</td>
                <td className="px-3 py-2 font-mono text-xs text-slate-600">{r.code || '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <details>
        <summary className="cursor-pointer text-sm font-medium">
          {t('preview.answersTable.json')}
        </summary>
        <pre
          className="mt-2 max-h-[32rem] overflow-auto rounded-md border border-slate-200 bg-white p-3 text-sm"
          data-testid="answers-json"
        >
          {JSON.stringify(answers, null, 2)}
        </pre>
      </details>
    </div>
  );
}

const storageKey = (id: string) => `ws.scenarios.${id}`;

function loadScenarios(id: string): Scenario[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey(id)) ?? '[]');
    return (Array.isArray(raw) ? raw : []).flatMap((s) => {
      const r = Scenario.safeParse(s);
      return r.success ? [r.data] : [];
    });
  } catch {
    return [];
  }
}

function saveScenarios(id: string, list: Scenario[]) {
  try {
    localStorage.setItem(storageKey(id), JSON.stringify(list));
  } catch {
    /* storage unavailable: scenarios can still be downloaded */
  }
}

/** Where saved scenarios live: the browser for the sample preview, the API in the designer. */
export interface ScenarioStore {
  list: Scenario[];
  save(s: Scenario): void | Promise<void>;
  remove(s: Scenario): void | Promise<void>;
}

/** Scenarios kept in this browser, per questionnaire id. */
export function useLocalScenarios(questionnaireId: string): ScenarioStore {
  const [state, setState] = useState(() => ({
    id: questionnaireId,
    list: loadScenarios(questionnaireId),
  }));
  if (state.id !== questionnaireId) {
    setState({ id: questionnaireId, list: loadScenarios(questionnaireId) });
  }
  const list = state.id === questionnaireId ? state.list : [];
  const store = (next: Scenario[]) => {
    setState({ id: questionnaireId, list: next });
    saveScenarios(questionnaireId, next);
  };
  return {
    list,
    save: (s) => store([...list.filter((x) => x.name !== s.name), s]),
    remove: (s) => store(list.filter((x) => x.name !== s.name)),
  };
}

function download(name: string, data: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }),
  );
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/** What a JSON file holds; undefined when it is not JSON. */
function tryJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Saved runs that act as regression tests for the questionnaire. */
export function ScenariosPanel({
  store,
  compiled,
  toScenario,
  help,
}: {
  store: ScenarioStore;
  compiled: CompiledQuestionnaire;
  /** Snapshot of the current run; omitted where there is no run to save. */
  toScenario?(name: string): Scenario | null;
  help?: string;
}) {
  const { t } = useTranslation();
  const list = store.list;
  const [results, setResults] = useState<Record<string, ScenarioResult>>({});
  const [name, setName] = useState('');
  const [error, setError] = useNote();
  /** Saves or deletes; false, with the reason on screen, when the server refused it. */
  const attempt = async (action: () => void | Promise<void>) => {
    setError(null);
    try {
      await action();
      return true;
    } catch (e) {
      setError({ error: e });
      return false;
    }
  };
  const run = (s: Scenario) =>
    setResults((r) => {
      let result: ScenarioResult;
      try {
        result = runScenario(compiled, s);
      } catch (e) {
        result = {
          name: s.name,
          passed: false,
          checks: [
            {
              label: 'run',
              passed: false,
              msg: { id: 'run', params: { error: (e as Error).message } },
            },
          ],
        } as unknown as ScenarioResult;
      }
      return { ...r, [s.name]: result };
    });

  return (
    <section aria-labelledby="scen-h" className="flex flex-col gap-3">
      <h2 id="scen-h" className="font-semibold">
        {t('preview.scenarios')}
      </h2>
      <p className="text-sm text-slate-600">{help ?? t('preview.scenariosHelp')}</p>
      {toScenario ? (
        <form
          className="flex flex-wrap gap-2"
          onSubmit={async (e) => {
            e.preventDefault();
            const s = toScenario(name.trim() || t('preview.runDefault', { n: list.length + 1 }));
            if (!s) return;
            // Refused, the name stays to try again.
            if (await attempt(() => store.save(s))) setName('');
          }}
        >
          <label className="sr-only" htmlFor="scenario-name">
            {t('preview.scenarioName')}
          </label>
          {/* Room for the whole placeholder: on a narrow screen the button wraps under it. */}
          <input
            id="scenario-name"
            className="min-w-0 flex-1 basis-48 rounded-md border border-slate-300 px-2 py-1 text-sm"
            placeholder={t('preview.scenarioName')}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          <button
            type="submit"
            className="rounded-md bg-indigo-600 px-3 py-1 text-sm font-medium text-on-fill hover:bg-indigo-700"
          >
            {t('preview.saveScenario')}
          </button>
        </form>
      ) : null}
      <div className="flex flex-wrap gap-2 text-sm">
        <button
          type="button"
          className="rounded-md border border-slate-300 px-3 py-1 hover:bg-slate-50"
          onClick={() => list.forEach(run)}
          disabled={!list.length}
        >
          {t('preview.runAll')}
        </button>
        <label className="cursor-pointer rounded-md border border-slate-300 px-3 py-1 hover:bg-slate-50">
          {t('preview.upload')}
          <input
            type="file"
            accept="application/json,.json"
            className="sr-only"
            onChange={async (e) => {
              const input = e.target;
              const file = input.files?.[0];
              if (!file) return;
              const text = await file.text();
              // The same file can be chosen again once it is corrected.
              input.value = '';
              const r = Scenario.safeParse(tryJson(text));
              if (r.success) await attempt(() => store.save(r.data));
              else setError({ key: 'preview.badScenario' });
            }}
          />
        </label>
      </div>
      <ErrorText>{error}</ErrorText>
      {list.length === 0 ? (
        <p className="text-sm text-slate-600">{t('preview.noScenarios')}</p>
      ) : null}
      <ul className="flex flex-col gap-2" data-testid="scenarios">
        {list.map((s) => {
          const r = results[s.name];
          return (
            <li key={s.name} className="rounded-md border border-slate-200 bg-white p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-medium">{s.name}</span>
                <span className="text-slate-500">· {s.mode}</span>
                {r ? (
                  <span
                    className={`rounded px-1.5 text-xs ${r.passed ? 'bg-emerald-100 text-emerald-ink-900' : 'bg-red-100 text-red-ink-900'}`}
                    data-result={r.passed ? 'passed' : 'failed'}
                  >
                    {r.passed ? t('preview.passed') : t('preview.failed')}
                  </span>
                ) : null}
                <span className="ml-auto flex gap-1">
                  <button
                    type="button"
                    className="rounded border border-slate-300 px-2 hover:bg-slate-50"
                    onClick={() => run(s)}
                  >
                    {t('preview.run')}
                  </button>
                  <button
                    type="button"
                    className="rounded border border-slate-300 px-2 hover:bg-slate-50"
                    onClick={() => download(`${s.name}.scenario.json`, s)}
                  >
                    {t('common.download')}
                  </button>
                  <button
                    type="button"
                    className="rounded border border-slate-300 px-2 hover:bg-slate-50"
                    onClick={() => void attempt(() => store.remove(s))}
                  >
                    {t('common.delete')}
                  </button>
                </span>
              </div>
              {r && !r.passed ? (
                <ul className="mt-2 list-disc pl-5 text-red-ink-900">
                  {r.checks
                    .filter((c) => !c.passed)
                    .map((c, i) => (
                      <li key={i}>
                        {localiseCheck(t, c)}
                        {c.detail && !c.msg ? (
                          <span className="text-slate-600"> — {c.detail}</span>
                        ) : null}
                      </li>
                    ))}
                </ul>
              ) : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
