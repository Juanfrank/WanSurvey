import { useEffect, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDownIcon, ListIcon } from '../routes/icons.js';
import { SideDrawer, useMedia, type DrawerState } from '../routes/SideDrawer.js';
import { Dialog } from '../ui/Dialog.js';

/**
 * Where the designer's outline goes, by width (R9):
 * - `pinned` / `rail` (from 1024 px): the pinned column or the folded rail (`SideDrawer`).
 * - `docked` (768–1023 px): a column of 15 rem (240 px) beside the editor, always there.
 * - `sheet` (under 768 px): an "Outline" button above the editor that opens the outline as a
 *   dialog (the whole screen on a phone); the editor takes the whole width.
 */
export type OutlineLayout = 'pinned' | 'rail' | 'docked' | 'sheet';

export function useOutlineLayout(drawer: DrawerState): OutlineLayout {
  const wide = useMedia('(min-width: 1024px)');
  const tablet = useMedia('(min-width: 768px)');
  if (wide) return drawer.inline ? 'pinned' : 'rail';
  return tablet ? 'docked' : 'sheet';
}

/** The design tab's grid: the outline's column and the editor's. */
export const outlineGrid: Record<OutlineLayout, string> = {
  pinned: 'grid-cols-[22rem_minmax(0,1fr)]',
  // The rail is fixed along the side panel; the page leaves room for it (--pane-left).
  rail: 'grid-cols-1',
  docked: 'grid-cols-[15rem_minmax(0,1fr)]',
  sheet: 'grid-cols-1',
};

/** The outline row's focus target: the selected row (the tree's one tab stop). */
export const focusOutlineRow = () =>
  document.querySelector<HTMLElement>('#designer-outline [role=treeitem][tabindex="0"]')?.focus();

export function OutlinePane({
  layout,
  drawer,
  label,
  current,
  children,
}: {
  layout: OutlineLayout;
  drawer: DrawerState;
  label: string;
  /** What is selected (its variable name), shown on the sheet's button. */
  current: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  // Only an outline opened on purpose (not peeked at by pointing at the rail) opens the sheet;
  // one open when the screen turns stays open (R5).
  const open = layout === 'sheet' && drawer.open && drawer.held;
  // Opened, the sheet starts on the selected row (in view), not on its first button.
  useEffect(() => {
    if (!open) return;
    // Not every DOM has scrollIntoView (jsdom, in the unit tests, does not).
    const row:
      (Omit<HTMLElement, 'scrollIntoView'> & Partial<Pick<HTMLElement, 'scrollIntoView'>>) | null =
      document.querySelector<HTMLElement>('#designer-outline [role=treeitem][tabindex="0"]');
    row?.focus();
    row?.scrollIntoView?.({ block: 'center' });
  }, [open]);

  if (layout === 'pinned' || layout === 'rail')
    return (
      <SideDrawer
        id="designer-outline"
        column
        drawer={drawer}
        side="left"
        label={label}
        icon={<ListIcon />}
      >
        {children}
      </SideDrawer>
    );

  if (layout === 'docked')
    return (
      <aside
        id="designer-outline"
        aria-label={label}
        className="sticky top-[var(--sticky-top,1rem)] flex max-h-[calc(100dvh-var(--sticky-top,1rem)-1rem)] min-w-0 flex-col gap-1 self-start overflow-y-auto rounded-xl border border-slate-200 bg-white p-3 shadow-sm"
        data-testid="outline-docked"
      >
        {children}
      </aside>
    );

  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => drawer.setOpen(true)}
        className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-xl border border-slate-200 bg-white px-4 py-2 text-left shadow-sm hover:border-indigo-300"
        data-testid="outline-open"
      >
        <ListIcon className="h-4 w-4 flex-none text-navy" />
        <span className="flex-none font-semibold text-navy">{label}</span>
        {current ? (
          <span className="min-w-0 flex-1 truncate font-mono text-sm text-slate-600">
            <span aria-hidden="true">· </span>
            {current}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        <ChevronDownIcon className="h-4 w-4 flex-none text-slate-600" />
      </button>
      {open ? (
        <Dialog
          side
          title={label}
          closeLabel={t('common.close')}
          onClose={() => drawer.setOpen(false)}
        >
          <div id="designer-outline">{children}</div>
        </Dialog>
      ) : null}
    </>
  );
}
