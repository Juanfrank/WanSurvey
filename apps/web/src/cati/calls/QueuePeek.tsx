import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { dateTime, timeOnly } from '../../format.js';
import type { Peek } from './types.js';

/**
 * Out of calling hours, the hours (each respondent's own time) and when calling can start, so
 * an interviewer with an empty queue knows when to come back; empty when not said.
 */
export function opensText(
  t: TFunction,
  opensAt: string | null | undefined,
  hours: { from: string; to: string } | null | undefined,
) {
  return [
    hours ? t('cati.hoursAre', hours) : '',
    opensAt ? t('cati.opensAt', { time: dateTime(opensAt) }) : '',
  ]
    .filter(Boolean)
    .join(' ');
}

export function QueuePeek({
  peek,
  now,
  hideReason,
}: {
  peek: Peek;
  now: number;
  hideReason: boolean;
}) {
  const { t } = useTranslation();
  const n = peek.next;
  if (!n && hideReason) return null;
  const when = (at: string) =>
    new Date(at).toDateString() === new Date(now).toDateString() ? timeOnly(at) : dateTime(at);
  const text = !n
    ? `${t(`cati.reason.${peek.reason ?? 'empty'}`, { defaultValue: t('cati.reason.empty') })}${
        peek.reason === 'outside_hours' && (peek.opensAt || peek.hours)
          ? ` ${opensText(t, peek.opensAt, peek.hours)}`
          : ''
      }${peek.nextAt ? ` ${t('cati.nextCallback', { time: dateTime(peek.nextAt) })}` : ''}`
    : n.kind === 'new'
      ? t('cati.peek.new')
      : n.kind === 'retry'
        ? t('cati.peek.retry', { count: n.attempts })
        : n.kind === 'open'
          ? t('cati.peek.open', { id: n.externalId })
          : n.kind === 'pinned'
            ? t('cati.peek.pinned', { id: n.externalId })
            : n.at && Date.parse(n.at) < now
              ? t('cati.peek.callbackOverdue', { time: when(n.at) })
              : t('cati.peek.callback', { time: n.at ? when(n.at) : '' });
  return (
    <p
      className="rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm shadow-sm"
      data-testid="queue-peek"
      data-kind={n?.kind ?? 'none'}
    >
      <span className="font-semibold">{t('cati.peek.label')}</span> {text}
    </p>
  );
}
