import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CloseIcon } from './icons.js';
import { useMedia } from './SideDrawer.js';

/** Under this width the filters open in a sheet from the bottom instead of a floating panel. */
export const FILTER_SHEET_QUERY = '(max-width: 899.98px)';

const FOCUSABLE =
  'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

/** One filter that is on, shown as a chip under the search: "Status: Assigned ✕". */
export interface ActiveFilter {
  /** Stable key (the filter's name). */
  id: string;
  /** What is filtered: "Status". */
  label: string;
  /** The value chosen: "Assigned". */
  value: string;
  /** Turns this filter off. */
  onRemove(): void;
}

/**
 * FilterBar: the one line above a list that holds its search, its filters and its tools.
 *
 *   [ Search…          ] [⚲ Filters · 2 ▾] (Status: Assigned ✕) (Team: North ✕)   12 cases  [tools]
 *
 * - The search is always in view. Its label is the placeholder and the field's accessible name
 *   (`aria-label`), so it needs no line of its own.
 * - The other filters (selects, quick toggles) go in `children`: they show in a panel that
 *   floats over the list when the "Filters" button is pressed, without pushing the list down.
 *   Lay them out as usual (`<label>` + control); the panel wraps them in a row. Each keeps the
 *   state it already had in the screen: the bar only shows and hides them.
 * - Each filter that is on is a chip (`active`) with a button to remove it ("Remove filter:
 *   Status Assigned"); the button says how many are on ("Filters · 2").
 * - `count` (the number of results, live) and `actions` (buttons, a `MoreMenu`) sit on the right.
 *
 * The panel: the button has `aria-expanded` and `aria-controls`; on opening, the focus goes to
 * the panel's first control; Escape closes it and returns to the button; so does pressing the
 * button again; a click outside closes it (the focus goes where the click went). Under 640 px
 * the panel takes the whole width.
 *
 * Under 900 px (a phone or a tablet) the same panel opens as a sheet from the bottom of the
 * screen instead (`role="dialog"`, over a dimmed page): a header "Filters" with ✕, the controls
 * one under the other at the whole width and 44 px tall, and a fixed footer with "Clear" (turns
 * every chip off) and "Done · 12 cases" (the `count`, or just "Done"). The filters still apply
 * the moment they change, as on a wide screen, so the list behind is already filtered and the
 * footer only closes: there is no "Apply" step to forget. The focus stays in the sheet (Tab
 * cycles); Escape, ✕, "Done" or a tap on the dimmed page close it, and the focus returns to the
 * "Filters" button. The chips stay in the bar. On a phone the search takes its own line, the
 * button, the count and the tools go on the next, and the chips under them; a bar that shares
 * a line with a title takes a line of its own.
 *
 *   <FilterBar
 *     search={{ value: q, onChange: setQ, label: t('team.search') }}
 *     active={status ? [{ id: 'status', label: t('team.status'), value: t(`team.s.${status}`),
 *       onRemove: () => setStatus('') }] : []}
 *     count={t('team.count', { count: rows.length })}
 *     actions={<Button onClick={invite}>{t('team.invite.open')}</Button>}
 *   >
 *     <label className="flex flex-col gap-1 text-sm">
 *       <span className="font-medium">{t('team.status')}</span>
 *       <select value={status} onChange={(e) => setStatus(e.target.value)}>…</select>
 *     </label>
 *   </FilterBar>
 *
 * Without `children` there is no Filters button (a search alone).
 *
 * A filter with a default value other than "any" (the review queue's Status, "Waiting for
 * review") goes in the panel too, with a chip only while it differs from that default.
 */
