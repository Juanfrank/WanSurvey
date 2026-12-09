import { useTranslation } from 'react-i18next';
import { wordsLocale } from '../../format.js';
import { clock } from './helpers.js';
import type { Served } from './types.js';

/** The served case's title row: its number, attempts, the respondent's time and the call timer. */
export function CaseHeader({
  served,
  now,
  tz,
  servedAt,
  outcomeAt,
}: {
  served: Served;
  now: number;
  tz: string;
  servedAt: number;
  outcomeAt: number;
}) {
  const { t, i18n } = useTranslation();
  const theirTime = (at: Date, zone: string) =>
    at.toLocaleString(wordsLocale(i18n.language), {
      timeZone: zone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  return (
    <header className="flex flex-wrap items-baseline gap-x-5 gap-y-1">
      <h3 className="text-lg font-semibold">{t('cati.case', { id: served.case.externalId })}</h3>
      <span className="text-sm text-slate-600">
        {t('cati.attempts', { count: served.case.attempts })}
      </span>
      <span className="text-sm" data-testid="their-time">
        {t('cati.theirTime', { time: theirTime(new Date(now), tz), tz })}
      </span>
      <dl className="flex gap-4 text-sm">
        <div>
          <dt className="text-xs text-slate-600">{t('cati.callTime')}</dt>
          <dd className="font-mono" data-testid="call-timer">
            {clock((outcomeAt || now) - servedAt)}
          </dd>
        </div>
        {outcomeAt ? (
          <div>
            <dt className="text-xs text-slate-600">{t('cati.wrapUp')}</dt>
            <dd className="font-mono">{clock(now - outcomeAt)}</dd>
          </div>
        ) : null}
      </dl>
    </header>
  );
}
