import { type ChangeResult, type InterviewSession, type TraceEntry } from '@wansurvey/logic';
import type { AnswerValue, Mode, Question, Roster, SpecialKind } from '@wansurvey/schema';
import {
  useMemo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
} from 'react';
import { I18nextProvider, useTranslation } from 'react-i18next';
import { mediaQuery } from './dom.js';
import { nodeOf } from './nodes.js';
import { RENDERER_NS } from './i18n.js';
import { useRendererNote, type RendererNote } from './note.js';
import { isTypingTarget, matchTypedCode, TYPED_CODE_TIMEOUT_MS } from './keyboard.js';
import { QuestionView } from './QuestionView.js';
import { pick } from './text.js';
import { ScriptBox, scriptsAt } from './scripts.js';

export interface InterviewRunnerProps {
  session: InterviewSession;
  mode: Mode;
  lang: string;
  /**
   * How dates are written in the texts (the organisation's regional format, BCP 47), apart from
   * their language; left out or null, the language's way.
   */
  formatLocale?: string | null;
  /** Called after every change, so a host (e.g. the path tracer) can re-render. */
  onChange?(): void;
  /** Respondent page grouping; defaults to one question per page on narrow screens. */
  layout?: 'item' | 'page';
  /** Force the narrow (phone) layout; detected from the viewport otherwise. */
  narrow?: boolean;
  /** Keys for don't know and refused (a project setting); F7 and F8 by default. */
  specialKeys?: SpecialKeys;
  /**
   * The host's closing step inside the end card, so the interviewer sees one card at the end,
   * not two: `details` under the message (e.g. a summary) and `action` (e.g. submit) as the
   * main button beside "Review answers".
   */
  done?: { details?: ReactNode; action?: ReactNode };
}

export interface SpecialKeys {
  DK: string;
  RF: string;
}
export const DEFAULT_SPECIAL_KEYS: SpecialKeys = { DK: 'F7', RF: 'F8' };