export function FilterBar({
  search,
  active = [],
  activeCount,
  count,
  actions,
  children,
  panelLabel,
  className = '',
}: {
  search?: {
    value: string;
    onChange(value: string): void;
    /** The field's name, shown as its placeholder. */
    label: string;
    /** Width class of the field (default: 20 rem, the whole width on a phone). */
    className?: string;
  };
  /** The filters that are on, as chips. */
  active?: ActiveFilter[];
  /** The number on the button, when it is not the number of chips. */
  activeCount?: number;
  /** The number of results, announced politely when it changes. */
  count?: ReactNode;
  /** Buttons on the right of the line. */
  actions?: ReactNode;
  /** The filter controls, shown in the floating panel. */
  children?: ReactNode;
  /** Names the panel (default "Filters"). */
  panelLabel?: string;
  className?: string;
}) {
  const { t } = useTranslation();
  const id = useId();
  const panelId = `${id}-filters`;
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const on = activeCount ?? active.length;
  // A phone or a tablet: the panel is a sheet from the bottom.
  const sheet = useMedia(FILTER_SHEET_QUERY);

  const chips = useRef<HTMLUListElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  // After a chip goes, the focus moves to the chip now in its place, or to the Filters button.
  const removed = (index: number) =>
    requestAnimationFrame(() => {
      const left = [...(chips.current?.querySelectorAll<HTMLElement>('[data-chip] button') ?? [])];
      (left[Math.min(index, left.length - 1)] ?? button.current ?? searchInput.current)?.focus();
    });

  const close = (refocus: boolean) => {
    setOpen(false);
    if (refocus) button.current?.focus();
  };

  // On opening, the focus goes to the first control (not to the sheet's ✕).
  useEffect(() => {
    if (!open) return;
    const first = body.current?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? panel.current)?.focus();
  }, [open]);

  // While the sheet is up, the page behind it does not scroll.
  useEffect(() => {
    if (!open || !sheet) return;
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = 'hidden';
    return () => {
      root.style.overflow = before;
    };
  }, [open, sheet]);

  // A click (or touch) outside the panel and its button closes it.
  useEffect(() => {
    if (!open) return;
    const down = (e: PointerEvent) => {
      const target = e.target as Node;
      if (panel.current?.contains(target) || button.current?.contains(target)) return;
      // The sheet's dimmed page closes it on its click (below): closed here, the rest of the
      // tap would reach what lies under it.
      if (sheet && target instanceof Element && target.closest('[data-filters-scrim]')) return;
      setOpen(false);
      if (sheet) {
        button.current?.focus();
        return;
      }
      // If the click lands on nothing that takes the focus, it would be lost with the panel.
      setTimeout(() => {
        if (document.activeElement === document.body) button.current?.focus();
      }, 0);
    };
    document.addEventListener('pointerdown', down);
    return () => document.removeEventListener('pointerdown', down);
  }, [open, sheet]);

  return (
    <div
      // On a phone the bar takes a line of its own when it shares one with a title.
      className={`relative flex flex-wrap items-center gap-2 max-sm:min-w-full ${className}`}
      data-filter-bar=""
    >
      {search ? (
        <input
          ref={searchInput}
          type="search"
          aria-label={search.label}
          placeholder={search.label}
          value={search.value}
          onChange={(e) => search.onChange(e.target.value)}
          className={`min-w-0 rounded-md border border-slate-300 bg-white px-2.5 py-1.5 text-sm placeholder:text-slate-500 focus:outline-none focus-visible:ring-2 focus-visible:ring-focus ${search.className ?? 'w-full sm:w-80'}`}
        />
      ) : null}
      {children ? (
        <button
          ref={button}
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          data-filters-button=""
          className={`inline-flex items-center gap-1.5 whitespace-nowrap rounded-md border px-3 py-1.5 text-sm font-semibold hover:border-indigo-600 hover:text-indigo-ink-600 ${
            on
              ? 'border-indigo-300 bg-indigo-50 text-indigo-ink-700'
              : 'border-slate-300 bg-white text-navy'
          }`}
          onClick={() => (open ? close(true) : setOpen(true))}
        >
          <FunnelIcon />
          {on ? t('ui.filtersOn', { count: on }) : t('ui.filters')}
          <span aria-hidden="true" className="text-xs">
            {open ? '▴' : '▾'}
          </span>
        </button>
      ) : null}
      {active.length ? (
        <ul
          ref={chips}
          // On a phone, on a line of their own under the button, the count and the tools.
          className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5 max-sm:order-last max-sm:w-full"
          aria-label={t('ui.activeFilters')}
        >
          {active.map((f, i) => (
            <li
              key={f.id}
              data-chip={f.id}
              // A long chip is cut short (whole in its title), so the count keeps its line.
              className="inline-flex min-w-0 max-w-[18rem] items-center gap-1 rounded-full border border-indigo-200 bg-indigo-50 py-0.5 pl-2.5 pr-1 text-xs font-medium text-indigo-ink-800"
            >
              <ChipText key={`${f.label}|${f.value}`} label={f.label} value={f.value} />
              <button
                type="button"
                aria-label={t('ui.removeFilter', { label: f.label, value: f.value })}
                title={t('ui.removeFilter', { label: f.label, value: f.value })}
                className="grid h-5 w-5 flex-none place-items-center rounded-full hover:bg-indigo-100"
                onClick={() => {
                  f.onRemove();
                  removed(i);
                }}
              >
                <CloseIcon className="h-3 w-3" />
              </button>
            </li>
          ))}
          {active.length > 1 ? (
            <li>
              <button
                type="button"
                className="touch-link rounded px-1 text-xs font-medium text-indigo-ink-700 underline-offset-2 hover:underline"
                onClick={() => {
                  active.forEach((f) => f.onRemove());
                  removed(0);
                }}
              >
                {t('ui.clearFilters')}
              </button>
            </li>
          ) : null}
        </ul>
      ) : null}
      {count !== undefined || actions ? (
        <div className="ml-auto flex min-w-0 max-w-full flex-wrap items-center gap-2">
          {count !== undefined ? (
            <span
              role="status"
              aria-live="polite"
              // Kept on one line while it fits; a long count (the questionnaire's name) wraps.
              className="min-w-0 max-w-full break-words text-sm text-slate-700"
            >
              {count}
            </span>
          ) : null}
          {actions}
        </div>
      ) : null}
      {children ? (
        <>
          {open && sheet ? (
            <div
              aria-hidden="true"
              data-filters-scrim=""
              className="fixed inset-0 z-50 bg-slate-900/40"
              // A tap on the dimmed page closes the sheet and returns to the button.
              onClick={() => close(true)}
            />
          ) : null}
          <div
            ref={panel}
            id={panelId}
            role={sheet ? 'dialog' : 'group'}
            aria-modal={sheet || undefined}
            aria-label={sheet ? undefined : (panelLabel ?? t('ui.filters'))}
            aria-labelledby={sheet ? `${id}-title` : undefined}
            tabIndex={-1}
            hidden={!open}
            data-filters-panel=""
            data-sheet={sheet ? '' : undefined}
            className={
              sheet
                ? 'fixed inset-x-0 bottom-0 z-50 flex max-h-[85dvh] flex-col rounded-t-2xl border-t border-slate-300 bg-white pb-[env(safe-area-inset-bottom)] shadow-[0_-12px_32px_rgb(15_23_42/0.25)] focus:outline-none'
                : 'absolute left-0 right-0 top-[calc(100%+0.375rem)] z-40 rounded-xl border border-slate-300 bg-white shadow-lg focus:outline-none sm:right-auto sm:w-max sm:max-w-[min(48rem,100%)]'
            }
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.stopPropagation();
                close(true);
                return;
              }
              // The sheet keeps the focus: Tab from the last control goes back to the first.
              if (e.key !== 'Tab' || !sheet || !panel.current) return;
              // Not those out of sight (in a closed <details>, or `hidden`).
              const all = [...panel.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
                (el) => !el.closest('[hidden], details:not([open]) > :not(summary)'),
              );
              const first = all[0];
              const last = all[all.length - 1];
              if (!first || !last) return;
              const at = document.activeElement;
              if (e.shiftKey && (at === first || at === panel.current)) {
                e.preventDefault();
                last.focus();
              } else if (!e.shiftKey && at === last) {
                e.preventDefault();
                first.focus();
              }
            }}
          >
            {sheet ? (
              <div className="flex flex-none items-center justify-between gap-2 border-b border-slate-200 py-1.5 pl-4 pr-2">
                <h2 id={`${id}-title`} className="text-base font-semibold text-navy">
                  {panelLabel ?? t('ui.filters')}
                </h2>
                <button
                  type="button"
                  aria-label={t('ui.closeFilters')}
                  title={t('ui.closeFilters')}
                  data-filters-close=""
                  className="grid h-11 w-11 place-items-center rounded-full text-slate-600 hover:bg-slate-100 hover:text-navy"
                  onClick={() => close(true)}
                >
                  <CloseIcon className="h-5 w-5" />
                </button>
              </div>
            ) : null}
            <div
              ref={body}
              className={
                sheet
                  ? // One control under the other, the whole width and 44 px tall.
                    'flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto overscroll-contain p-4 text-sm [&_button]:min-h-11 [&_input:not([type=checkbox]):not([type=radio])]:min-h-11 [&_input:not([type=checkbox]):not([type=radio])]:w-full [&_input:not([type=checkbox]):not([type=radio])]:max-w-none [&_select]:min-h-11 [&_select]:w-full [&_select]:max-w-none'
                  : 'flex flex-wrap items-end gap-3 p-4'
              }
            >
              {children}
            </div>
            {sheet ? (
              <div className="flex flex-none items-center gap-2 border-t border-slate-200 p-3">
                <button
                  type="button"
                  disabled={!active.length}
                  className="min-h-11 rounded-md border border-slate-300 bg-white px-4 text-sm font-semibold text-navy hover:border-indigo-600 hover:text-indigo-ink-600 disabled:cursor-not-allowed disabled:opacity-50"
                  onClick={() => active.forEach((f) => f.onRemove())}
                >
                  {t('ui.clearFiltersShort')}
                </button>
                <button
                  type="button"
                  data-filters-done=""
                  className="min-h-11 min-w-0 flex-1 rounded-md border border-indigo-600 bg-indigo-600 px-4 text-sm font-semibold text-on-fill hover:border-indigo-500 hover:bg-indigo-500"
                  onClick={() => close(true)}
                >
                  {t('ui.done')}
                  {count !== undefined ? <> · {count}</> : null}
                </button>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </div>
  );
}

