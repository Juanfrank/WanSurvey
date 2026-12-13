import { useTranslation } from 'react-i18next';
import { dispositionLabel } from '../../i18n-messages.js';
import { Badge, type Tone } from '../../routes/ui.js';
import { dateTime } from '../../format.js';
import type { SampleField } from '../../designer/vars.js';
import type { CaseRow } from '../hooks.js';
import { formatValue, MASK } from './helpers.js';

const reviewTone: Record<NonNullable<CaseRow['review']>, Tone> = {
  pending: 'info',
  approved: 'success',
  returned: 'warning',
  rejected: 'danger',
};

/**
 * A case's state in the list: its status and, below, what to know about it — free to take,
 * returned, its result and review once finished, or its next contact.
 */
export function StatusCell({
  r,
  own,
  onDevice,
}: {
  r: CaseRow;
  own: boolean;
  /**
   * The interviewer's own list on a project with face-to-face work: whether this case is
   * downloaded to this device (it can be worked without a connection) or not; undefined: not said.
   */
  onDevice?: boolean;
}) {
  const { t } = useTranslation();
  const open = r.status === 'assigned' || r.status === 'in_progress';
  // Phone work stands on cases not yet finished, free ones included (a callback for anyone).
  const pending = open || r.status === 'fresh';
  return (
    <>
      <StatusBadge status={r.status} />
      {onDevice !== undefined && open && r.assignedTo ? (
        <span
          className={`ml-1.5 rounded px-1.5 py-0.5 text-xs ${onDevice ? 'bg-emerald-100 text-emerald-ink-900' : 'bg-slate-100 text-slate-700'}`}
          data-testid="device-badge"
          data-on-device={onDevice}
          title={t(onDevice ? 'cases.list.onDeviceHelp' : 'cases.list.onlineOnlyHelp')}
        >
          {t(onDevice ? 'cases.list.onDevice' : 'cases.list.onlineOnly')}
        </span>
      ) : null}
      {own && !r.assignedTo ? (
        <span className="ml-1.5 rounded bg-sky-100 px-1.5 py-0.5 text-xs text-sky-ink-900">
          {t('cases.list.availableBadge')}
        </span>
      ) : null}
      {r.returned && open ? (
        <span
          className="ml-1.5 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-ink-900"
          data-testid="returned-badge"
        >
          {t('cases.list.returnedBadge')}
        </span>
      ) : null}
      {r.status === 'finalised' && (r.disposition || r.review) ? (
        <span
          className="ml-1.5 inline-flex items-center gap-1 whitespace-nowrap text-xs text-slate-600"
          data-col="result"
        >
          {r.disposition ? dispositionLabel(t, r.disposition) : null}
          {r.review ? (
            <span data-review={r.review} title={t('cases.list.review').replace(/:\s*$/, '')}>
              {r.disposition ? '· ' : ''}
              {/* Said, not shown: the badge's colour and word tell it on screen. */}
              <span className="sr-only">{t('cases.list.review')} </span>
              <Badge tone={reviewTone[r.review]}>{t(`cases.list.reviewState.${r.review}`)}</Badge>
            </span>
          ) : null}
        </span>
      ) : null}
      {pending ? <CallState c={r} className="block text-xs text-slate-600" /> : null}
    </>
  );
}

/** A moment in the respondent's time zone, naming the zone when it is not the viewer's. */
export function respondentTime(at: string, tz: string | null | undefined) {
  const here = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return tz && tz !== here ? `${dateTime(at, tz)} (${tz})` : dateTime(at);
}

/**
 * Where a case's phone work stands, as a supervisor reads it: when its callback is due (in the
 * respondent's time) and for whom, then its attempts and the latest outcome.
 */
export function CallState({
  c,
  className,
  attempts = true,
}: {
  c: Pick<
    CaseRow,
    'nextContactAt' | 'timezone' | 'disposition' | 'callbackName' | 'callbackUserId' | 'attempts'
  >;
  className: string;
  /** Said apart where the attempts already show (the case's own header). */
  attempts?: boolean;
}) {
  const { t } = useTranslation();
  const callback = c.disposition === 'CALLBACK';
  return (
    <>
      {c.nextContactAt ? (
        <span className={className} data-col="next-contact" data-testid="call-next">
          {callback
            ? t('cases.list.callback', {
                date: respondentTime(c.nextContactAt, c.timezone),
                who: c.callbackUserId
                  ? t('cases.list.callbackFor', { name: c.callbackName ?? '' })
                  : t('cases.list.callbackAnyone'),
              })
            : t('cases.list.nextContact', { date: respondentTime(c.nextContactAt, c.timezone) })}
        </span>
      ) : null}
      {attempts && c.attempts && c.disposition ? (
        <span className={className} data-testid="call-attempts">
          {t('cases.list.attemptsLast', {
            count: c.attempts,
            outcome: dispositionLabel(t, c.disposition),
          })}
        </span>
      ) : null}
    </>
  );
}

const statusTone: Record<string, Tone> = {
  fresh: 'neutral',
  assigned: 'info',
  in_progress: 'warning',
  finalised: 'success',
  withdrawn: 'danger',
};

/** A sample field's name: its label, with the variable code under it when they differ. */
export function FieldName({ field }: { field: SampleField }) {
  if (!field.label || field.label === field.name)
    return <span className="font-mono">{field.name}</span>;
  return (
    <>
      {field.label}
      <span className="block font-mono text-[11px] font-normal text-slate-600">{field.name}</span>
    </>
  );
}

/** A sample value; a hidden personal one shows as a padlock and the word “hidden”. */
export function SampleValue({ value }: { value: unknown }) {
  const { t } = useTranslation();
  if (value === MASK)
    return (
      <span className="inline-flex items-center gap-1 text-xs text-slate-600" data-masked="">
        <svg aria-hidden="true" viewBox="0 0 16 16" className="h-3 w-3 fill-current">
          <path d="M4 7V5a4 4 0 1 1 8 0v2h.5A1.5 1.5 0 0 1 14 8.5v5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 13.5v-5A1.5 1.5 0 0 1 3.5 7H4Zm2 0h4V5a2 2 0 1 0-4 0v2Z" />
        </svg>
        {t('cases.list.hidden')}
      </span>
    );
  return <>{formatValue(value)}</>;
}

export function StatusBadge({ status }: { status: string }) {
  const { t } = useTranslation();
  return <Badge tone={statusTone[status] ?? 'neutral'}>{t(`cases.status.${status}`)}</Badge>;
}
