import { PaperMeta } from '../papi/PaperMeta.js';
import { ScanPanel } from '../papi/ScanPanel.js';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { own, type InterviewSession } from '@wansurvey/logic';
import { InterviewRunner, ScriptBox } from '@wansurvey/renderer';
import { DEFAULT_SHORTCUTS, type LocalizedText, must, pickText } from '@wansurvey/schema';
import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Dialog } from '../ui/Dialog.js';
import { useCan } from '../ui/useCan.js';
import { inputCls, smallBtn } from '../ui/fields.js';
import { useNote } from '../i18n-messages.js';
import { useConfirm } from '../ui/confirm.js';
import { InfoTip } from '../cases/samplingControls.js';
import { CloseIcon } from '../routes/icons.js';
import { Button, MoreMenu, PageHeader } from '../routes/ui.js';
import { useMedia } from '../routes/SideDrawer.js';
import { api } from '../api.js';
import type { ReviewComment } from '../review/ReviewPage.js';
import { ago, AnswersSoFar, CaseDetails, caseSummary, FieldworkData, SampleData } from './side.js';
import { useOneTab } from './one-tab.js';
import { useInterview, type HeldElsewhere, type SaveState } from './useInterview.js';
import { chosenFormatLocale } from '../format.js';
import { useProject } from '../queries.js';

export { shown } from './side.js';

const MASK = '•••';

