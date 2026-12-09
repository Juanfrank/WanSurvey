import { useTranslation } from 'react-i18next';
import { number } from '../../format.js';
import { GoalBadge } from '../../routes/HomePage.js';
import type { Goal } from '../../types/goal.js';
import type { Shift } from './types.js';

/** The caller's day so far: calls, contacts (and the contact rate), completes, time on the phone. */
export function ShiftSummary({ shift, goal }: { shift: Shift; goal?: Goal }) {
  const { t } = useTranslation();
  const mins = Math.round(shift.talkMs / 60_000);
  const rate = shift.calls ? Math.round((shift.contacts / shift.calls) * 100) : null;
  const items = [
    ['calls', number(shift.calls)],
    [
      'contacts',
      rate === null ? number(shift.contacts) : `${number(shift.contacts)} (${number(rate)} %)`,
    ],
    ['completes', number(shift.completes)],
    ['talk', t('cati.shift.minutes', { count: mins, n: number(mins) })],
  ] as const;
  return (
    <section
      aria-labelledby="calls-shift"
      className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
      data-testid="shift-summary"
    >
      <h3 id="calls-shift" className="eyebrow mb-2">
        {t('cati.shift.title')}
      </h3>
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {items.map(([k, v]) => (
          <div key={k}>
            <dt className="text-xs text-slate-600">{t(`cati.shift.${k}`)}</dt>
            <dd className="text-xl font-semibold tabular-nums text-navy">{v}</dd>
          </div>
        ))}
      </dl>
      {goal ? (
        <div className="mt-3 border-t border-slate-100 pt-3" data-testid="shift-goal">
          <GoalBadge goal={goal} own />
        </div>
      ) : null}
    </section>
  );
}
