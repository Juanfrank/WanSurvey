import {
  addDays,
  caseDueAt,
  CaseExpiry,
  caseExpiryOf,
  CASE_EXPIRY_MAX_DAYS,
  CASE_EXPIRY_MAX_HOURS,
  localDate,
  zonedToUtc,
  type CaseExpiryFrom,
  type FieldworkSettings,
} from '@wansurvey/schema';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { controlCls, FoldedHelp, smallBtn } from '../designer/fields.js';
import { wordsLocale } from '../format.js';

type Choice = 'none' | CaseExpiryFrom;
const CHOICES: Choice[] = ['none', 'assigned', 'added', 'date', 'deadline'];

/** The Monday after today at 10:00 in the project's zone: the start of the example. */
function sampleStart(tz: string) {
  const today = localDate(new Date(), tz);
  const weekday = new Date(`${today}T00:00:00Z`).getUTCDay();
  return zonedToUtc(`${addDays(today, (8 - weekday) % 7 || 7)}T10:00`, tz);
}

/**
 * The case deadline of the project's settings (Operation › Assignment): how a case expires
 * (from its assignment, its addition, a date, or at a fixed date), the period, calendar or
 * business days with the holidays, whether the time of day counts, and an example worked out
 * live with the same function the server uses.
 */
