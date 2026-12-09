import { useTranslation } from 'react-i18next';
import { type DraftApi } from '../useDraft.js';

export function SaveStatus({ status, dot = false }: { status: DraftApi['status']; dot?: boolean }) {
  const { t } = useTranslation();
  const style =
    status === 'error' || status === 'conflict'
      ? 'text-red-ink-800'
      : status === 'saved'
        ? 'text-emerald-ink-800'
        : 'text-slate-600';
  const icon =
    status === 'saved' ? '✓' : status === 'saving' ? '…' : status === 'dirty' ? '●' : '⚠';
  const text = t(`designer.status.${status}`);
  // In the phone's bar: a sign in the state's colour and shape, named by the words: a filled
  // amber dot while not saved yet, a grey ring while saving, a red "!" on an error or conflict
  // (not by colour alone).
  if (dot) {
    const failed = status === 'error' || status === 'conflict';
    return (
      <span
        role="img"
        aria-label={text}
        className="grid h-10 w-4 flex-none place-items-center"
        data-testid="save-status"
        data-status={status}
        title={text}
      >
        <span
          aria-hidden="true"
          className={
            failed
              ? 'grid h-4 w-4 place-items-center rounded-full bg-red-600 text-[11px] leading-none font-bold text-on-fill ring-2 ring-white/70'
              : status === 'saving'
                ? 'block h-2.5 w-2.5 rounded-full border-2 border-slate-300'
                : 'block h-2.5 w-2.5 rounded-full bg-amber-500 ring-2 ring-white/70'
          }
        >
          {failed ? '!' : null}
        </span>
      </span>
    );
  }
  // In words when the toolbar has room; in a narrow one, a sign that keeps the words as its
  // name (read by screen readers, shown on pointing).
  return (
    <span
      className={`text-sm ${style}`}
      data-testid="save-status"
      data-status={status}
      title={text}
    >
      <span aria-hidden="true" className="inline-block w-4 text-center font-bold @2xl:hidden">
        {icon}
      </span>
      <span className="sr-only @2xl:not-sr-only">{text}</span>
    </span>
  );
}
