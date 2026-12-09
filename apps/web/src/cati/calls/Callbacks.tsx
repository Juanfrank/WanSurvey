import { useTranslation } from 'react-i18next';
import { wordsLocale } from '../../format.js';
import { smallBtn } from '../../ui/fields.js';
import { PhoneIcon } from '../../routes/icons.js';
import type { Callback } from './types.js';

/**
 * The caller's callbacks and appointments, in three groups: due now, later today and coming
 * up. Each says when (in the caller's and the respondent's time), for whom, who booked it and
 * why, and can be called straight away when the queue rules allow it.
 */
export function Callbacks({
  rows,
  now,
  canCall,
  onCall,
  onPin,
}: {
  rows: Callback[];
  now: number;
  canCall: boolean;
  onCall(c: Callback): void;
  onPin(c: Callback): void | Promise<void>;
}) {
  const { t, i18n } = useTranslation();
  const endOfDay = new Date(now);
  endOfDay.setHours(23, 59, 59, 999);
  const group = (c: Callback) => {
    const at = new Date(c.at).getTime();
    return at <= now ? 'overdue' : at <= endOfDay.getTime() ? 'today' : 'later';
  };
  const groups = (['overdue', 'today', 'later'] as const)
    .map((g) => ({ g, items: rows.filter((c) => group(c) === g) }))
    .filter((x) => x.items.length);
  const fmt = (at: Date, opts: Intl.DateTimeFormatOptions) =>
    at.toLocaleString(wordsLocale(i18n.language), opts);

  return (
    <section aria-labelledby="calls-callbacks" className="flex flex-col gap-3">
      <h3 id="calls-callbacks" className="text-base font-bold max-sm:sr-only">
        {t('cati.callbacks')}
      </h3>
      {!groups.length ? <p className="text-slate-600">{t('cati.noCallbacks')}</p> : null}
      <div className="flex flex-col gap-4" data-testid="callbacks">
        {groups.map(({ g, items }) => (
          <section key={g} aria-labelledby={`cb-${g}`} data-testid={`callbacks-${g}`}>
            <h4 id={`cb-${g}`} className="eyebrow mb-1.5">
              {t(`cati.callbacksGroup.${g}`)} · {items.length}
            </h4>
            <ul className="flex flex-col gap-2">
              {items.map((c) => {
                const at = new Date(c.at);
                const sameDay = at.toDateString() === new Date(now).toDateString();
                const when = fmt(
                  at,
                  sameDay ? { timeStyle: 'short' } : { dateStyle: 'medium', timeStyle: 'short' },
                );
                return (
                  <li
                    key={c.caseId}
                    data-case-id={c.caseId}
                    className={`flex flex-col gap-1 rounded-lg border bg-white p-3 shadow-sm ${
                      g === 'overdue' ? 'border-amber-300 bg-amber-50' : 'border-slate-200'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <b className="text-navy">{c.externalId}</b>
                      <span className="rounded-full bg-indigo-50 px-2 text-xs font-semibold text-indigo-ink-700">
                        {t(`cati.kind.${c.kind}`)}
                      </span>
                      <span className="rounded-full bg-slate-100 px-2 text-xs font-semibold text-slate-700">
                        {c.mine
                          ? t('cati.forMeTag')
                          : c.forUserName
                            ? t('cati.forOther', { name: c.forUserName })
                            : t('cati.forAnyoneTag')}
                      </span>
                      {c.pinned ? (
                        <span className="rounded-full bg-indigo-600 px-2 text-xs font-semibold text-on-fill">
                          {t('cati.pinnedTag')}
                        </span>
                      ) : null}
                      {g === 'overdue' ? (
                        <span className="text-xs font-semibold text-amber-ink-900">
                          ({t('cati.due')})
                        </span>
                      ) : null}
                    </div>
                    <p className="tabular-nums">
                      {t('cati.yourTime', { time: when })}
                      <span className="block text-xs text-slate-600">
                        {t('cati.theirTime', {
                          time: fmt(at, {
                            timeZone: c.timezone,
                            weekday: 'short',
                            hour: '2-digit',
                            minute: '2-digit',
                          }),
                          tz: c.timezone,
                        })}
                      </span>
                    </p>
                    {c.bookedBy || c.note ? (
                      <p className="text-xs text-slate-600">
                        {c.bookedBy ? t('cati.bookedBy', { name: c.bookedBy }) : null}
                        {c.note ? <span className="block italic">“{c.note}”</span> : null}
                      </p>
                    ) : null}
                    <div className="flex flex-wrap items-center gap-2 pt-1">
                      <button
                        type="button"
                        className="inline-flex items-center gap-1.5 rounded-md bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-on-fill hover:bg-indigo-500 disabled:bg-slate-200 disabled:text-slate-600"
                        disabled={!canCall || !c.callableNow}
                        aria-label={t('cati.callNowCase', { id: c.externalId })}
                        onClick={() => onCall(c)}
                      >
                        <PhoneIcon className="h-3.5 w-3.5" />
                        {t('cati.callNow')}
                      </button>
                      <button
                        type="button"
                        className={smallBtn}
                        aria-pressed={c.pinned}
                        aria-label={t(c.pinned ? 'cati.unpinCase' : 'cati.pinCase', {
                          id: c.externalId,
                        })}
                        onClick={() => void onPin(c)}
                      >
                        {t(c.pinned ? 'cati.unpin' : 'cati.pin')}
                      </button>
                      {!c.callableNow && c.reason ? (
                        <span className="text-xs text-slate-600">
                          {t(`cati.notCallable.${c.reason}`, { defaultValue: c.reason })}
                        </span>
                      ) : null}
                    </div>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </div>
    </section>
  );
}