export function CaseExpiryEditor({
  value,
  timezone,
  onChange,
}: {
  value: FieldworkSettings;
  timezone: string;
  onChange: (f: FieldworkSettings) => void;
}) {
  const { t, i18n } = useTranslation();
  // The rule as the server reads it: an older project's days show as the hours they count.
  // The older fields stay as they are until the form is edited.
  const rule = caseExpiryOf(value);
  const choice: Choice = rule?.from ?? 'none';
  const [holiday, setHoliday] = useState('');
  const k = (key: string) => `cases.settings.expiryRule.${key}`;

  /** Every edit writes the new rule and drops the older fields. */
  const set = (next: CaseExpiry | null) =>
    onChange({ ...value, caseExpiry: next, caseExpiryHours: null, caseExpiryDays: null });
  const patch = (p: Partial<CaseExpiry>) => set({ ...(rule ?? CaseExpiry.parse({})), ...p });

  const pick = (c: Choice) => {
    if (c === 'none') return set(null);
    const base = rule ?? CaseExpiry.parse({});
    const needsDate = c === 'date' || c === 'deadline';
    patch({
      from: c,
      fromDate: needsDate ? (base.fromDate ?? localDate(new Date(), timezone)) : base.fromDate,
      amount: c === 'deadline' ? base.amount : Math.max(1, base.amount),
    });
  };

  const fmt = new Intl.DateTimeFormat(wordsLocale(i18n.language), {
    timeZone: timezone,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const preview = (() => {
    if (!rule) return null;
    const parsed = CaseExpiry.safeParse(rule);
    if (!parsed.success) return null;
    const start = sampleStart(timezone);
    const due = caseDueAt(parsed.data, timezone, { assignedAt: start, addedAt: start });
    if (!due) return null;
    if (rule.from === 'date' || rule.from === 'deadline')
      return t(k('previewAll'), { due: fmt.format(due) });
    return t(k(rule.from === 'added' ? 'previewAdded' : 'previewAssigned'), {
      start: fmt.format(start),
      due: fmt.format(due),
    });
  })();

  const periodShown = rule && rule.from !== 'deadline';
  const max = rule?.unit === 'hours' ? CASE_EXPIRY_MAX_HOURS : CASE_EXPIRY_MAX_DAYS;
  const dateShown = rule && (rule.from === 'date' || rule.from === 'deadline');
  const holidays = rule?.holidays ?? [];

  return (
    <fieldset className="flex min-w-0 flex-col gap-2" data-testid="case-expiry">
      <legend className="mb-1 font-medium">{t(k('title'))}</legend>
      <div className="flex flex-wrap items-center gap-2">
        <label htmlFor="settings-expiry-from">{t(k('how'))}</label>
        <select
          id="settings-expiry-from"
          className={controlCls}
          value={choice}
          aria-describedby="settings-expiry-help"
          data-testid="expiry-from"
          onChange={(e) => pick(e.target.value as Choice)}
        >
          {CHOICES.map((c) => (
            <option key={c} value={c}>
              {t(k(`from.${c}`))}
            </option>
          ))}
        </select>
      </div>

      {periodShown ? (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="settings-expiry">{t(k('period'))}</label>
          <input
            id="settings-expiry"
            type="number"
            min={1}
            max={max}
            className={`${controlCls} w-24`}
            value={rule.amount}
            onChange={(e) =>
              patch({ amount: Math.min(max, Math.max(1, Number(e.target.value) || 1)) })
            }
          />
          <select
            className={controlCls}
            aria-label={t('cases.settings.expiryUnit')}
            value={rule.unit}
            onChange={(e) => {
              // The same period in the other unit: 48 hours are 2 days.
              const unit = e.target.value as CaseExpiry['unit'];
              const amount =
                unit === 'days'
                  ? Math.min(CASE_EXPIRY_MAX_DAYS, Math.max(1, Math.ceil(rule.amount / 24)))
                  : Math.min(CASE_EXPIRY_MAX_HOURS, rule.amount * 24);
              patch({ unit, amount: unit === rule.unit ? rule.amount : amount });
            }}
          >
            <option value="hours">{t('cases.settings.hours')}</option>
            <option value="days">{t('cases.settings.days')}</option>
          </select>
          <select
            className={controlCls}
            aria-label={t(k('dayKind'))}
            data-testid="expiry-day-kind"
            value={rule.dayKind}
            onChange={(e) => patch({ dayKind: e.target.value as CaseExpiry['dayKind'] })}
          >
            <option value="calendar">{t(k('calendar'))}</option>
            <option value="business">{t(k('business'))}</option>
          </select>
        </div>
      ) : null}

      {dateShown ? (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="settings-expiry-date">
            {t(k(rule.from === 'deadline' ? 'deadlineDate' : 'fromDate'))}
          </label>
          <input
            id="settings-expiry-date"
            type="date"
            required
            className={`${controlCls} w-auto max-w-full`}
            aria-invalid={!rule.fromDate}
            value={rule.fromDate ?? ''}
            onChange={(e) => patch({ fromDate: e.target.value || null })}
          />
          <label htmlFor="settings-expiry-time">{t(k('time'))}</label>
          <input
            id="settings-expiry-time"
            type="time"
            className={`${controlCls} w-auto max-w-full`}
            value={rule.fromTime ?? ''}
            onChange={(e) => patch({ fromTime: e.target.value || null })}
          />
        </div>
      ) : null}

      {periodShown && rule.unit === 'days' ? (
        <label className="flex items-start gap-2">
          <input
            type="checkbox"
            className="mt-0.5"
            data-testid="expiry-exact-time"
            checked={rule.exactTime}
            onChange={(e) => patch({ exactTime: e.target.checked })}
          />
          {t(k('exactTime'))}
        </label>
      ) : null}

      {periodShown && rule.dayKind === 'business' ? (
        <details className="text-sm" open={holidays.length > 0} data-testid="expiry-holidays">
          <summary className="cursor-pointer">
            {t(k('holidays'), { count: holidays.length })}
          </summary>
          <div className="mt-2 flex flex-col gap-2">
            {holidays.length ? (
              <ul className="flex flex-wrap gap-1.5">
                {holidays.map((d) => (
                  <li
                    key={d}
                    className="flex items-center gap-1 rounded-full border border-slate-300 px-2 py-0.5"
                  >
                    {d}
                    <button
                      type="button"
                      className="text-slate-600 hover:text-red-ink-800"
                      aria-label={t(k('removeHoliday'), { date: d })}
                      onClick={() => patch({ holidays: holidays.filter((x) => x !== d) })}
                    >
                      ×
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="date"
                className={`${controlCls} w-auto max-w-full`}
                aria-label={t(k('holidayDate'))}
                value={holiday}
                onChange={(e) => setHoliday(e.target.value)}
              />
              <button
                type="button"
                className={smallBtn}
                disabled={!holiday || holidays.includes(holiday)}
                onClick={() => {
                  patch({ holidays: [...holidays, holiday].sort() });
                  setHoliday('');
                }}
              >
                {t(k('addHoliday'))}
              </button>
            </div>
          </div>
        </details>
      ) : null}

      {preview ? (
        <p className="text-slate-700" aria-live="polite" data-testid="expiry-preview">
          {preview}
        </p>
      ) : null}
      <FoldedHelp id="settings-expiry-help" className="max-w-prose">
        {t(k('help'))}
      </FoldedHelp>
    </fieldset>
  );
}
