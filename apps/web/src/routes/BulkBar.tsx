import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CloseIcon } from './icons.js';

const FOCUSABLE =
  'input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled]), [href], [tabindex]:not([tabindex="-1"])';

/**
 * BulkBar: the actions on the rows ticked in a list, in a bar fixed at the bottom of the
 * screen. It shows only while something is ticked (`count > 0`), so the list starts right under
 * its filters instead of under a block of controls that do nothing yet.
 *
 * - It is a named region (`role="region"`, `label`: "3 cases selected"), so screen readers can
 *   jump to it; the visible text (`children` first) says the same.
 * - It keeps its own height free at the end of the list (a spacer where it is placed), so the
 *   last row and the pagination are never under it: put it after the pagination. If it comes up
 *   while the end of the list is in view, the page moves up by its height so the pagination
 *   shows above it.
 * - It sits between the side panel and the right edge (the app's `--side-w`, `--pane-left`,
 *   `--pane-right`), the whole width on a phone.
 * - `onClear` adds a ✕ that unticks everything.
 * - When an action clears the selection while the focus is in the bar (or in a dialog opened
 *   from it), the focus goes to the bar's place, or to `focusOnHide()`, not to the page's top.
 *
 * Under 900 px (a phone or a tablet) it is one line about 56 px tall, above the safe area:
 *
 *   [✕] 3 cases selected            [Assign…] [⋯]      (with `primary`)
 *   [✕] 3 cases selected                [Actions ▴]    (without)
 *
 * The `label` is the text (a first child that is a `<span>`, the count on a wide screen, is left
 * out of the panel); `children` (all the actions, the same as on a wide screen) go in a
 * panel that opens above the bar from "⋯" / "Actions", one under the other at the whole width
 * and 44 px tall. Escape or a click outside closes it (Escape returns to its button); a dialog
 * opened from an action keeps it open behind. `primary` (optional) is the action shown in the
 * line itself; it shows only there, so the same action also goes in `children` for the wide
 * screen.
 *
 *   <BulkBar
 *     count={selected.size}
 *     label={t('cases.list.selectedRegion', { count: selected.size })}
 *     onClear={() => setSelected(new Set())}
 *   >
 *     <span>{t('cases.list.selected', { count: selected.size })}</span>
 *     <Button size="sm" onClick={assign}>{t('cases.list.assign')}</Button>
 *     <button className={smallBtn} onClick={unassign}>{t('cases.list.unassign')}</button>
 *   </BulkBar>
 */
