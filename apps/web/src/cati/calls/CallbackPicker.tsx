import { utcToZoned } from '@wansurvey/schema';
import { useTranslation } from 'react-i18next';
import { wordsLocale } from '../../format.js';
import { controlCls, smallBtn } from '../../ui/fields.js';
import { fromNow, longWhen } from '../calls-logic.js';
import { localAt } from './helpers.js';

/** When to call back (in the respondent's zone), for whom, with the shortcuts and what is wrong. */
export function CallbackPicker({
  tz,
  now,
  hours,
  anyHour,
  callback,
  setCallback,
  callbackDate,
  callbackProblem,
  callbackFor,
  setCallbackFor,
}: {
  tz: string;
  now: number;
  hours: { from: string; to: string };
  anyHour: boolean;
  callback: string;
  setCallback: (v: string) => void;
  callbackDate: Date | null;
  callbackProblem: 'none' | 'past' | 'hours' | null;
  callbackFor: 'me' | 'anyone';
  setCallbackFor: (v: 'me' | 'anyone') => void;
}) {
  const { t, i18n } = useTranslation();
  return (
    <div
      className="flex flex-col gap-2 rounded-md border border-indigo-200 bg-indigo-50/50 p-3 text-sm"
      data-testid="callback-picker"
    >
      <label className="flex flex-col gap-1">
        <span className="font-medium">{t('cati.callbackAt', { tz })}</span>
        <input
          type="datetime-local"
          className={`${controlCls} w-auto`}
          value={callback}
          min={utcToZoned(new Date(now), tz)}
          onChange={(e) => setCallback(e.target.value)}
          aria-describedby="callback-when callback-hours callback-problem"
          aria-invalid={callbackProblem ? true : undefined}
        />
      </label>
      <p
        id="callback-when"
        className="empty:hidden font-medium"
        aria-live="polite"
        data-testid="callback-when"
      >
        {callbackDate && !Number.isNaN(callbackDate.getTime())
          ? t('cati.callbackWhen', {
              when: longWhen(callbackDate, tz, wordsLocale(i18n.language)),
              rel: fromNow(callbackDate, now, i18n.language),
            })
          : ''}
      </p>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={smallBtn}
          onClick={() => setCallback(localAt(tz, { minutes: 60 }))}
        >
          {t('cati.inHour')}
        </button>
        {[anyHour ? '10:00' : hours.from, '18:00'].map((hhmm) => (
          <button
            key={hhmm}
            type="button"
            className={smallBtn}
            onClick={() => setCallback(localAt(tz, { days: 1, hhmm }))}
          >
            {t('cati.tomorrowAt', { time: hhmm })}
          </button>
        ))}
      </div>
      <p id="callback-hours" className="text-slate-600">
        {anyHour ? t('cati.callbackAnyHour') : t('cati.callbackHours', hours)}
      </p>
      <p id="callback-problem" className="empty:hidden font-medium text-red-ink-800">
        {callbackProblem === 'hours'
          ? t('cati.outsideHours')
          : callbackProblem === 'past'
            ? t('cati.inPast')
            : ''}
      </p>
      <fieldset className="flex gap-4">
        <legend className="mb-1 font-medium">{t('cati.callbackFor')}</legend>
        {(['me', 'anyone'] as const).map((w) => (
          <label key={w} className="flex items-center gap-1.5">
            <input
              type="radio"
              name="callback-for"
              checked={callbackFor === w}
              onChange={() => setCallbackFor(w)}
            />
            {w === 'me' ? t('cati.forMe') : t('cati.forAnyone')}
          </label>
        ))}
      </fieldset>
    </div>
  );
}
