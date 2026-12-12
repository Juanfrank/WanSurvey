import { useEffect, useId, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { CloseIcon } from '../routes/icons.js';

/**
 * Modal dialog on the native <dialog> element: focus is trapped and Escape closes it.
 * Focus returns to whatever had it before.
 *
 * On a phone (under 640 px) every dialog takes the whole screen (100dvh, inside the safe
 * areas): the title and a ✕ stay at the top, the body scrolls, and `footer` (the actions) stays
 * at the bottom. From 640 px it is a box in the middle at most the window's height less 2 rem,
 * so the footer is always in view; the ✕ shows there only with `closeLabel`.
 *
 * `side` lays it out as a panel against the right edge, the full height of the window (the
 * whole screen on a phone): that is the `Drawer` of `routes/Drawer.tsx`, for forms that create
 * or edit something beside the list they belong to.
 *
 * Turning the device or resizing the window does not close it. Mount it where it stays mounted
 * whatever the width: not inside a row or a piece that is swapped for another at some width
 * (a table row that becomes a card), or it closes when that happens.
 */
export function Dialog({
  title,
  children,
  onClose,
  wide,
  header,
  side,
  closeLabel,
  footer,
  stackFooter = false,
  noClose = false,
}: {
  title: ReactNode;
  children: ReactNode;
  onClose(): void;
  wide?: boolean;
  /** Shown under the title; both stay in view while the rest scrolls. */
  header?: ReactNode;
  /** A panel on the right edge instead of a box in the middle (`wide`: up to 48rem, not 28rem). */
  side?: boolean;
  /**
   * Shows a ✕ button beside the title from 640 px, named with this text (on a phone the ✕ is
   * always there, named "Close" when this is left out).
   */
  closeLabel?: string;
  /** Kept at the bottom, in view while the rest scrolls (the dialog's or panel's buttons). */
  footer?: ReactNode;
  /**
   * On a phone (under 640 px), the footer's buttons one under the other at the whole width, the
   * last one (the main action, where the footer puts it) on top: for a confirmation whose
   * buttons have long names or are more than two (signing out with cases on the device).
   */
  stackFooter?: boolean;
  /**
   * No ✕ at any width, for a dialog that asks for a choice and has nothing to go back to (the
   * designer's save conflict): its buttons are the only ways out. Escape still calls `onClose`.
   */
  noClose?: boolean;
}) {
  const { t } = useTranslation();
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    // Any element can have the focus; not every kind of element can be given it back.
    const previous: (Element & Partial<HTMLOrSVGElement>) | null = document.activeElement;
    if (typeof d.showModal === 'function') d.showModal();
    else d.setAttribute('open', '');
    // A side panel starts on its first field, not on the ✕ before it.
    if (side)
      d.querySelector<HTMLElement>(
        '[data-dialog-body] :is(input, select, textarea, button, [href], [tabindex]):not([disabled]):not([tabindex="-1"])',
      )?.focus();
    // On a phone the ✕ comes first in every dialog: the focus starts on what follows it, as it
    // does from 640 px where that ✕ is not shown.
    else if (!closeLabel && document.activeElement?.hasAttribute('data-dialog-close'))
      d.querySelector<HTMLElement>(
        ':is(input, select, textarea, button, [href], [tabindex]):not([disabled]):not([tabindex="-1"]):not([data-dialog-close])',
      )?.focus();
    return () => {
      if (typeof d.close === 'function' && d.open) d.close();
      previous?.focus?.();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- opens once, on mount
  }, []);
  // In development: a row of buttons ending the body is the dialog's actions, and they belong
  // in `footer` (R5). Looked for after every render of the dialog; said once.
  const warned = useRef(false);
  useEffect(() => {
    if (!import.meta.env.DEV || warned.current || footer || !ref.current) return;
    const row = trailingActions(ref.current, !!side);
    if (!row) return;
    warned.current = true;
    console.warn(
      `Dialog “${ref.current.querySelector('h2')?.textContent ?? ''}”: its actions end the body; pass them in \`footer\` (docs/ui-patterns.md, “Dialogs and drawers on every width”).`,
      row,
    );
  });
  // The box in the middle scrolls under its sticky heading and footer, which would hide a field
  // the keyboard moves the focus to (WCAG 2.2, 2.4.11 Focus Not Obscured). The box keeps that
  // much scroll padding at each end (technique C43), so the browser scrolls a focused field
  // clear of the bars. Measured, not fixed: a title on two lines, a `header` and a stacked
  // footer change their height, and the heading sticks only on a phone or with a `header`.
  const hasFooter = !!footer;
  const hasHeader = !!header;
  useEffect(() => {
    const d = ref.current;
    if (!d || side) return;
    const measure = () => {
      const bar = (selector: string) => {
        const el = d.querySelector<HTMLElement>(`:scope > ${selector}`);
        return el && getComputedStyle(el).position === 'sticky' ? el.offsetHeight : 0;
      };
      // A little more than the bars, so the focus ring around the field shows too.
      const top = bar('[data-dialog-head]');
      const bottom = bar('[data-sticky-footer]');
      d.style.scrollPaddingBlock = `${top ? top + FOCUS_ROOM : 0}px ${bottom ? bottom + FOCUS_ROOM : 0}px`;
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(d);
    for (const el of d.querySelectorAll(
      ':scope > [data-dialog-head], :scope > [data-sticky-footer]',
    ))
      observer.observe(el);
    return () => observer.disconnect();
  }, [side, hasFooter, hasHeader]);
  const name = closeLabel ?? t('common.close');
  const heading = (
    <div className="flex items-start justify-between gap-3">
      <h2
        id={`${id}-title`}
        className={`${header ? 'mb-2' : side ? '' : 'mb-4 max-sm:mb-0'} min-w-0 text-lg font-semibold [overflow-wrap:anywhere]`}
      >
        {title}
      </h2>
      {/* On a phone the dialog is the whole screen: the ✕ is the visible way out there. */}
      {noClose ? null : (
        <button
          type="button"
          onClick={onClose}
          aria-label={name}
          title={name}
          className={`-mr-2 -mt-1 grid h-8 w-8 flex-none place-items-center rounded-full text-slate-600 hover:bg-slate-100 hover:text-navy pointer-coarse:h-11 pointer-coarse:w-11 ${closeLabel ? '' : 'sm:hidden'}`}
          data-dialog-close=""
        >
          <CloseIcon className="h-4 w-4" />
        </button>
      )}
    </div>
  );
  // The box in the middle scrolls as a whole. Its side padding is `--dp` (1 rem on a phone,
  // 1.5 rem from 640 px); the heading and the footer stick to its edges by cancelling it. On a
  // phone it is a column the height of the screen, so the footer sits at the bottom even when
  // the body is short (its children keep their height: none of them is squeezed).
  const box = side
    ? // The whole screen on a phone; from 640 px a panel against the right edge.
      `fixed inset-y-0 right-0 left-auto m-0 flex h-dvh max-h-dvh w-full max-w-none flex-col overflow-hidden border-l border-slate-200 bg-white p-0 shadow-xl backdrop:bg-slate-900/40 ${wide ? 'sm:max-w-3xl' : 'sm:max-w-md'}`
    : [
        '[--dp:1rem] sm:[--dp:1.5rem] overflow-auto overscroll-contain bg-white px-(--dp) py-0 shadow-xl backdrop:bg-slate-900/40 sm:py-(--dp)',
        'max-sm:fixed max-sm:inset-0 max-sm:m-0 max-sm:h-dvh max-sm:max-h-dvh max-sm:w-full max-sm:max-w-none max-sm:open:flex max-sm:open:flex-col max-sm:[&>*]:shrink-0',
        'sm:m-auto sm:max-h-[calc(100dvh-2rem)] sm:w-[calc(100%-2rem)] sm:rounded-xl sm:border sm:border-slate-200',
        wide ? 'sm:max-w-3xl' : 'sm:max-w-lg',
      ].join(' ');
  const edge = 'mx-[calc(-1*var(--dp))] px-(--dp)';
  return (
    <dialog
      ref={ref}
      aria-labelledby={`${id}-title`}
      className={box}
      data-side={side || undefined}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      {side ? (
        <>
          <div className="flex-none border-b border-slate-200 px-5 pt-[calc(1.25rem+env(safe-area-inset-top))] pb-3 max-sm:px-4 max-sm:pt-[calc(0.75rem+env(safe-area-inset-top))]">
            {heading}
            {header}
          </div>
          <div
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4 max-sm:px-4"
            data-dialog-body=""
          >
            {children}
          </div>
          {footer ? (
            <div
              className={`flex flex-none flex-wrap justify-end gap-2 border-t border-slate-200 px-5 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] max-sm:px-4 ${stackFooter ? stackCls : ''}`}
            >
              {footer}
            </div>
          ) : null}
        </>
      ) : (
        <>
          {/* On a phone the heading always stays at the top, ruled off; from 640 px only with a
              `header` (otherwise it scrolls away with the body, as it always did). */}
          <div
            className={`z-10 mt-[calc(-1*var(--dp))] ${edge} bg-white pt-(--dp) max-sm:sticky max-sm:top-0 max-sm:mt-0 max-sm:mb-4 max-sm:border-b max-sm:border-slate-200 max-sm:pt-[calc(0.75rem+env(safe-area-inset-top))] max-sm:pb-3 ${header ? 'sticky top-[calc(-1*var(--dp))] mb-4 border-b border-slate-200 pb-3' : ''}`}
            data-sticky-header={header ? '' : undefined}
            data-dialog-head=""
          >
            {heading}
            {header}
          </div>
          {children}
          {/* Held at the bottom of the box while a long body scrolls under it (on a phone, at
              the bottom of the screen even when the body is short). */}
          {footer ? (
            <div
              className={`sticky bottom-[calc(-1*var(--dp))] z-10 ${edge} mt-4 mb-[calc(-1*var(--dp))] flex flex-wrap justify-end gap-2 border-t border-slate-200 bg-white pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] max-sm:bottom-0 max-sm:mt-auto max-sm:mb-0 ${stackFooter ? stackCls : ''}`}
              data-sticky-footer=""
            >
              {footer}
            </div>
          ) : (
            // The end of the body clear of the screen's edge (no bottom padding on a phone).
            <div
              aria-hidden
              className="h-[calc(var(--dp)+env(safe-area-inset-bottom))] sm:hidden"
            />
          )}
        </>
      )}
    </dialog>
  );
}

/** Room left beyond a sticky bar for the focus ring of the field scrolled to it, in px. */
const FOCUS_ROOM = 8;

/** The footer stacked on a phone: the buttons at the whole width, the main one (the last) on top. */
const stackCls = 'max-sm:flex-col-reverse max-sm:items-stretch';

/**
 * The row of buttons that ends a dialog's body, if there is one: the body's last element,
 * followed down through its last `div` or `form`, when it is a button or holds only buttons. A
 * lone button counts only near the top of the body (a "Done" under a message), not at the end of
 * a form inside it (a search box's "Search"); lists and tables are not looked into.
 */
export function trailingActions(dialog: HTMLElement, side: boolean): HTMLElement | null {
  const body = side ? dialog.querySelector<HTMLElement>('[data-dialog-body]') : dialog;
  if (!body) return null;
  // A box in the middle: its own children, less the heading, the footer and the space at the end.
  const kids = Array.from(body.children).filter(
    (c) => !c.hasAttribute('data-sticky-footer') && c.getAttribute('aria-hidden') !== 'true',
  );
  let el: Element | null = (side ? kids : kids.slice(1)).at(-1) ?? null;
  for (let depth = 0; el && depth < 6; depth++) {
    if (el.tagName === 'BUTTON') return depth <= 1 ? el.parentElement : null;
    const children = Array.from(el.children);
    // Only buttons, and no words between them: a sentence with a button in it is not a row.
    const words = Array.from(el.childNodes).some(
      (n) => n.nodeType === Node.TEXT_NODE && n.textContent?.trim(),
    );
    if (children.length && !words && children.every((c) => c.tagName === 'BUTTON'))
      return children.length >= 2 || depth <= 1 ? (el as HTMLElement) : null;
    if (el.tagName !== 'DIV' && el.tagName !== 'FORM') return null;
    el = el.lastElementChild;
  }
  return null;
}