function FunnelIcon() {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="h-4 w-4"
    >
      <path d="M3 4h14l-5.5 6.5V16l-3 1.5v-7L3 4z" />
    </svg>
  );
}

/**
 * A chip's words: "Label: value". Without room for them all, the chip shows just the value
 * ("Sin verificar") rather than a word cut in the middle; the whole of it stays in its title
 * (and, for screen readers, in the text). Only a value too long for the chip by itself is cut
 * short with "…".
 */
function ChipText({ label, value }: { label: string; value: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [short, setShort] = useState(false);
  // Bumped when the bar's room changes: measured again. The bar's width may follow the chips'
  // own words (a bar sharing a line with a title), so the whole words are only tried again when
  // there is more room than when they were given up (or new fonts): never back and forth.
  const [room, setRoom] = useState(0);
  const shortAt = useRef(0);
  const box = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const bar = ref.current?.closest('ul')?.parentElement;
    if (!bar) return;
    box.current = bar;
    let width = bar.clientWidth;
    const again = () => {
      setShort(false);
      setRoom((n) => n + 1);
    };
    const ro =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(() => {
            if (bar.clientWidth === width) return;
            width = bar.clientWidth;
            if (width > shortAt.current) again();
          });
    ro?.observe(bar);
    const fonts = typeof document === 'undefined' ? undefined : document.fonts;
    fonts?.addEventListener('loadingdone', again);
    return () => {
      ro?.disconnect();
      fonts?.removeEventListener('loadingdone', again);
    };
  }, []);
  useLayoutEffect(() => {
    const el = ref.current;
    if (short || !el || el.clientWidth === 0 || el.scrollWidth <= el.clientWidth + 1) return;
    setShort(true);
  }, [short, room]);
  // The bar's width with the value alone shown (it may narrow with it).
  useLayoutEffect(() => {
    if (short) shortAt.current = box.current?.clientWidth ?? 0;
  }, [short]);
  return (
    <span
      ref={ref}
      className="min-w-0 truncate"
      title={`${label}: ${value}`}
      data-chip-short={short || undefined}
    >
      {short ? (
        <>
          <span className="sr-only">{label}: </span>
          {value}
        </>
      ) : (
        `${label}: ${value}`
      )}
    </span>
  );
}