export function BulkBar({
  count,
  label,
  onClear,
  focusOnHide,
  primary,
  children,
}: {
  /** How many rows are ticked; nothing shows at 0. */
  count: number;
  /** Names the region: how many are selected, in words ("3 cases selected"). */
  label: string;
  /** Unticks everything (shows a ✕ at the end). */
  onClear?: () => void;
  /**
   * Where the focus goes when the bar goes away with it inside (an action cleared the
   * selection); by default, the bar's place in the page (after the pagination).
   */
  focusOnHide?: () => HTMLElement | null | undefined;
  /** The main action, in the one line of the bar under 900 px (the rest go behind "⋯"). */
  primary?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const panelId = `${useId()}-actions`;
  const bar = useRef<HTMLDivElement>(null);
  const anchor = useRef<HTMLSpanElement>(null);
  const spacer = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  // Whether the keyboard focus is in the bar (or in a dialog opened from it).
  const focused = useRef(false);
  const [height, setHeight] = useState(0);
  // The actions panel of a phone or a tablet.
  const [open, setOpen] = useState(false);
  const shown = count > 0;
  useLayoutEffect(() => {
    const el = bar.current;
    if (!el) return;
    const measure = () => setHeight(el.offsetHeight);
    measure();
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => ro?.disconnect();
  }, [shown]);
  // When the bar comes up over the end of the list (the pagination in view, under it), the page
  // moves up by the overlap, so what the spacer keeps free is in view at once.
  const revealed = useRef(false);
  useEffect(() => {
    if (!shown) {
      revealed.current = false;
      setOpen(false);
      return;
    }
    // Wait for this showing's own height (the state may still hold the last showing's), so the
    // spacer under the list is already that tall.
    if (revealed.current || !height || height !== bar.current?.offsetHeight) return;
    revealed.current = true;
    const end = spacer.current?.getBoundingClientRect().top;
    if (end === undefined) return;
    // Down to where the bar starts, less a gap (its distance from the bottom has the safe area).
    const top = bar.current?.getBoundingClientRect().top ?? window.innerHeight - height - 12;
    const free = top - 12;
    if (end > free && end <= window.innerHeight) window.scrollBy({ top: end - free });
  }, [shown, height]);
  // Followed on the document: removing the focused button fires no event to rely on.
  useEffect(() => {
    if (!shown) return;
    const on = (e: FocusEvent) => {
      focused.current = !!bar.current?.contains(e.target as Node);
    };
    document.addEventListener('focusin', on);
    return () => document.removeEventListener('focusin', on);
  }, [shown]);
  // An action that clears the selection removes the bar with the button just pressed: the
  // focus would fall to the top of the page. It goes to where the bar was instead.
  useLayoutEffect(() => {
    if (shown || !focused.current) return;
    focused.current = false;
    const lost = !document.activeElement || document.activeElement === document.body;
    if (lost) (focusOnHide?.() ?? anchor.current)?.focus();
  }, [shown, focusOnHide]);
  // The actions panel: the focus goes to its first control; a click outside the bar closes it.
  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLElement>(FOCUSABLE)?.focus();
    const down = (e: PointerEvent) => {
      if (bar.current?.contains(e.target as Node)) return;
      // The focus would go down with the panel: it goes back to the panel's button.
      const inside = panel.current?.contains(document.activeElement);
      setOpen(false);
      if (inside) toggle.current?.focus();
    };
    document.addEventListener('pointerdown', down);
    return () => document.removeEventListener('pointerdown', down);
  }, [open]);
  const place = <span ref={anchor} tabIndex={-1} className="sr-only" data-bulk-anchor="" />;
  if (!shown) return place;
  return (
    <>
      {place}
      {/* The bar's height (and its gap from the bottom) kept free under the list. */}
      <div
        ref={spacer}
        aria-hidden="true"
        data-bulk-spacer=""
        style={{ height: `calc(${height + 24}px + env(safe-area-inset-bottom, 0px))` }}
      />
      <div
        ref={bar}
        role="region"
        aria-label={label}
        data-bulk-bar=""
        className="no-print fixed inset-x-3 bottom-3 z-30 max-[900px]:bottom-[calc(0.75rem+env(safe-area-inset-bottom,0px))] min-[900px]:left-[calc(var(--side-w,0px)+var(--pane-left,0px)+2rem)] min-[900px]:right-[calc(var(--pane-right,0px)+2rem)]"
      >
        <div
          className="relative mx-auto flex max-w-[100rem] items-center gap-1 rounded-xl border border-indigo-200 bg-white px-2.5 py-2 text-sm shadow-[0_12px_32px_rgb(15_23_42/0.25)] max-[900px]:gap-2 max-[900px]:py-1.5 min-[900px]:flex-wrap"
          onKeyDown={(e) => {
            if (!open || e.key !== 'Escape') return;
            // Escape inside a dialog opened from an action is the dialog's own.
            if ((e.target as Element).closest('dialog,[role="dialog"]')) return;
            e.stopPropagation();
            setOpen(false);
            toggle.current?.focus();
          }}
        >
          {/* Phone and tablet: one line, how many and the main action; the rest behind "⋯". */}
          <span
            className="min-w-0 flex-1 truncate font-semibold min-[900px]:hidden"
            aria-hidden="true"
          >
            {label}
          </span>
          {primary ? <div className="flex-none min-[900px]:hidden">{primary}</div> : null}
          <button
            ref={toggle}
            type="button"
            aria-expanded={open}
            aria-controls={panelId}
            aria-label={primary ? t('ui.moreBulkActions') : undefined}
            title={primary ? t('ui.moreBulkActions') : undefined}
            data-bulk-more=""
            className={`h-11 flex-none rounded-md border text-sm font-semibold min-[900px]:hidden ${
              primary
                ? 'w-11 border-slate-300 bg-white text-navy hover:border-indigo-600'
                : 'inline-flex items-center gap-1.5 border-indigo-600 bg-indigo-600 px-4 text-on-fill hover:border-indigo-500 hover:bg-indigo-500'
            }`}
            onClick={() => setOpen((o) => !o)}
          >
            {primary ? (
              <span aria-hidden="true">⋯</span>
            ) : (
              <>
                {t('ui.bulkActions')}
                <span aria-hidden="true" className="text-xs">
                  {open ? '▾' : '▴'}
                </span>
              </>
            )}
          </button>
          {/* All the actions: in the line on a wide screen, in a panel above the bar under it. */}
          <div
            ref={panel}
            id={panelId}
            data-bulk-actions=""
            className={`contents [&>button]:px-2.5 max-[900px]:absolute max-[900px]:[&>span:first-child]:hidden max-[900px]:inset-x-0 max-[900px]:bottom-[calc(100%+0.5rem)] max-[900px]:max-h-[60dvh] max-[900px]:flex-col max-[900px]:items-stretch max-[900px]:gap-2 max-[900px]:overflow-y-auto max-[900px]:rounded-xl max-[900px]:border max-[900px]:border-indigo-200 max-[900px]:bg-white max-[900px]:p-3 max-[900px]:shadow-[0_12px_32px_rgb(15_23_42/0.25)] max-[900px]:[&_button]:min-h-11 max-[900px]:[&_select]:min-h-11 max-[900px]:[&_select]:w-full max-[900px]:[&_select]:max-w-none ${
              open ? 'max-[900px]:flex' : 'max-[900px]:hidden'
            }`}
          >
            {children}
          </div>
          {onClear ? (
            <button
              type="button"
              onClick={onClear}
              aria-label={t('ui.clearSelection')}
              title={t('ui.clearSelection')}
              className="ml-auto grid h-8 w-8 flex-none place-items-center rounded-full px-0! text-slate-600 hover:bg-slate-100 hover:text-navy max-[900px]:order-first max-[900px]:ml-0 max-[900px]:h-11 max-[900px]:w-11"
            >
              <CloseIcon className="h-4 w-4" />
            </button>
          ) : null}
        </div>
      </div>
    </>
  );
}