function useNarrow(force?: boolean): boolean {
  const query = '(max-width: 640px)';
  const get = () => mediaQuery(query)?.matches ?? false;
  const [narrow, setNarrow] = useState(get);
  useEffect(() => {
    const mq = mediaQuery(query);
    if (!mq) return;
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return force ?? narrow;
}

/** Pages for respondent mode: path items grouped until a page break or a new section. */
function buildPages(session: InterviewSession): string[][] {
  const pages: string[][] = [];
  let current: string[] = [];
  const flush = () => {
    if (current.length) pages.push(current);
    current = [];
  };
  for (const e of session.trace()) {
    if (e.status !== 'active') continue;
    if (e.kind === 'pagebreak' || (e.kind === 'section' && e.depth === 0)) flush();
    // Answered by the link or by case data used as fixed or as "ask only if missing": it counts
    // for the logic and is not shown.
    else if ((e.kind === 'question' || e.kind === 'static') && !e.auto) current.push(e.key);
  }
  flush();
  return pages;
}

/** Open rosters ("add another") that end just before `key` on the path. */
function openRostersBefore(session: InterviewSession, key: string | null): TraceEntry[] {
  const trace = session.trace().filter((e) => e.status === 'active');
  const out: TraceEntry[] = [];
  trace.forEach((e, i) => {
    if (e.kind !== 'roster') return;
    const node = nodeOf(session.compiled, e.id);
    const r = node.def as Roster;
    if (r.count.type !== 'open') return;
    const rows = session.getAnswer(e.key);
    if (Array.isArray(rows) && rows.length >= (r.count.max ?? 100)) return;
    // First navigable item after the roster's subtree.
    const after = trace
      .slice(i + 1)
      .find(
        (x) =>
          (x.kind === 'question' || x.kind === 'static') &&
          !x.frames.some((f) => f.name === r.name),
      );
    if ((after?.key ?? null) === key) out.push(e);
  });
  return out;
}

/**
 * Runs an interview for one mode: one question per screen for interviewers, pages for
 * respondents. Keyboard: digits pick codes, Enter = next, Shift+Enter / Alt+← = back, F7/F8 = DK/RF
 * (or the project's keys).
 */
export function InterviewRunner(p: InterviewRunnerProps) {
  const { i18n } = useTranslation(RENDERER_NS);
  // Respondents (CAWI) see buttons and messages in the questionnaire's language; interviewers
  // keep the interface language they chose.
  const respondentI18n = useMemo(() => {
    if (p.mode !== 'CAWI') return null;
    const clone = i18n.cloneInstance({ lng: p.lang, initAsync: false });
    void clone.changeLanguage(p.lang);
    return clone;
  }, [i18n, p.mode, p.lang]);
  if (respondentI18n)
    return (
      <I18nextProvider i18n={respondentI18n}>
        <Runner {...p} />
      </I18nextProvider>
    );
  return <Runner {...p} />;
}

function Runner(p: InterviewRunnerProps) {
  const { t } = useTranslation(RENDERER_NS);
  const { session } = p;
  const [, setRev] = useState(0);
  const [showErrors, setShowErrors] = useState(false);
  const [notice, setNotice] = useRendererNote();
  const [alert, setAlert] = useRendererNote();
  const typed = useRef<{ buffer: string; timer: ReturnType<typeof setTimeout> | null }>({
    buffer: '',
    timer: null,
  });
  const containerRef = useRef<HTMLDivElement>(null);
  // The grid row a typed code goes to while focus is still moving there (fast typing).
  const gridNext = useRef<{ key: string; from: string; to: string } | null>(null);
  // Codes typed for a ranking, in order (the first typed is rank 1), per question.
  const rankTyped = useRef<{ key: string; codes: (string | number)[] }>({ key: '', codes: [] });
  const narrow = useNarrow(p.narrow);
  const respondent = p.mode === 'CAWI';
  const layout = p.layout ?? (respondent && !narrow ? 'page' : 'item');

  const onChange = p.onChange;
  const refresh = useCallback(() => {
    setRev((r) => r + 1);
    onChange?.();
  }, [onChange]);

  const announce = useCallback(
    (r: ChangeResult) => {
      if (!r.ok) {
        setAlert({ key: 'question.shapeError', vars: { error: r.error } });
        return;
      }
      const parts: RendererNote[] = [];
      if (r.cleared.length)
        parts.push({
          key: 'notice.cleared',
          vars: { count: r.cleared.length, keys: r.cleared.map((c) => c.key).join(', ') },
        });
      if (r.restored.length)
        parts.push({
          key: 'notice.restored',
          vars: { count: r.restored.length, keys: r.restored.map((c) => c.key).join(', ') },
        });
      setNotice(parts.length ? { parts } : null);
    },
    [setAlert, setNotice],
  );

  const answer = useCallback(
    (key: string, value: AnswerValue) => {
      const r = session.setAnswer(key, value, respondent ? 'respondent' : 'interviewer');
      announce(r);
      refresh();
    },
    [session, respondent, announce, refresh],
  );

  const special = useCallback(
    (key: string, kind: SpecialKind | null) => {
      const r = kind ? session.setSpecial(key, kind) : session.clearAnswer(key);
      announce(r);
      refresh();
    },
    [session, announce, refresh],
  );

  const revert = useCallback(
    (key: string) => {
      const r = session.revertToPrefill(key, respondent ? 'respondent' : 'interviewer');
      announce(r);
      refresh();
    },
    [session, respondent, announce, refresh],
  );

  const confirm = useCallback(
    (key: string, ruleId: string, on = true) => {
      if (on) session.confirmWarning(key, ruleId);
      else session.unconfirmWarning(key, ruleId);
      refresh();
    },
    [session, refresh],
  );

  // Questionnaire wording follows the interface language (idempotent, so safe during render).
  if (session.language !== p.lang) session.setLanguage(p.lang);
  if (session.formatLocale !== (p.formatLocale ?? undefined))
    session.setFormatLocale(p.formatLocale ?? null);

  const status = session.status();
  const currentKey = session.currentKey();
  // The session changes in place, so the pages are worked out on every render (cheap); the
  // callbacks below that use them are therefore new each render too.
  const pages = layout === 'page' ? buildPages(session) : [];
  const pageKeys =
    layout === 'page'
      ? (pages.find((pg) => currentKey !== null && pg.includes(currentKey)) ?? [])
      : [];
  const visibleKeys = layout === 'page' ? pageKeys : currentKey ? [currentKey] : [];
  const entries = visibleKeys
    .map((k) => session.trace().find((e) => e.key === k && e.status === 'active'))
    .filter((e): e is TraceEntry => !!e);

  const next = () => {
    setAlert(null);
    const keys = layout === 'page' ? pageKeys : currentKey ? [currentKey] : [];
    for (let i = 0; i < Math.max(1, keys.length); i++) {
      const res = session.next();
      if (!res.ok) {
        setShowErrors(true);
        setAlert({ key: 'notice.errors' });
        refresh();
        return;
      }
      if (res.done || (layout === 'page' && res.key && !keys.includes(res.key))) break;
    }
    setShowErrors(false);
    setNotice(null);
    refresh();
  };

  const back = () => {
    setAlert(null);
    setShowErrors(false);
    if (layout === 'page' && currentKey !== null) {
      const idx = pages.findIndex((pg) => pg.includes(currentKey));
      const target = idx > 0 ? pages[idx - 1]?.[0] : undefined;
      if (target) session.jumpTo(target);
      else session.prev();
    } else {
      session.prev();
    }
    refresh();
  };

  // Shift+Enter goes back from anywhere on the page, not only from inside the questions: after
  // a click on the case panel, a footer button or the page itself focus is outside the runner.
  // Text areas and other forms keep the key for themselves.
  const backRef = useRef(back);
  backRef.current = back;
  useEffect(() => {
    const onWindowKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !e.shiftKey || e.key !== 'Enter') return;
      const target = e.target as HTMLElement | null;
      if (target && containerRef.current?.contains(target)) return;
      if (
        target?.closest('textarea, input, select, [contenteditable], dialog, [role=dialog], form')
      )
        return;
      e.preventDefault();
      backRef.current();
    };
    window.addEventListener('keydown', onWindowKey);
    return () => window.removeEventListener('keydown', onWindowKey);
  }, []);

  const addRow = useCallback(
    (roster: TraceEntry) => {
      const row = session.addRosterRow(roster.key);
      const node = nodeOf(session.compiled, roster.id);
      const name = (node.def as Roster).name;
      const first = session
        .path()
        .find((e) => e.frames.some((f) => f.name === name && f.row === row));
      if (first) session.jumpTo(first.key);
      refresh();
    },
    [session, refresh],
  );

  // Focus the first control whenever the screen changes; a page that opens with a text (an
  // introduction, an information notice) starts there instead, so a screen reader reads it
  // before the questions under it rather than skipping to the first answer.
  // Only on arriving at the page: a refused Next on it goes to the question it stopped at.
  const introKey = useRef<string | null>(null);
  const firstEntry = entries[0];
  introKey.current =
    layout === 'page' && entries.length > 1 && firstEntry?.kind === 'static'
      ? firstEntry.key
      : null;
  const introShown = useRef<string | null>(null);
  useEffect(() => {
    const root = containerRef.current;
    const intro = introKey.current;
    const arrived = intro !== introShown.current;
    introShown.current = intro;
    if (intro && arrived) {
      const el = root?.querySelector<HTMLElement>(`[data-qkey="${CSS.escape(intro)}"]`);
      if (el) return el.focus();
    }
    const controls =
      '[data-qbody] input:not([type=hidden]):not([disabled]), [data-qbody] select, [data-qbody] textarea, [data-qbody] button, [data-focus-first]';
    const at =
      intro && currentKey
        ? root?.querySelector<HTMLElement>(`[data-qkey="${CSS.escape(currentKey)}"]`)
        : null;
    const el = (at ?? root)?.querySelector<HTMLElement>(controls);
    // Static texts have no control: focus the item itself so keys still reach the runner.
    (el ?? containerRef.current?.querySelector<HTMLElement>('[data-qkey]'))?.focus();
  }, [currentKey, status.state]);

  const focusedKey = (target: EventTarget | null): string | null => {
    const el = target instanceof HTMLElement ? target.closest('[data-qkey]') : null;
    return el?.getAttribute('data-qkey') ?? visibleKeys[0] ?? null;
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    const keys = p.specialKeys ?? DEFAULT_SPECIAL_KEYS;
    if (e.key === keys.DK || e.key === keys.RF) {
      e.preventDefault();
      const kind = e.key === keys.DK ? 'DK' : 'RF';
      const key = focusedKey(target);
      if (key && session.optionsFor(key).special.includes(kind)) special(key, kind);
      return;
    }
    if ((e.key === 'Enter' && e.shiftKey) || (e.key === 'ArrowLeft' && e.altKey)) {
      e.preventDefault();
      back();
      return;
    }
    // In text answers Enter belongs to the text: only Ctrl+Enter (⌘+Enter) moves on.
    const inText = target instanceof HTMLTextAreaElement || target.hasAttribute('data-text-answer');
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && inText) {
      e.preventDefault();
      next();
      return;
    }
    if (e.key === 'Enter' && !inText && !(target instanceof HTMLButtonElement)) {
      e.preventDefault();
      next();
      return;
    }
    if (/^[0-9]$/.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey && !isTypingTarget(target)) {
      const key = focusedKey(target);
      if (!key) return;
      const entry = session.trace().find((x) => x.key === key && x.status === 'active');
      if (!entry || entry.kind !== 'question') return;
      const q = nodeOf(session.compiled, entry.id).def as Question;
      const codes =
        q.type === 'scale'
          ? (() => {
              const out: number[] = [];
              // A scale without its points (the schema allows it) takes no typed code.
              const s = q.scale;
              if (!s || s.style === 'slider') return out;
              for (let n = s.min; n <= s.max; n += s.step ?? 1) out.push(n);
              return out;
            })()
          : session.optionsFor(key).options.map((o) => o.code);
      if (
        !['single', 'yesno', 'multi', 'scale', 'grid', 'ranking'].includes(q.type) ||
        codes.length === 0
      )
        return;
      e.preventDefault();
      const state = typed.current;
      if (state.timer) clearTimeout(state.timer);
      state.buffer += e.key;
      const m = matchTypedCode(state.buffer, codes);
      if (m.code !== null && q.type === 'grid') {
        // One code per row, in order: the focused row, or the first without an answer.
        const rows = (q.rows ?? []).map((r) => String(r.code));
        const cur = session.getAnswer(key);
        const value =
          cur && typeof cur === 'object' && !Array.isArray(cur) && !('$special' in cur)
            ? (cur as Record<string, string | number>)
            : {};
        const pending = gridNext.current;
        const focusedRow =
          pending?.key === key &&
          pending.from === target.closest<HTMLElement>('[data-row]')?.dataset.row
            ? pending.to
            : target.closest<HTMLElement>('[data-row]')?.dataset.row;
        const row =
          focusedRow && rows.includes(focusedRow)
            ? focusedRow
            : (rows.find((r) => value[r] === undefined) ?? rows.at(-1));
        // A grid without rows has nowhere to put the code.
        if (row !== undefined) {
          answer(key, { ...value, [row]: m.code });
          const next = rows[rows.indexOf(row) + 1];
          gridNext.current = next ? { key, from: row, to: next } : null;
          requestAnimationFrame(() => {
            gridNext.current = null;
            const scope = containerRef.current?.querySelector(`[data-qkey="${CSS.escape(key)}"]`);
            const el = next
              ? scope?.querySelector<HTMLInputElement>(`[data-row="${CSS.escape(next)}"] input`)
              : scope?.querySelector<HTMLInputElement>(
                  `[data-row="${CSS.escape(row)}"] input[data-code="${CSS.escape(String(m.code))}"]`,
                );
            el?.focus();
          });
        }
      } else if (m.code !== null && q.type === 'ranking') {
        // The typed order becomes the ranking; typing a code again takes it out.
        const typedNow = rankTyped.current.key === key ? rankTyped.current.codes : [];
        const has = typedNow.some((c) => String(c) === String(m.code));
        const typedCodes = has
          ? typedNow.filter((c) => String(c) !== String(m.code))
          : [...typedNow, m.code];
        rankTyped.current = { key, codes: typedCodes };
        const rest = codes.filter((c) => !typedCodes.some((x) => String(x) === String(c)));
        answer(key, [...typedCodes, ...rest]);
      } else if (m.code !== null) {
        if (q.type === 'multi') {
          const cur = session.getAnswer(key);
          const arr = Array.isArray(cur) ? (cur as (string | number)[]) : [];
          const has = arr.some((c) => String(c) === String(m.code));
          const opt = session
            .optionsFor(key)
            .options.find((o) => String(o.code) === String(m.code));
          const exclusive = new Set(
            session
              .optionsFor(key)
              .options.filter((o) => o.exclusive)
              .map((o) => String(o.code)),
          );
          const nextValue = has
            ? arr.filter((c) => String(c) !== String(m.code))
            : opt?.exclusive
              ? [m.code]
              : [...arr.filter((c) => !exclusive.has(String(c))), m.code];
          answer(key, nextValue);
        } else {
          // Typing the chosen code again clears it.
          const cur = session.getAnswer(key);
          answer(key, cur !== null && String(cur) === String(m.code) ? null : m.code);
        }
        const input = containerRef.current?.querySelector<HTMLInputElement>(
          `[data-qkey="${CSS.escape(key)}"] input[data-code="${CSS.escape(String(m.code))}"]`,
        );
        input?.focus();
      }
      state.timer = m.wait ? setTimeout(() => (state.buffer = ''), TYPED_CODE_TIMEOUT_MS) : null;
      if (!m.wait) state.buffer = '';
    }
  };

  const textOnScreen = entries.some((e) => {
    if (e.kind !== 'question') return false;
    const q = nodeOf(session.compiled, e.id).def as Question;
    return q.type === 'text';
  });
  const pendingRosters = openRostersBefore(session, currentKey);
  const finished = status.state !== 'in_progress';
  const percent = Math.round(status.progress * 100);
  // The phone layout has no room for the shortcut hints, and a phone has no keyboard for them.
  const hintCls = narrow ? 'hidden' : '';
  // Back and Next within reach of the thumb on a narrow touch screen (171). A page with its own
  // bar fixed at the bottom (the interviewer's Note/Pause) gives its height in
  // --ws-bottom-bar: Back and Next stand just above it (that bar keeps clear of the home
  // indicator itself).
  const thumbCls = narrow
    ? 'flex-nowrap pointer-coarse:sticky pointer-coarse:bottom-[var(--ws-bottom-bar,0px)] pointer-coarse:z-10 pointer-coarse:bg-white pointer-coarse:pb-[max(0.75rem,calc(env(safe-area-inset-bottom)-var(--ws-bottom-bar,0px)))] pointer-coarse:pt-3'
    : '';
  // On a phone both share the line at a comfortable width.
  const thumbBtn = narrow ? 'flex-1 pointer-coarse:min-h-12' : '';

  return (
    <div
      ref={containerRef}
      className="flex flex-col gap-6"
      onKeyDown={onKeyDown}
      data-mode={p.mode}
      data-testid="runner"
    >
      <div>
        <div className="flex justify-between text-sm text-slate-600">
          <span>{t('nav.progress')}</span>
          <span>{t('nav.progressValue', { percent })}</span>
        </div>
        <div
          role="progressbar"
          aria-label={t('nav.progress')}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={percent}
          className="mt-1 h-2 overflow-hidden rounded-full bg-slate-200"
        >
          <div
            className="h-full bg-indigo-600 motion-safe:transition-all"
            style={{ width: `${percent}%` }}
          />
        </div>
      </div>

      <div
        role="status"
        aria-live="polite"
        className="empty:hidden rounded-md bg-sky-50 px-3 py-2 text-sm text-sky-ink-900"
      >
        {notice}
      </div>
      <div
        role="alert"
        className="empty:hidden rounded-md bg-red-50 px-3 py-2 text-sm font-medium text-red-ink-800"
      >
        {alert}
      </div>

      {finished ? (
        <div className="flex flex-col items-start gap-4 rounded-lg border border-slate-200 bg-white p-6">
          <p className="text-lg font-medium" data-focus-first tabIndex={-1}>
            {respondent
              ? t('done.respondent')
              : status.state === 'ended'
                ? t('done.ended', {
                    disposition: status.disposition
                      ? t(`disposition.${status.disposition}`, {
                          defaultValue: status.disposition,
                        })
                      : '',
                  })
                : t('done.complete')}
          </p>
          {p.done?.details}
          <div className="flex flex-wrap items-center gap-3">
            {p.done?.action}
            <button
              type="button"
              className="min-h-11 rounded-md border border-slate-300 bg-white px-4 py-2"
              onClick={back}
            >
              {t('done.reviewAnswers')}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-8">
          {!respondent && currentKey ? (
            <ScriptBox scripts={scriptsAt(session, currentKey)} />
          ) : null}
          {entries.map((entry) => (
            <QuestionView
              key={entry.key}
              session={session}
              entry={entry}
              mode={p.mode}
              lang={p.lang}
              onAnswer={answer}
              onSpecial={special}
              onConfirm={confirm}
              onRevertPrefill={revert}
              showAllErrors={showErrors}
              touch={respondent}
              specialKeys={p.specialKeys ?? DEFAULT_SPECIAL_KEYS}
            />
          ))}
        </div>
      )}

      {pendingRosters.length ? (
        <div className="flex flex-wrap gap-2">
          {pendingRosters.map((r) => {
            const def = nodeOf(session.compiled, r.id).def as Roster;
            return (
              <button
                key={r.key}
                type="button"
                className="rounded-md border border-indigo-600 px-3 py-1.5 text-indigo-ink-700"
                onClick={() => addRow(r)}
              >
                {t('question.addRow')}
                {def.title
                  ? `: ${p.session.renderText(def.title) ?? pick(def.title, p.lang, p.session.compiled.questionnaire.defaultLanguage)}`
                  : ''}
              </button>
            );
          })}
        </div>
      ) : null}

      {!finished ? (
        // On a phone with a touch screen the bar stays at the bottom, under the thumb, while the
        // question scrolls above it; it keeps its place in the flow, so nothing ends up beneath.
        <div
          className={`flex flex-wrap justify-between gap-3 border-t border-slate-200 pt-4 ${thumbCls}`}
          data-testid="runner-nav"
        >
          <button
            type="button"
            className={`min-h-11 rounded-md border border-slate-300 bg-white px-4 py-2 disabled:opacity-40 ${thumbBtn}`}
            onClick={back}
            disabled={session.path()[0]?.key === currentKey}
            aria-keyshortcuts="Shift+Enter"
          >
            {t('nav.back')}
            {/* Shortcut hints help with a keyboard; on a phone or a touch screen they are noise. */}
            <span
              aria-hidden
              data-kbd-hint
              className={`ml-2 text-xs text-slate-500 pointer-coarse:hidden ${hintCls}`}
            >
              {t('nav.backKey')}
            </span>
          </button>
          <button
            type="button"
            className={`min-h-11 rounded-md bg-indigo-600 px-5 py-2 font-medium text-on-fill hover:bg-indigo-700 ${thumbBtn}`}
            onClick={next}
            aria-keyshortcuts={textOnScreen ? 'Control+Enter' : 'Enter'}
          >
            {t('nav.next')}
            <span
              aria-hidden
              data-kbd-hint
              className={`ml-2 text-xs text-on-fill/80 pointer-coarse:hidden ${hintCls}`}
            >
              {textOnScreen ? t('nav.nextKeyText') : t('nav.nextKey')}
            </span>
          </button>
        </div>
      ) : null}
    </div>
  );
}
