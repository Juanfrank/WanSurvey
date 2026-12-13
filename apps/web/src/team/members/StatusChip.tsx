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
    // Wraps in a narrow column rather than being cut ("Esperand…").
    <span
      className={`inline-block rounded-xl px-2 py-0.5 text-xs font-semibold leading-tight ${tone}`}
    >
      {status ? t(`team.status.${status}`) : ''}
    </span>
  );
}
