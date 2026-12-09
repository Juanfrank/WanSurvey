import { useTranslation } from 'react-i18next';
import type { StatusFilter } from './model.js';
export function StatusChip({ status }: { status: StatusFilter }) {
  const { t } = useTranslation();
  const tone =
    status === 'active'
      ? 'bg-emerald-50 text-emerald-ink-800'
      : status === 'invited'
        ? 'bg-indigo-50 text-indigo-ink-700'
        : status === 'awaiting'
          ? 'bg-amber-50 text-amber-ink-800'
          : 'bg-slate-100 text-slate-700';
  return (
    <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-semibold ${tone}`}>
      {status ? t(`team.status.${status}`) : ''}
    </span>
  );
}