function clock(ms: number) {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${h ? `${h}:` : ''}${pad(m)}:${pad(s % 60)}`;
}

interface SectionInfo {
  id: string;
  title: string;
  first: string | null;
  status: 'done' | 'visited' | 'locked' | 'current';
}

/** Sections on the path with how far the interview got in each. */
export function sectionsOf(session: InterviewSession, lang: string): SectionInfo[] {
  const trace = session.trace();
  const visited = new Set(session.state().visited);
  const current = session.currentKey();
  const out: SectionInfo[] = [];
  let sec: SectionInfo | null = null;
  let questions: string[] = [];
  /** Questions and texts: a section is current on its opening text too. */
  let items: string[] = [];
  const close = () => {
    if (!sec) return;
    const answered = questions.every((k) => {
      const a = session.getAnswer(k);
      return a !== null;
    });
    if (items.includes(current ?? '')) sec.status = 'current';
    else if (questions.length && answered && questions.every((k) => visited.has(k)))
      sec.status = 'done';
    else if (questions.some((k) => visited.has(k))) sec.status = 'visited';
    out.push(sec);
  };
  for (const e of trace) {
    if (e.kind === 'section' && e.depth === 0) {
      close();
      const at = must(own(session.compiled.byId, e.id), `section ${e.id} in the questionnaire`);
      const def = must(session.compiled.nodes[at], `node ${at} of section ${e.id}`).def as {
        title?: LocalizedText;
      };
      sec = {
        id: e.id,
        title: pickText(def.title, lang, session.compiled.questionnaire.defaultLanguage) || e.id,
        first: null,
        status: 'locked',
      };
      questions = [];
      items = [];
    } else if (sec && e.status === 'active' && (e.kind === 'question' || e.kind === 'static')) {
      sec.first ??= e.key;
      items.push(e.key);
      if (e.kind === 'question') questions.push(e.key);
    }
  }
  close();
  return out;
}

/**
 * The shared interviewer screen (CATI, CAPI, PAPI entry): case and timing in the header, case
 * details and a section navigator at the side, the questionnaire in the middle, and notes,
 * pause, suspend and submit at the bottom. Everything works from the keyboard.
 */
export function InterviewPage() {
  const { interviewId } = useParams({ from: '/app/projects/$projectId/interviews/$interviewId' });
  const { t } = useTranslation();
  // Open in another tab of this browser: one tab at a time drives it (I6).
  const turn = useOneTab(`interview:${interviewId}`);
  if (turn === 'waiting') return <p role="status">{t('interview.otherTab')}</p>;
  if (turn === 'pending') return <p aria-busy="true">{t('interview.loading')}</p>;
  return <InterviewScreen key={interviewId} />;
}

function InterviewScreen() {
  const { projectId, interviewId } = useParams({
    from: '/app/projects/$projectId/interviews/$interviewId',
  });
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const iv = useInterview(interviewId);
  // From 1024 px the case details are a column beside the question, which the interviewer can
  // hide. Under 1024 px (a tablet or a phone) the question comes first and the details are
  // folded below it, opened on demand. Both kept apart, and only CSS picks which one applies,
  // so turning a tablet neither shows nor hides anything by itself.
  const [side, setSide] = useState(true);
  const [caseOpen, setCaseOpen] = useState(false);
  const [resumeSeen, setResumeSeen] = useState(false);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [help, setHelp] = useState(false);
  const [message, setMessage] = useNote();
  const [submitting, setSubmitting] = useState(false);
  const [, setNow] = useState(0);
  const navRef = useRef<HTMLOListElement>(null);
  // The project's name for the breadcrumb (usually cached from the project page).
  const project = useProject(projectId, { retry: false });
  const canCasesAll = useCan('cases.read_all', projectId);
  // Under 1024 px (a tablet or a phone) the breadcrumb is only "‹ Case HH0031".
  const compact = useMedia('(max-width: 1023px)');
  // On a phone the bar of actions is fixed at the bottom of the screen: the page keeps room for
  // it (its height, measured, in --ws-bottom-bar), and the runner's Back and Next, kept under
  // the thumb on a touch screen, stand just above it.
  const barRef = useRef<HTMLElement>(null);
  const [barHeight, setBarHeight] = useState(0);
  useEffect(() => {
    const bar = barRef.current;
    if (!bar || typeof ResizeObserver === 'undefined') return;
    const measure = () => setBarHeight(Math.ceil(bar.getBoundingClientRect().height));
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(bar);
    return () => ro.disconnect();
  }, [iv.session]);

  // Clocks in the header.
  useEffect(() => {
    const timer = setInterval(() => setNow((n) => n + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  if (iv.error) return <p role="alert">{t('interview.failed')}</p>;
  const { payload, session } = iv;
  if (!payload || !session) return <p aria-busy="true">{t('interview.loading')}</p>;

  const lang = session.state().language;
  const languages = payload.compiled.questionnaire.languages;
  // Held by another device or browser, as opened or since (it took the interview from this
  // one): shown, not worked, until the interviewer continues it here.
  const held: HeldElsewhere | null =
    iv.elsewhere ?? (iv.problem === 'NOT_THIS_DEVICE' ? { lastSeenAt: null, refused: null } : null);
  const finished = session.status().state !== 'in_progress';
  const paused = !!iv.clock?.paused;
  const sections = sectionsOf(session, lang);
  const answered = session
    .path()
    .filter((e) => e.kind === 'question')
    .map((e) => ({ key: e.key, value: session.getAnswer(e.key) }))
    .filter((a) => a.value !== null);
  const visited = new Set(session.state().visited);
  // The case's data on screen leaves out the personal fields: the questionnaire shows those
  // where it puts them ("¿Hablo con {{case.first_name}}?"). Face to face, what the project marks
  // as needed to reach the household is listed apart.
  const hidden = new Set([
    ...(payload.context.personal ?? []),
    ...(payload.context.fieldwork ?? []),
  ]);
  const caseData = Object.fromEntries(
    Object.entries(payload.context.case ?? {}).filter(([k]) => !hidden.has(k)),
  );
  const fieldworkData = Object.fromEntries(
    (payload.context.fieldwork ?? []).map((k) => [k, payload.context.case?.[k]]),
  );
  // Beside the case, a name only when it is not personal data: a personal name shows where the
  // questionnaire puts it, not in the header.
  const name = ['first_name', 'last_name', 'nombre', 'apellido', 'name']
    .map((k) => caseData[k])
    .filter((v) => typeof v === 'string' && v && v !== MASK)
    .join(' ');

  // The project's shortcut keys (A11).
  const keys = payload.settings?.shortcuts ?? DEFAULT_SHORTCUTS;
  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    // Choice buttons are not typing: `?` on a radio still opens the help.
    const typing = (e.target as HTMLElement).closest(
      'textarea, select, input:not([type=radio]):not([type=checkbox])',
    );
    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === keys.note) {
      e.preventDefault();
      setNoteOpen(true);
    } else if ((e.ctrlKey || e.metaKey) && k === keys.navigator) {
      e.preventDefault();
      setSide(true);
      setCaseOpen(true);
      requestAnimationFrame(() => navRef.current?.querySelector<HTMLElement>('button')?.focus());
    } else if ((e.ctrlKey || e.metaKey) && k === keys.pause) {
      e.preventDefault();
      if (paused) iv.resume();
      else iv.pause();
    } else if (e.key === '?' && !typing) {
      e.preventDefault();
      setHelp(true);
    }
  };

  /**
   * Back to the project; telephone interviews go back to the calls workspace, and interviews
   * of cases downloaded to this device go back to the device page.
   */
  const leave = (done = false, queued = false) =>
    iv.onDevice
      ? navigate({
          to: '/projects/$projectId/device',
          params: { projectId },
          search: queued ? { notice: 'queued' } : {},
        })
      : payload.interview.mode === 'PAPI'
        ? navigate({
            to: '/projects/$projectId',
            params: { projectId },
            search: {
              tab: 'paper',
              q: payload.interview.questionnaireId,
              ...(done ? { notice: 'entry_done' } : {}),
            },
          })
        : payload.interview.mode === 'CATI'
          ? navigate({
              to: '/projects/$projectId',
              params: { projectId },
              search: { tab: 'calls', ...(done ? { notice: 'interview_done' } : {}) },
            })
          : navigate({ to: '/projects/$projectId', params: { projectId } });

  /** Saves what is pending (even offline answers try once more) and leaves. */
  const suspend = async () => {
    await iv.sync({ force: true });
    await leave();
  };

  const submit = async () => {
    setSubmitting(true);
    setMessage(null);
    try {
      const r = await iv.submit();
      await leave(true, r.status === 'queued');
    } catch (e) {
      setMessage({ error: e });
    } finally {
      setSubmitting(false);
    }
  };

  // Where the interview belongs (64): the device page, the paper forms or the calls it was
  // opened from, else the interviewer's cases.
  const parent: { label: string; to: string; search: Record<string, string> } = iv.onDevice
    ? { label: t('device.title'), to: '/projects/$projectId/device', search: {} }
    : payload.interview.mode === 'PAPI'
      ? {
          label: t('cases.tabs.paper'),
          to: '/projects/$projectId',
          search: { tab: 'paper', q: payload.interview.questionnaireId },
        }
      : payload.interview.mode === 'CATI'
        ? { label: t('cases.tabs.calls'), to: '/projects/$projectId', search: { tab: 'calls' } }
        : {
            label: canCasesAll ? t('cases.tabs.cases') : t('cases.list.mine'),
            to: '/projects/$projectId',
            search: { tab: 'cases' },
          };
  /** A breadcrumb link that first sends what is still on this device. */
  const crumb = (
    label: ReactNode,
    to: string,
    search: Record<string, string> = {},
    extra: { className?: string; 'aria-label'?: string; title?: string } = {},
  ) => (
    <Link
      to={to}
      params={{ projectId }}
      search={search}
      // Only the case is the current page (a fuzzy match would mark every crumb as current).
      activeOptions={{ exact: true, includeSearch: true }}
      className="hover:underline"
      {...extra}
      onClick={(e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
        e.preventDefault();
        void iv
          .sync({ force: true })
          .finally(() => void navigate({ to, params: { projectId }, search }));
      }}
    >
      {label}
    </Link>
  );

  return (
    <div
      // Until measured, room for a bar of one line.
      className="flex flex-col gap-3 max-sm:pb-[var(--ws-bottom-bar,4rem)]"
      style={barHeight ? ({ '--ws-bottom-bar': `${barHeight}px` } as CSSProperties) : undefined}
      onKeyDown={onKeyDown}
    >
      {/* The breadcrumb, with the case as the page's title, on the app's top row. */}
      {/* Under 1024 px (a tablet or a phone), only "‹ Case HH0031" (the ‹ goes back where it
          came from), so that the case id is never cut and the question is reached without
          scrolling; the whole breadcrumb from 1024 px. */}
      <PageHeader
        parents={
          compact
            ? undefined
            : [
                crumb(t('designer.projects'), '/projects'),
                ...(project.data
                  ? [
                      // Cut short or folded, PageHeader names it in a title.
                      crumb(project.data.name, '/projects/$projectId'),
                    ]
                  : []),
                crumb(parent.label, parent.to, parent.search),
              ]
        }
        icon={
          compact
            ? crumb(<span aria-hidden="true">‹</span>, parent.to, parent.search, {
                className:
                  'grid h-9 w-9 flex-none place-items-center rounded-full text-2xl leading-none text-navy hover:bg-indigo-50',
                'aria-label': t('interview.backTo', { place: parent.label }),
                title: t('interview.backTo', { place: parent.label }),
              })
            : undefined
        }
        title={
          <span aria-current="page" className="whitespace-nowrap">
            {t('interview.case', { id: payload.context.externalId ?? '' }).trim()}
          </span>
        }
        aside={
          name ? (
            <span
              // Cut short only when there is no room left: in the breadcrumb, after the steps
              // before the case are folded; beside "‹ Case" (a tablet), in the room left.
              className={`min-w-0 truncate text-base font-normal text-slate-700 max-sm:hidden ${
                compact ? 'flex-1 basis-0' : ''
              }`}
              title={name}
            >
              {name}
            </span>
          ) : null
        }
      />
      {/* One slim line, not a card: who, how long, the language and whether it is saved. */}
      {/* On a phone one line: the respondent, the interview's clock (its name for screen
          readers) and whether it is saved; the interviewer and the question's clock from 640 px. */}
      {/* From 640 px one line: the interviewer's name is cut short first, so that the clocks
          and "Saved" stay together on it. */}
      <header
        className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm sm:flex-nowrap sm:gap-x-5"
        data-testid="interview-status"
      >
        {/* On a phone the top row has no room for the respondent's name: it is said here. */}
        {name ? <span className="min-w-0 truncate font-medium sm:hidden">{name}</span> : null}
        {payload.interview.interviewer ? (
          <span
            className="min-w-0 shrink-[100] truncate text-slate-600 max-sm:hidden"
            title={t('interview.interviewer', { name: payload.interview.interviewer })}
          >
            {t('interview.interviewer', { name: payload.interview.interviewer })}
          </span>
        ) : null}
        {/* The language, an offline copy, GPS, a recording: they wrap among themselves. */}
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 empty:hidden sm:gap-x-5">
          {languages.length > 1 ? (
            <label className="flex items-center gap-2">
              <span>{t('interview.language')}</span>
              <select
                className="rounded-md border border-slate-300 px-2 py-0.5"
                value={lang}
                disabled={!!held}
                onChange={(e) => iv.setLanguage(e.target.value)}
              >
                {languages.map((l) => (
                  <option key={l} value={l}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {payload.offline ? (
            <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-ink-900">
              {t('device.offlineCopy')}
            </span>
          ) : null}
          {payload.settings?.capi?.gps === 'start_end' && payload.interview.mode === 'CAPI' ? (
            <span className="text-xs text-slate-600" title={payload.settings.capi.gpsNotice}>
              {t('device.gpsOn')}
            </span>
          ) : null}
          {iv.audio === 'recording' ? (
            <span className="flex items-center gap-2 text-xs" data-testid="recording">
              <span aria-hidden="true" className="h-2 w-2 rounded-full bg-rose-600" />
              {t('interview.audio.recording')}
              <button
                type="button"
                className="rounded border border-slate-300 bg-white px-2 py-0.5 hover:bg-slate-50"
                onClick={() => void iv.stopRecording()}
              >
                {t('interview.audio.stop')}
              </button>
            </span>
          ) : null}
        </div>
        {/* The clocks and "Saved" stay together on one line (from 640 px it does not shrink). */}
        <div className="flex min-w-0 flex-auto items-center gap-x-3 sm:shrink-0 sm:gap-x-5">
          <dl className="flex gap-4">
            <div className="flex items-baseline gap-1.5">
              <dt className="text-xs text-slate-600 max-sm:sr-only">{t('interview.elapsed')}</dt>
              <dd className="font-mono" data-testid="elapsed">
                {clock(iv.clock?.activeMs() ?? 0)}
              </dd>
            </div>
            <div className="flex items-baseline gap-1.5 max-sm:hidden">
              <dt className="text-xs text-slate-600">{t('interview.onQuestion')}</dt>
              <dd className="font-mono">{clock(iv.clock?.onQuestionMs() ?? 0)}</dd>
            </div>
          </dl>
          <SaveBadge state={iv.save} />
        </div>
      </header>
      {iv.audio === 'ask' ? (
        <Dialog
          title={t('interview.audio.title')}
          onClose={() => void iv.answerConsent(false)}
          footer={
            <>
              <Button variant="secondary" onClick={() => void iv.answerConsent(false)}>
                {t('interview.audio.no')}
              </Button>
              <Button onClick={() => void iv.answerConsent(true)}>
                {t('interview.audio.yes')}
              </Button>
            </>
          }
        >
          <div className="flex flex-col gap-4" data-testid="audio-consent">
            <p className="whitespace-pre-line">{payload.settings?.audio?.consentText}</p>
          </div>
        </Dialog>
      ) : null}
      {payload.interview.status === 'returned' ? (
        <ReturnedComments
          interviewId={interviewId}
          onGoTo={
            paused || held
              ? undefined
              : (key) => {
                  if (!session.canJumpTo(key)) return false;
                  session.jumpTo(key);
                  iv.onChange();
                  return true;
                }
          }
        />
      ) : null}
      {/* A scanned form's second round: the cut-out of the page, as wide as the screen so the
          handwriting stays legible, right above the question. */}
      {payload.interview.mode === 'PAPI' ? (
        <ScanPanel
          interviewId={interviewId}
          currentKey={session.currentKey()}
          pathKeys={session.pathKeys()}
        />
      ) : null}
      {iv.problem && !held ? (
        <p role="alert" className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-ink-900">
          {t(`interview.problem.${iv.problem}`, { defaultValue: iv.problem })}
        </p>
      ) : null}
      {iv.lowSpace ? (
        <p role="alert" className="rounded-md bg-amber-50 px-3 py-2 text-sm text-amber-ink-900">
          {t('interview.lowSpace')}
        </p>
      ) : null}

      {/* Under 1024 px the question first, the case details folded below it (R9). */}
      <div
        className={`grid grid-cols-[minmax(0,1fr)] gap-4 ${side ? 'lg:grid-cols-[18rem_minmax(0,1fr)]' : ''}`}
      >
        <section
          aria-label={t('interview.title', { id: payload.context.externalId ?? '' })}
          className="min-w-0 rounded-xl border border-slate-200 bg-white p-5 shadow-sm [overflow-wrap:anywhere] max-sm:p-4"
        >
          {held ? (
            <HeldElsewhereNotice
              held={held}
              place={parent.label}
              onTakeOver={iv.takeOver}
              onBack={() => void leave()}
            />
          ) : null}
          {iv.resumed && !resumeSeen && !paused && !finished && !held ? (
            <ResumeCard
              where={(() => {
                const key = session.currentKey();
                const sec = sections.find((x) => x.status === 'current');
                const text = key ? (session.text(key) ?? key) : '';
                return sec
                  ? t('interview.resumed.at', { section: sec.title, question: text })
                  : t('interview.resumed.atQuestion', { question: text });
              })()}
              when={
                iv.resumed.updatedAt
                  ? ago(i18n.language, iv.resumed.updatedAt, Date.parse(iv.resumed.serverTime))
                  : null
              }
              count={answered.filter((a) => visited.has(a.key)).length}
              note={iv.resumed.note}
              lastAnswered={(() => {
                const current = session.currentKey();
                const before = answered.filter((a) => visited.has(a.key) && a.key !== current);
                const last = before[before.length - 1]?.key;
                return last && session.canJumpTo(last) ? last : null;
              })()}
              onJump={(key) => {
                session.jumpTo(key);
                iv.onChange();
                setResumeSeen(true);
              }}
              onDismiss={() => setResumeSeen(true)}
            />
          ) : null}
          {held ? null : paused ? (
            <div className="flex flex-col items-start gap-3" data-testid="paused">
              <p role="status">{t('interview.paused')}</p>
              <div className="flex flex-wrap gap-3">
                <Button type="button" onClick={iv.resume}>
                  {t('interview.resume')}
                </Button>
                {finished ? (
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={submitting}
                    onClick={() => void submit()}
                  >
                    {t('interview.submit')}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : (
            <InterviewRunner
              session={session}
              mode={payload.interview.mode}
              lang={lang}
              formatLocale={chosenFormatLocale()}
              onChange={() => {
                // Once the interviewer goes on, where it stopped is no longer news.
                setResumeSeen(true);
                iv.onChange();
              }}
              specialKeys={{ DK: keys.dontKnow, RF: keys.refused }}
              done={{
                details: (
                  <EndSummary
                    session={session}
                    duration={clock(iv.clock?.activeMs() ?? 0)}
                    answered={answered.length}
                  />
                ),
                action: (
                  <Button type="button" disabled={submitting} onClick={() => void submit()}>
                    {t('interview.submit')}
                  </Button>
                ),
              }}
            />
          )}
        </section>
        <CaseDetails
          label={t('interview.side')}
          summary={caseSummary(
            session,
            caseData,
            sections.find((x) => x.status === 'current')?.title ?? null,
            t,
          )}
          open={caseOpen}
          onToggle={() => setCaseOpen((o) => !o)}
          shown={side}
        >
          <section aria-labelledby="iv-sections">
            <h2 id="iv-sections" className="mb-1 font-semibold">
              {t('interview.sections')}
            </h2>
            <ol ref={navRef} className="flex flex-col gap-1" data-testid="section-nav">
              {sections.map((s) => {
                const can = !!s.first && s.status !== 'locked' && session.canJumpTo(s.first);
                return (
                  <li key={s.id}>
                    <button
                      type="button"
                      disabled={!can || paused || !!held}
                      aria-current={s.status === 'current' ? 'step' : undefined}
                      className="flex w-full min-w-0 justify-between gap-2 rounded px-2 py-1 text-left hover:bg-indigo-50 disabled:text-slate-500 aria-[current=step]:bg-indigo-100 pointer-coarse:min-h-11 pointer-coarse:items-center"
                      onClick={() => {
                        session.jumpTo(must(s.first, `the first question of section ${s.id}`));
                        iv.onChange();
                      }}
                    >
                      <span className="min-w-0 [overflow-wrap:anywhere]">{s.title}</span>
                      <span className="flex-none text-xs">
                        {t(`interview.section.${s.status}`)}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>
          {Object.keys(fieldworkData).length || payload.context.addresses?.length ? (
            <FieldworkData
              data={fieldworkData}
              addresses={payload.context.addresses ?? []}
              headingId="iv-fieldwork"
            />
          ) : null}
          <SampleData session={session} data={caseData} headingId="iv-sample" />
          <AnswersSoFar session={session} headingId="iv-answers" />
        </CaseDetails>
      </div>
      {/* The date and duration written on a paper form: optional, under the question (R9). */}
      {payload.interview.mode === 'PAPI' ? (
        <PaperMeta
          second={payload.interview.entryPass === 2}
          onSave={(meta) => iv.paperMeta(meta)}
        />
      ) : null}

      {/* The interview's own actions. On a phone, fixed at the bottom of the screen in one line
          (Note, Pause, "⋯"), clear of the home indicator, with 44 px buttons; the page keeps its
          height free below the content (R10). On a tablet, it stays at the bottom while the
          page scrolls; from 1024 px, under the question. Which buttons show is CSS alone: a
          menu or dialog opened from here stays open when the screen turns. */}
      <footer
        ref={barRef}
        className="z-10 flex flex-wrap items-center gap-2 border-t border-slate-200 bg-ground px-4 py-2 max-sm:fixed max-sm:inset-x-0 max-sm:bottom-0 max-sm:z-20 max-sm:flex-nowrap max-sm:pb-[max(0.5rem,env(safe-area-inset-bottom))] max-sm:[&_button]:min-h-11 max-sm:[&_button]:px-4 sm:sticky sm:bottom-0 sm:-mx-4 min-[900px]:max-lg:mr-[calc(-2rem-var(--pane-right,0px))] min-[900px]:max-lg:ml-[calc(-2rem-var(--pane-left,0px))] min-[900px]:max-lg:pr-[calc(2rem+var(--pane-right,0px))] min-[900px]:max-lg:pl-[calc(2rem+var(--pane-left,0px))] lg:static lg:mx-0 lg:border-0 lg:bg-transparent lg:p-0 [&_button]:pointer-coarse:min-h-11"
        data-testid="interview-actions"
      >
        {/* Under 1024 px the case details have their own line under the question. */}
        <button
          type="button"
          className={`${smallBtn} max-lg:hidden`}
          onClick={() => setSide((s) => !s)}
        >
          {side ? t('interview.hideSide') : t('interview.showSide')}
        </button>
        <button
          type="button"
          className={smallBtn}
          disabled={!!held}
          onClick={() => setNoteOpen(true)}
          aria-keyshortcuts="Control+M"
        >
          {t('interview.note')}
        </button>
        <button
          type="button"
          className={smallBtn}
          disabled={!!held}
          onClick={paused ? iv.resume : iv.pause}
          aria-keyshortcuts="Control+P"
        >
          {paused ? t('interview.resume') : t('interview.pause')}
        </button>
        {/* On a phone the bar keeps one line: leaving goes under "⋯". */}
        <MoreMenu
          label={t('interview.moreActions')}
          className={`${smallBtn} sm:hidden`}
          unstyled
          entries={[
            {
              type: 'item',
              id: 'suspend',
              label: t('interview.suspend'),
              onSelect: () => void suspend(),
            },
          ]}
        />
        <button
          type="button"
          className={`${smallBtn} max-sm:hidden`}
          onClick={() => void suspend()}
        >
          {t('interview.suspend')}
        </button>
        {/* Keyboard shortcuts mean nothing on a touch screen or a phone. (A local rule for now:
            the common attribute for keyboard hints, R8, is to replace it.) */}
        <button
          type="button"
          className={`${smallBtn} max-sm:hidden pointer-coarse:hidden [@media(hover:none)]:hidden`}
          onClick={() => setHelp(true)}
          aria-keyshortcuts="?"
        >
          {t('interview.help')}
        </button>
        <p role="status" aria-live="polite" className="min-w-0 text-sm max-sm:truncate">
          {message}
        </p>
      </footer>

      {noteOpen ? (
        <Dialog
          title={t('interview.noteTitle', { key: session.currentKey() ?? '' })}
          onClose={() => setNoteOpen(false)}
          footer={
            <>
              <Button type="button" variant="secondary" onClick={() => setNoteOpen(false)}>
                {t('interview.close')}
              </Button>
              <Button type="submit" form="interview-note" disabled={!noteText.trim()}>
                {t('interview.noteSave')}
              </Button>
            </>
          }
        >
          <form
            id="interview-note"
            className="flex flex-col gap-3 text-sm"
            onSubmit={(e) => {
              e.preventDefault();
              if (!noteText.trim()) return;
              iv.note(noteText.trim());
              setNoteText('');
              setNoteOpen(false);
              setMessage({ key: 'interview.noteAdded' });
            }}
          >
            <label className="flex flex-col gap-1">
              <span className="font-medium">{t('interview.noteText')}</span>
              <textarea
                className={`${inputCls} min-h-[5rem]`}
                value={noteText}
                onChange={(e) => setNoteText(e.target.value)}
              />
            </label>
          </form>
        </Dialog>
      ) : null}
      {help ? (
        <Dialog
          title={t('interview.help')}
          onClose={() => setHelp(false)}
          footer={
            <Button type="button" onClick={() => setHelp(false)}>
              {t('interview.close')}
            </Button>
          }
        >
          <ul className="flex flex-col gap-1 text-sm" data-testid="shortcuts">
            {(['next', 'back', 'codes', 'special', 'note', 'goTo', 'pause', 'help'] as const).map(
              (k) => (
                <li key={k}>
                  {t(`interview.keys.${k}`, {
                    dk: keys.dontKnow,
                    rf: keys.refused,
                    note: keys.note.toUpperCase(),
                    nav: keys.navigator.toUpperCase(),
                    pause: keys.pause.toUpperCase(),
                  })}
                </li>
              ),
            )}
          </ul>
        </Dialog>
      ) : null}
    </div>
  );
}

function SaveBadge({ state }: { state: SaveState }) {
  const { t } = useTranslation();
  const cls: Record<SaveState, string> = {
    saved: 'text-emerald-ink-800',
    saving: 'text-slate-600',
    local: 'text-amber-ink-800',
    error: 'text-red-ink-800',
  };
  return (
    <span
      role="status"
      aria-live="polite"
      className={`ml-auto whitespace-nowrap text-xs font-medium sm:text-sm ${cls[state]}`}
      data-testid="save-status"
      data-status={state}
    >
      {t(`interview.save.${state}`)}
    </span>
  );
}

/** What the reviewer asked to fix, beside the interview being corrected (R1). */
function ReturnedComments({
  interviewId,
  onGoTo,
}: {
  interviewId: string;
  /** Moves the interview to a commented question; false when it cannot be reached. */
  onGoTo?: (key: string) => boolean;
}) {
  const { t } = useTranslation();
  const [comments, setComments] = useState<ReviewComment[]>([]);
  useEffect(() => {
    void api<{ comments: ReviewComment[] }>(`/review/interviews/${interviewId}`).then(
      (d) => setComments(d.comments),
      () => setComments([]),
    );
  }, [interviewId]);
  if (!comments.length) return null;
  return (
    <section
      aria-label={t('review.returned.comments')}
      className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-2 text-sm"
      data-testid="returned-comments"
    >
      <h2 className="mb-1 font-semibold">{t('review.returned.comments')}</h2>
      <ul className="flex flex-col gap-1">
        {comments.map((c) => (
          <li key={c.id}>
            {c.variable ? <span className="mr-1 font-mono text-xs">{c.variable}</span> : null}
            {c.body} <span className="text-xs text-slate-600">— {c.author}</span>
            {c.resolvedAt ? (
              <span className="ml-1 text-xs text-slate-600">({t('review.screen.resolved')})</span>
            ) : null}
            {c.variable && onGoTo ? (
              <button
                type="button"
                className="ml-2 text-xs text-indigo-ink-700 underline"
                onClick={() => onGoTo(must(c.variable, 'the variable of the comment'))}
              >
                {t('review.returned.goTo', { key: c.variable })}
              </button>
            ) : null}
          </li>
        ))}
      </ul>
    </section>
  );
}

/**
 * An interview held by another device or browser of the interviewer's: where it is, and a way
 * to continue it here (the server's takeover), unless the case is downloaded to that device or
 * the project is closed. Taking over says first what it means for the other copy.
 */
export function HeldElsewhereNotice({
  held,
  place,
  onTakeOver,
  onBack,
}: {
  held: HeldElsewhere;
  place: string;
  onTakeOver: () => Promise<void>;
  onBack: () => void;
}) {
  const { t, i18n } = useTranslation();
  const confirm = useConfirm();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useNote();
  const when = held.lastSeenAt ? ago(i18n.language, held.lastSeenAt) : null;
  const takeOver = async () => {
    const yes = await confirm({
      title: t('interview.elsewhere.confirmTitle'),
      message: t('interview.elsewhere.confirmBody'),
      confirmLabel: t('interview.elsewhere.takeOver'),
    });
    if (!yes) return;
    setBusy(true);
    setMessage(null);
    try {
      await onTakeOver();
    } catch (e) {
      setMessage({ error: e });
      setBusy(false);
    }
  };
  return (
    <section
      aria-labelledby="held-elsewhere-title"
      className="flex flex-col items-start gap-3 rounded-md border border-amber-300 bg-amber-50 p-4 text-sm"
      data-testid="held-elsewhere"
    >
      {/* Announced when it appears; a heading itself cannot take the alert role. */}
      <div role="alert">
        <h2 id="held-elsewhere-title" className="text-base font-semibold">
          {t('interview.elsewhere.title')}
        </h2>
      </div>
      <p>
        {t('interview.elsewhere.body')}
        {when ? ` ${t('interview.elsewhere.lastSeen', { when })}` : ''}
      </p>
      {held.refused ? (
        <p data-testid="held-elsewhere-refused">
          {t(`interview.elsewhere.refused.${held.refused}`)}
        </p>
      ) : (
        <p>{t('interview.elsewhere.hint')}</p>
      )}
      <div className="flex flex-wrap gap-3">
        {held.refused ? null : (
          <Button type="button" disabled={busy} onClick={() => void takeOver()}>
            {t('interview.elsewhere.takeOver')}
          </Button>
        )}
        <Button type="button" variant="secondary" onClick={onBack}>
          {t('interview.backTo', { place })}
        </Button>
      </div>
      <p role="status" aria-live="polite" className="empty:hidden">
        {message}
      </p>
    </section>
  );
}

/** Shown when an interview is taken up again: where it stopped, and how long ago (176). */
function ResumeCard({
  where,
  when,
  count,
  note,
  lastAnswered,
  onJump,
  onDismiss,
}: {
  where: string;
  when: string | null;
  count: number;
  /** The interviewer's latest note on the interview. */
  note: string | null;
  lastAnswered: string | null;
  onJump(key: string): void;
  onDismiss(): void;
}) {
  const { t } = useTranslation();
  const summary = (
    <>
      {where} {when ? t('interview.resumed.ago', { when }) : null}{' '}
      {t('interview.resumed.answered', { count })}
    </>
  );
  // On a phone the card is short (its title, an ⓘ with where it stopped, and its buttons), so
  // the question and Back / Next still fit on the first screen.
  return (
    <section
      aria-label={t('interview.resumed.title')}
      className="mb-4 flex flex-col gap-2 rounded-lg border border-sky-200 bg-sky-50 px-4 py-3 text-sm text-sky-ink-900 max-sm:mb-2 max-sm:flex-row max-sm:flex-wrap max-sm:items-center max-sm:px-3 max-sm:py-2"
      data-testid="resume-card"
    >
      <div className="flex items-center max-sm:mr-auto">
        <h2 className="font-semibold">{t('interview.resumed.title')}</h2>
        <span className="sm:hidden">
          <InfoTip
            id="resumed"
            term={t('interview.resumed.title')}
            align="start"
            text={
              <>
                {summary}
                {note ? (
                  <span className="mt-1.5 block">
                    <strong className="font-semibold">{t('interview.resumed.note')}</strong>{' '}
                    <q className="whitespace-pre-wrap">{note}</q>
                  </span>
                ) : null}
              </>
            }
          />
        </span>
      </div>
      <p className="max-sm:hidden">{summary}</p>
      {note ? (
        <p data-testid="resume-note" className="max-sm:hidden">
          <span className="font-medium">{t('interview.resumed.note')}</span>{' '}
          <q className="whitespace-pre-wrap">{note}</q>
        </p>
      ) : null}
      {/* On a phone the ✕ closes the title's line, at its right, and the jump takes the line
          under it: side by side they did not fit and the ✕ fell alone onto a third line. */}
      <div className="flex flex-wrap gap-2 max-sm:contents">
        {lastAnswered ? (
          <button
            type="button"
            className={`${smallBtn} max-sm:order-2 max-sm:w-full`}
            onClick={() => onJump(lastAnswered)}
          >
            {t('interview.resumed.lastAnswer')}
          </button>
        ) : null}
        {/* On a phone a 44 px ✕ (named "Continue here"). */}
        <button
          type="button"
          className={`${smallBtn} max-sm:order-1 max-sm:grid max-sm:size-11 max-sm:place-items-center max-sm:p-0`}
          title={t('interview.resumed.dismiss')}
          onClick={onDismiss}
        >
          <span className="max-sm:sr-only">{t('interview.resumed.dismiss')}</span>
          <CloseIcon className="h-4 w-4 sm:hidden" />
        </button>
      </div>
    </section>
  );
}

/** What the interview came to, above the submit button in the end card (175). */
function EndSummary({
  session,
  duration,
  answered,
}: {
  session: InterviewSession;
  duration: string;
  answered: number;
}) {
  const { t } = useTranslation();
  const questions = session.path().filter((e) => e.kind === 'question');
  const values = questions.map((e) => session.getAnswer(e.key));
  const unanswered = values.filter((v) => v === null).length;
  const special = values.filter((v) => !!v && typeof v === 'object' && '$special' in v).length;
  return (
    <div className="flex flex-col gap-2 text-sm" data-testid="end-summary">
      <ScriptBox scripts={session.scriptsFor({ at: 'end' })} />
      <p>
        {[
          t('interview.end.summary', { duration }),
          t('interview.end.answered', { count: answered }),
          unanswered ? t('interview.end.unanswered', { count: unanswered }) : null,
          special ? t('interview.end.special', { count: special }) : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </p>
      <p className="text-slate-600">{t('interview.end.hint')}</p>
    </div>
  );
}
