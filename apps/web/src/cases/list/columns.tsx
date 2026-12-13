import type { TFunction } from 'i18next';
import { dateTime } from '../../format.js';
import type { SampleField } from '../../designer/vars.js';
import type { DataColumn } from '../../routes/ui.js';
import type { CaseRow } from '../hooks.js';
import { FieldName, SampleValue, StatusCell } from './cells.js';
import { assignedAge, formatValue, MASK } from './helpers.js';

/**
 * The columns of the list (R2): the case id stays in view; what a narrower screen leaves out
 * (priority 2 under 768 px, 3 under 1024 px) is under the row's "More data". The first sample
 * fields name the case, so they stay longest.
 */
export function caseColumns({
  t,
  canReadAll,
  shownFields,
  hiddenFields,
  setOpen,
  device,
}: {
  t: TFunction;
  canReadAll: boolean;
  shownFields: SampleField[];
  /** The personal fields this person sees as «hidden». */
  hiddenFields: Set<string>;
  setOpen: (id: string) => void;
  /** The cases downloaded to this device, on an interviewer's list where that matters. */
  device?: Set<string> | null;
}): DataColumn<CaseRow>[] {
  return [
    {
      id: 'externalId',
      header: t('cases.list.col.externalId'),
      sticky: 'start',
      title: (r) => r.externalId,
      cell: (r) => (
        <button
          type="button"
          className="font-mono text-indigo-ink-700 underline-offset-2 hover:underline"
          aria-label={t('cases.list.open', { id: r.externalId })}
          onClick={() => setOpen(r.id)}
        >
          {r.externalId}
        </button>
      ),
    },
    {
      id: 'status',
      header: t('common.status'),
      card: 'status',
      // One line per case, as before: the table scrolls sideways with the id in view.
      className: 'whitespace-nowrap',
      cell: (r) => (
        <StatusCell r={r} own={!canReadAll} onDevice={device ? device.has(r.id) : undefined} />
      ),
    },
    ...(canReadAll
      ? ([
          {
            id: 'assignedTo',
            header: t('cases.list.col.assignedTo'),
            className: 'whitespace-nowrap',
            cell: (r) => r.assignedName ?? '—',
          },
          {
            id: 'assignedAt',
            header: t('cases.list.col.assignedAt'),
            priority: 3,
            className: 'whitespace-nowrap',
            cell: (r) => (r.assignedTo && r.assignedAt ? dateTime(r.assignedAt) : '—'),
          },
          {
            id: 'since',
            // A short heading (one line); the full one in its title and for screen readers.
            header: (
              <span title={t('cases.list.col.since')}>
                <span aria-hidden="true">{t('cases.list.col.sinceShort')}</span>
                <span className="sr-only">{t('cases.list.col.since')}</span>
              </span>
            ),
            priority: 2,
            // Each part whole, on its own line under 1024 px: the age is what this column is
            // read for, and the deadline beside it was cut to «1 h · venc…» on a tablet.
            className: 'max-lg:whitespace-nowrap',
            title: () => undefined,
            cell: (r) => (
              <span>
                {/* The clock stops once the case is closed. */}
                {r.assignedTo &&
                r.assignedAt &&
                (r.status === 'assigned' || r.status === 'in_progress')
                  ? assignedAge(t, r.assignedAt)
                  : '—'}
                {/* The deadline the server keeps (`due_at`): the same as the filters. */}
                {r.dueAt &&
                (r.status === 'fresh' || r.status === 'assigned' || r.status === 'in_progress') ? (
                  <span className="block text-xs text-slate-600 lg:ml-1.5 lg:inline" data-col="due">
                    <span className="hidden lg:inline" aria-hidden="true">
                      ·{' '}
                    </span>
                    {t('cases.list.dueOn', { date: dateTime(r.dueAt) })}
                  </span>
                ) : null}
              </span>
            ),
          },
        ] satisfies DataColumn<CaseRow>[])
      : []),
    {
      id: 'priority',
      header: t('cases.list.col.priority'),
      priority: 3,
      align: 'end',
      cell: (r) => r.priority,
    },
    ...shownFields.map((f, i): DataColumn<CaseRow> => ({
      id: `field:${f.name}`,
      header: <FieldName field={f} />,
      // A field masked for this person (personal data) says only «hidden»: the first to go
      // under 1024 px, so the columns that say something keep the room.
      priority: hiddenFields.has(f.name) ? 3 : i < 2 ? 1 : i < 3 ? 2 : 3,
      maxWidth: '14rem',
      title: (r) => (r.sample[f.name] === MASK ? undefined : formatValue(r.sample[f.name])),
      cell: (r) => <SampleValue value={r.sample[f.name]} />,
    })),
  ];
}
