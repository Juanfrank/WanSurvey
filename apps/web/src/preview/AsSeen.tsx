import type { InterviewSession } from '@wansurvey/logic';
import { InterviewRunner, pick } from '@wansurvey/renderer';
import type { Mode } from '@wansurvey/schema';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { sectionsOf } from '../interview/InterviewPage.js';
import { AnswersSoFar, CaseDetails, caseSummary, SampleData } from '../interview/side.js';
import { Shell } from '../respondent/RespondentPage.js';
import { chosenFormatLocale } from '../format.js';

const chrome =
  'rounded-md border border-slate-300 bg-white px-2.5 py-1 text-xs text-slate-700 disabled:opacity-60';

/**
 * The interview exactly as the people in the field see it: the interviewer's screen (case
 * details, sections, answers so far and the footer buttons) on a desktop for CATI or a tablet
 * for CAPI, and the respondent's page on a phone or a computer for CAWI. The buttons that need
 * a real case (note, pause, suspend) are shown but inactive.
 */
export function AsSeenFrame({
  session,
  mode,
  lang,
  onChange,
  context,
}: {
  session: InterviewSession;
  mode: Exclude<Mode, 'PAPI'>;
  lang: string;
  onChange(): void;
  context: { case?: Record<string, unknown> };
}) {
  const { t } = useTranslation();
  const [device, setDevice] = useState<'phone' | 'computer'>('phone');
  // The case details folded under the question in a narrow frame, as on the interview page.
  const [caseOpen, setCaseOpen] = useState(false);
  const title = pick(session.compiled.questionnaire.title, lang) ?? '';

  if (mode === 'CAWI') {
    const narrow = device === 'phone';
    return (
      <div className="flex flex-col items-center gap-3">
        <div role="group" aria-label={t('preview.asSeen.device')} className="flex gap-1">
          {(['phone', 'computer'] as const).map((d) => (
            <button
              key={d}
              type="button"
              aria-pressed={device === d}
              className="rounded-md border border-slate-300 px-3 py-1 text-sm aria-pressed:border-indigo-600 aria-pressed:bg-indigo-50 aria-pressed:font-semibold"
              onClick={() => setDevice(d)}
            >
              {t(`preview.asSeen.${d}`)}
            </button>
          ))}
        </div>
        <div
          className={
            narrow
              ? 'w-[390px] max-w-full overflow-hidden rounded-[2.25rem] border-[10px] border-slate-800 shadow-xl'
              : 'w-full overflow-hidden rounded-lg border border-slate-300 shadow-lg'
          }
          data-testid="as-seen-cawi"
          data-device={device}
        >
          {!narrow ? (
            <div
              aria-hidden
              className="flex gap-1.5 border-b border-slate-200 bg-slate-100 px-3 py-2 max-sm:hidden"
            >
              <span className="size-2.5 rounded-full bg-red-400" />
              <span className="size-2.5 rounded-full bg-amber-400" />
              <span className="size-2.5 rounded-full bg-emerald-400" />
            </div>
          ) : null}
          <div
            className={narrow ? 'max-h-[720px] overflow-y-auto' : 'max-h-[760px] overflow-y-auto'}
          >
            <Shell embedded title={title} status={t('preview.asSeen.saved')}>
              <InterviewRunner
                key={`cawi-${device}`}
                session={session}
                mode="CAWI"
                lang={lang}
                formatLocale={chosenFormatLocale()}
                onChange={onChange}
                narrow={narrow}
              />
            </Shell>
          </div>
        </div>
      </div>
    );
  }

  const sections = sectionsOf(session, lang);
  const caseData = context.case ?? {};
  const screen = (
    <div
      className="@container flex flex-col gap-4 bg-slate-50 p-4"
      data-testid="as-seen-interviewer"
    >
      {/* In a narrow screen (a phone) one short line: the timers, always at 00:00 here, are
          left out so the question comes sooner. */}
      <header className="flex flex-wrap items-center gap-4 rounded-xl border border-slate-200 bg-white px-4 py-2 @max-md:gap-x-2 @max-md:gap-y-1 @max-md:px-3">
        <h2 className="text-lg font-semibold @max-md:text-base">{t('preview.asSeen.case')}</h2>
        <span className="rounded bg-indigo-100 px-2 py-0.5 text-xs font-medium text-indigo-ink-800">
          {mode}
        </span>
        <dl className="flex gap-4 text-sm @max-md:hidden">
          <div>
            <dt className="text-xs text-slate-600">{t('interview.elapsed')}</dt>
            <dd className="font-mono">00:00</dd>
          </div>
          <div>
            <dt className="text-xs text-slate-600">{t('interview.onQuestion')}</dt>
            <dd className="font-mono">00:00</dd>
          </div>
        </dl>
        <span className="ml-auto text-sm font-medium text-emerald-ink-800">
          {t('interview.save.saved')}
        </span>
      </header>
      {/* Narrower than 48 rem (a tablet, a phone), the question first and the case details
          folded below it, as the interview page does under 1024 px (R9). */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 @3xl:grid-cols-[16rem_minmax(0,1fr)]">
        <section className="min-w-0 rounded-xl border border-slate-200 bg-white p-5 shadow-sm [overflow-wrap:anywhere]">
          <InterviewRunner
            key={`iv-${mode}`}
            session={session}
            mode={mode}
            lang={lang}
            formatLocale={chosenFormatLocale()}
            onChange={onChange}
          />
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
          fold="frame"
        >
          <section>
            <h3 className="mb-1 font-semibold">{t('interview.sections')}</h3>
            <ol className="flex flex-col gap-1">
              {sections.map((s) => (
                <li
                  key={s.id}
                  className={`flex justify-between gap-2 rounded px-2 py-1 ${s.status === 'current' ? 'bg-indigo-100' : ''}`}
                >
                  <span className="min-w-0 [overflow-wrap:anywhere]">{s.title}</span>
                  <span className="flex-none text-xs">{t(`interview.section.${s.status}`)}</span>
                </li>
              ))}
            </ol>
          </section>
          <SampleData session={session} data={caseData} as="h3" />
          <AnswersSoFar session={session} as="h3" />
        </CaseDetails>
      </div>
      <footer className="flex flex-wrap items-center gap-2">
        {(['hideSide', 'note', 'pause', 'suspend', 'help'] as const).map((k) => (
          <button
            key={k}
            type="button"
            // As on the interview page: the details' own line replaces "Hide case details" in a
            // narrow frame, and a touch screen offers no keyboard shortcuts.
            className={`${chrome} ${
              k === 'hideSide'
                ? '@max-3xl:hidden'
                : k === 'help'
                  ? 'pointer-coarse:hidden [@media(hover:none)]:hidden'
                  : ''
            }`}
            disabled
            title={t('preview.asSeen.inactive')}
          >
            {t(`interview.${k}`)}
          </button>
        ))}
      </footer>
    </div>
  );

  return mode === 'CAPI' ? (
    <div className="flex justify-center">
      <div
        className="w-full max-w-[1100px] overflow-hidden rounded-[1.75rem] border-[14px] border-slate-800 shadow-xl"
        data-device="tablet"
      >
        {screen}
      </div>
    </div>
  ) : (
    <div
      className="overflow-hidden rounded-lg border border-slate-300 shadow-lg"
      data-device="desktop"
    >
      <div
        aria-hidden
        className="flex gap-1.5 border-b border-slate-200 bg-slate-100 px-3 py-2 max-sm:hidden"
      >
        <span className="size-2.5 rounded-full bg-red-400" />
        <span className="size-2.5 rounded-full bg-amber-400" />
        <span className="size-2.5 rounded-full bg-emerald-400" />
      </div>
      {screen}
    </div>
  );
}
