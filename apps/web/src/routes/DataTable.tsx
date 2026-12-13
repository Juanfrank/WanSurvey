import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDownIcon } from './icons.js';
import { MoreMenu, type MenuEntry } from './MoreMenu.js';
import { useMedia } from './SideDrawer.js';
import { TableScroll } from './ui.js';
import { must } from '@wansurvey/schema';

/**
 * DataTable: a list of records as a table on a tablet or a computer and, on a phone, as one
 * card per record (docs/ui-patterns.md, "Tables: DataTable").
 *
 * - From 1024 px: every column, as the other tables of the app.
 * - 600–1023 px: the table, its first (`sticky: 'start'`) and its actions column fixed while the
 *   rest scrolls sideways, each casting a shadow on the side that has more. When the table does
 *   not fit, the main action there is at most 8 rem wide (its text cut with «…», whole in its
 *   `title`); when it fits, it is whole. Columns of priority
 *   3 are left out under 1024 px and those of priority 2 under 768 px; what is left out of a
 *   row shows under it, as label and value, with its "More data" button (⌄) in the actions
 *   column.
 * - Under 600 px (`mobile: 'cards'`, the default): a list of cards. On top the title (the sticky
 *   column, else the first) and the status (`card: 'status'`), with the tick box on the left
 *   and «⋯» on the right (44 px each); then up to three label/value pairs from the other
 *   columns of priority 1–2 (or the screen's own `card(row)`); then the main action, full width
 *   (`primaryAction`, else `cardAction`: every card has one, the «⋯» holds the rest).
 *   `mobile: 'scroll'` (cross tables, analysis) keeps the table there too.
 *
 * No cell takes more than two lines: the rest is cut with «…», and the whole text is in its
 * `title` (a cell that is a string or a number, or `title(row)`). Give a long column a
 * `maxWidth` so it wraps instead of widening the table.
 *
 * The rows are the ones to show: long lists come in blocks (`useShowMore`) outside.
 */
export interface DataColumn<T> {
  id: string;
  /** The heading; also the label of the value in a card and in the row of hidden columns. */
  header: ReactNode;
  /**
   * The label of the value in a card and in the row of hidden columns, when the heading is more
   * than a name (a button that sorts by the column).
   */
  label?: ReactNode;
  /** The table is sorted by this column: `aria-sort` on its heading. */
  sort?: 'ascending' | 'descending';
  cell: (row: T) => ReactNode;
  /** 1: always shown; 2: hidden under 768 px; 3: hidden under 1024 px. Default 1. */
  priority?: 1 | 2 | 3;
  /** 'start': the first column, the one naming the row, stays in view while the rest scrolls. */
  sticky?: 'start';
  /**
   * Its cells are the rows' headings (`th scope="row"`): each value of a row is read with them
   * (a table of figures read across, the interviewer metrics).
   */
  rowHeader?: boolean;
  align?: 'start' | 'end' | 'center';
  /** Added to the heading and to each cell. */
  className?: string;
  /** The whole text of a cell that may be cut (by default the cell, when it is plain text). */
  title?: (row: T) => string | undefined;
  /** A width the cell wraps at (e.g. '16rem'), up to two lines and then «…». */
  maxWidth?: string;
  /** false: the cell shows whole, however many lines (a short list that must not be cut). */
  clamp?: false;
  /**
   * Its place in a card: 'title' (default: the sticky column, else the first), 'status' (beside
   * the title) or 'hidden' (not on the card). Other columns of priority 1–2 give the pairs.
   */
  card?: 'title' | 'status' | 'hidden';
}

export interface DataTableProps<T> {
  rows: readonly T[];
  rowKey: (row: T) => string;
  columns: readonly DataColumn<T>[];
  /**
   * The name of a row ("HH0043", "Cuadrilla Norte"): the card's accessible name and the names
   * of its tick box, «⋯» and "More data" buttons.
   */
  rowLabel: (row: T) => string;
  /** Names the table (its caption, for screen readers), its scroller and the list of cards. */
  label: string;
  /** A visible caption instead of the screen-reader one. */
  caption?: ReactNode;
  /** The main action of a row: a visible button (full width in a card). */
  primaryAction?: (row: T) => ReactNode;
  /**
   * The main action of a card (under 600 px) when `primaryAction` gives none: what a row's
   * «⋯» starts with ("Change roles…", "Open in the designer", "Copy"), in view on a phone. In
   * the table it stays in the «⋯»: a button in every row would widen the fixed actions column
   * of a tablet over the row's status.
   */
  cardAction?: (row: T) => ReactNode;
  /** The rest of the row's actions, in its «⋯». */
  moreActions?: (row: T) => MenuEntry[];
  /** The name of the row's «⋯» (default "Actions for {name}"). */
  moreLabel?: (row: T) => string;
  /** Tick boxes (for a BulkBar). Shift+click ticks a range in the table. */
  selection?: {
    selected: ReadonlySet<string>;
    onChange: (next: Set<string>) => void;
    /** The name of a row's box (default "Select {name}"). */
    label?: (row: T) => string;
    /** The name of the heading's box (default "Select all shown"). */
    allLabel?: string;
    disabled?: boolean;
  };
  /** Under 600 px: 'cards' (default), or 'scroll' for tables to read across (cross tables). */
  mobile?: 'cards' | 'scroll';
  /** The body of a card, instead of the label/value pairs (title, status and actions stay). */
  card?: (row: T) => ReactNode;
  /**
   * What a row always folds, at every width, under its "More data" button (⌄), after the
   * columns a narrow screen leaves out: seldom read figures that would widen the table. Give
   * label/value pairs, each `<div className="contents"><dt>…</dt><dd>…</dd></div>`.
   */
  details?: (row: T) => ReactNode;
  /**
   * What a row has open (its details, unfolded by a button in a cell), shown under the row across
   * the whole table, or at the foot of its card; nothing (null) while closed.
   */
  expanded?: (row: T) => ReactNode;
  /** `data-*` attributes (and a class) for a row's `tr` or `li`. */
  rowProps?: (
    row: T,
  ) => { className?: string } & Record<`data-${string}`, string | number | boolean | undefined>;
  /** Shown instead of the table when there are no rows. */
  empty?: ReactNode;
  /** The frame of the table (default a white box with a border and rounded corners). */
  className?: string;
  /** Added to the `table` (e.g. a `min-w-[40rem]`). */
  tableClassName?: string;
  busy?: boolean;
  'data-testid'?: string;
}

const alignCls = { start: 'text-left', end: 'text-right', center: 'text-center' } as const;
const stickyCls = 'sticky z-10 bg-inherit';
const startShadow = 'group-data-[left]/scroll:shadow-[6px_0_6px_-4px_rgb(15_23_42/0.18)]';
const endShadow = 'group-data-[right]/scroll:shadow-[-6px_0_6px_-4px_rgb(15_23_42/0.18)]';
const thBase =
  'border-b border-slate-200 px-3 py-2 text-xs font-semibold whitespace-nowrap text-slate-600';
const tdBase = 'h-11 border-b border-slate-100 px-3 py-1.5 align-middle';

/** The title of a cut cell: the cell itself when it is plain text. */
function titleOf<T>(col: DataColumn<T>, row: T, value: ReactNode) {
  if (col.title) return col.title(row);
  return typeof value === 'string' || typeof value === 'number' ? String(value) : undefined;
}

/** A cell's content, wrapped at most to two lines with «…». */
function Clamp<T>({ col, row }: { col: DataColumn<T>; row: T }) {
  const value = col.cell(row);
  return (
    <div
      className={col.clamp === false ? 'break-words' : 'line-clamp-2 break-words'}
      style={col.maxWidth ? { maxWidth: col.maxWidth } : undefined}
      title={titleOf(col, row, value)}
    >
      {value}
    </div>
  );
}

/** A tick box with a 44 px target around it. */
function Tick({
  label,
  checked,
  disabled,
  indeterminate = false,
  onToggle,
  className = '',
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  indeterminate?: boolean;
  onToggle: (shift: boolean) => void;
  className?: string;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const shift = useRef(false);
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = indeterminate;
  }, [indeterminate]);
  return (
    <label className={`grid h-11 w-11 flex-none cursor-pointer place-items-center ${className}`}>
      <input
        ref={ref}
        type="checkbox"
        aria-label={label}
        checked={checked}
        disabled={disabled}
        // The click comes before the change: it says whether Shift was held.
        onClick={(e) => (shift.current = e.shiftKey)}
        onChange={() => {
          onToggle(shift.current);
          shift.current = false;
        }}
      />
    </label>
  );
}

/**
 * The main action of a row in the fixed actions column of a tablet (600–1023 px). When the table
 * does not fit its width (`cap`), at most 8 rem wide, its text cut with «…» and whole in its
 * `title`, so one long button ("Assign a role") does not widen the column over the data of every
 * row (R2). When it fits, whole: a table with room to spare showed «Iniciar entre…».
 */
function CompactAction({ children, cap }: { children: ReactNode; cap: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const measure = () => {
      const el = box.firstElementChild as HTMLElement | null;
      if (!el) return;
      const text = el.textContent.trim();
      // A title of the action's own is left alone; the one put here follows the width.
      if (el.getAttribute('title') && el.dataset.compactTitle === undefined) return;
      if (el.scrollWidth > el.clientWidth + 1 && text) {
        el.setAttribute('title', text);
        el.dataset.compactTitle = '';
      } else if (el.dataset.compactTitle !== undefined) {
        el.removeAttribute('title');
        delete el.dataset.compactTitle;
      }
    };
    measure();
    // The column narrows or widens without a render (turning a tablet).
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    ro?.observe(box);
    return () => ro?.disconnect();
  });
  if (children == null || children === false) return null;
  return (
    <div
      ref={ref}
      className={`${cap ? 'max-w-32' : ''} min-w-0 [&>*]:max-w-full [&>*]:overflow-hidden [&>*]:text-ellipsis [&>*]:whitespace-nowrap`}
      data-compact-action=""
    >
      {children}
    </div>
  );
}

export function DataTable<T>(props: DataTableProps<T>) {
  const {
    rows,
    rowKey,
    columns,
    rowLabel,
    label,
    caption,
    primaryAction,
    cardAction,
    moreActions,
    moreLabel,
    selection,
    mobile = 'cards',
    card,
    details,
    expanded: unfolded,
    rowProps,
    empty,
    className = 'rounded-xl border border-slate-200 bg-white',
    tableClassName = '',
    busy,
  } = props;
  const { t } = useTranslation();
  const baseId = useId();
  const phone = useMedia('(max-width: 599px)');
  const below768 = useMedia('(max-width: 767px)');
  const below1024 = useMedia('(max-width: 1023px)');
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  // The row whose «⋯» is open, kept here and not in the menu: a row and its card are different
  // elements, so turning the device across 600 px draws the menu again under the new button
  // instead of closing it (R5).
  const [menuFor, setMenuFor] = useState<string | null>(null);
  // The key of the last box ticked, the start of a Shift+click range.
  const last = useRef<string | null>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  // Under 1024 px, whether the main actions are cut to 8 rem: only when the table, with them
  // whole, would not fit its width (it would scroll sideways).
  const [capActions, setCapActions] = useState(false);
  const tabletTable = below1024 && !(phone && mobile === 'cards');
  const columnIds = columns.map((c) => c.id).join(' ');
  useLayoutEffect(() => {
    const table = tableRef.current;
    const box = table?.parentElement;
    if (!tabletTable || !table || !box) return;
    const fit = () => {
      const boxes = [...table.querySelectorAll<HTMLElement>('[data-compact-action]')];
      if (!boxes.length) return setCapActions(false);
      // The narrowest the table can be with each action whole (`min-content`), measured with
      // the caps lifted for a moment (the box's and its button's: a button's percentage
      // `max-width` counts as nothing in a min-content width), before anything is painted.
      const caps = boxes.flatMap((b) => [
        b,
        ...Array.from(b.children as HTMLCollectionOf<HTMLElement>),
      ]);
      const before = caps.map((c) => ({ c, maxWidth: c.style.maxWidth }));
      caps.forEach((c) => (c.style.maxWidth = 'none'));
      const width = table.style.width;
      table.style.width = 'min-content';
      const need = table.getBoundingClientRect().width;
      table.style.width = width;
      before.forEach(({ c, maxWidth }) => (c.style.maxWidth = maxWidth));
      setCapActions(need > box.clientWidth + 0.5);
    };
    fit();
    // The width changes without a render (turning a tablet), and so does the table's when its
    // rows' contents do; a new list of rows or columns is measured at once.
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    ro?.observe(box);
    ro?.observe(table);
    return () => ro?.disconnect();
  }, [tabletTable, rows.length, columnIds]);
  // A row gone, or left with no actions, while its menu was open: it is closed, so it does not
  // open by itself when the row or its actions come back.
  useEffect(() => {
    if (menuFor === null) return;
    const row = rows.find((r) => rowKey(r) === menuFor);
    if (!row || !moreActions?.(row).length) setMenuFor(null);
  }, [menuFor, rows, rowKey, moreActions]);

  if (!rows.length && empty !== undefined) return <>{empty}</>;

  const keys = rows.map(rowKey);
  const moreName = (row: T) =>
    moreLabel?.(row) ?? t('ui.table.actionsFor', { name: rowLabel(row) });
  const menuProps = (key: string) => ({
    open: menuFor === key,
    onOpenChange: (o: boolean) => setMenuFor((cur) => (o ? key : cur === key ? null : cur)),
  });
  const tickName = (row: T) =>
    selection?.label?.(row) ?? t('ui.table.select', { name: rowLabel(row) });
  const toggle = (i: number, shift: boolean) => {
    if (!selection) return;
    const next = new Set(selection.selected);
    const key = must(keys[i], `the key of row ${i}`);
    const on = !next.has(key);
    // Looked up again: the list may have been filtered or reordered since.
    const anchor = shift && last.current !== null ? keys.indexOf(last.current) : -1;
    const from = anchor < 0 ? i : Math.min(anchor, i);
    const to = anchor < 0 ? i : Math.max(anchor, i);
    for (const k of keys.slice(from, to + 1)) {
      if (on) next.add(k);
      else next.delete(k);
    }
    last.current = key;
    selection.onChange(next);
  };

  const flip = (key: string) => {
    const next = new Set(open);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setOpen(next);
  };

  const titleCol =
    columns.find((c) => c.card === 'title') ??
    columns.find((c) => c.sticky === 'start') ??
    columns[0];
  const statusCol = columns.find((c) => c.card === 'status');

  if (phone && mobile === 'cards') {
    const pairs = columns
      .filter(
        (c) => c !== titleCol && c !== statusCol && c.card !== 'hidden' && (c.priority ?? 1) <= 2,
      )
      .slice(0, 3);
    // What does not fit on the card (beyond three pairs, priority 3) is one tap away.
    const rest = card
      ? []
      : columns.filter(
          (c) => c !== titleCol && c !== statusCol && c.card !== 'hidden' && !pairs.includes(c),
        );
    return (
      <ul
        className="flex flex-col gap-2"
        aria-label={label}
        aria-busy={busy || undefined}
        data-testid={props['data-testid']}
        data-view="cards"
      >
        {rows.map((row, i) => {
          const key = rowKey(row);
          const ticked = !!selection?.selected.has(key);
          const entries = moreActions?.(row) ?? [];
          const main = primaryAction?.(row);
          const primary = main == null || main === false ? cardAction?.(row) : main;
          const opened = unfolded?.(row);
          const extra = rowProps?.(row);
          return (
            <li
              key={key}
              {...extra}
              aria-label={rowLabel(row)}
              className={`rounded-lg border p-3 text-sm shadow-sm ${ticked ? 'border-indigo-300 bg-indigo-50' : 'border-slate-200 bg-white'} ${extra?.className ?? ''}`}
            >
              <div className="flex items-start gap-2">
                {selection ? (
                  <Tick
                    className="-my-2.5 -ml-2.5"
                    label={tickName(row)}
                    checked={ticked}
                    disabled={selection.disabled}
                    onToggle={() => toggle(i, false)}
                  />
                ) : null}
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
                  {titleCol ? (
                    <div className="min-w-0 text-base font-semibold break-words text-navy">
                      {titleCol.cell(row)}
                    </div>
                  ) : null}
                  {statusCol ? <div className="min-w-0">{statusCol.cell(row)}</div> : null}
                </div>
                {entries.length ? (
                  <MoreMenu
                    label={moreName(row)}
                    entries={entries}
                    {...menuProps(key)}
                    unstyled
                    className="-my-2.5 -mr-2.5 grid h-11 w-11 flex-none place-items-center rounded-md text-lg font-semibold text-navy hover:bg-slate-100 aria-expanded:bg-slate-100"
                  />
                ) : null}
              </div>
              {card ? (
                <div className="mt-2 min-w-0">{card(row)}</div>
              ) : pairs.length ? (
                <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
                  {pairs.map((c) => (
                    <div key={c.id} className="contents">
                      <dt className="text-slate-600">{c.label ?? c.header}</dt>
                      <dd className="min-w-0">
                        <Clamp col={c} row={row} />
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : null}
              {rest.length || details ? (
                <>
                  <button
                    type="button"
                    aria-expanded={open.has(key)}
                    aria-controls={open.has(key) ? `${baseId}-more-${i}` : undefined}
                    aria-label={t('ui.table.moreDataFor', { name: rowLabel(row) })}
                    className="-ml-1 inline-flex min-h-11 items-center gap-1 px-1 font-medium text-indigo-ink-700"
                    onClick={() => flip(key)}
                  >
                    <ChevronDownIcon
                      className={`h-4 w-4 transition-transform ${open.has(key) ? 'rotate-180' : ''}`}
                    />
                    {t('ui.table.moreData')}
                  </button>
                  {open.has(key) ? (
                    <dl
                      id={`${baseId}-more-${i}`}
                      className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5"
                    >
                      {rest.map((c) => (
                        <div key={c.id} className="contents">
                          <dt className="text-slate-600">{c.label ?? c.header}</dt>
                          <dd className="min-w-0 break-words">{c.cell(row)}</dd>
                        </div>
                      ))}
                      {details?.(row)}
                    </dl>
                  ) : null}
                </>
              ) : null}
              {opened != null && opened !== false ? (
                <div className="mt-2 min-w-0">{opened}</div>
              ) : null}
              {primary ? (
                <div className="mt-3 flex [&>*]:min-h-11 [&>*]:w-full [&>*]:justify-center">
                  {primary}
                </div>
              ) : null}
            </li>
          );
        })}
      </ul>
    );
  }

  const shownCol = (c: DataColumn<T>) => {
    const p = c.priority ?? 1;
    return !((p === 3 && below1024) || (p >= 2 && below768));
  };
  const shown = columns.filter(shownCol);
  const hidden = columns.filter((c) => !shownCol(c));
  // A row folds the columns left out and its `details`.
  const folds = hidden.length > 0 || !!details;
  const hasActions = !!primaryAction || !!moreActions || folds;
  const span = shown.length + (selection ? 1 : 0) + (hasActions ? 1 : 0);
  const startLeft = selection ? 'left-11' : 'left-0';
  const stickyStart = shown.some((c) => c.sticky === 'start');
  // The tick boxes cast the shadow when no column is sticky after them.
  const tickShadow = stickyStart ? '' : startShadow;
  const allTicked = !!selection && keys.length > 0 && keys.every((k) => selection.selected.has(k));
  const someTicked = !!selection && keys.some((k) => selection.selected.has(k));

  return (
    <TableScroll
      label={label}
      className={className}
      stickyEdges={{ start: stickyStart || !!selection, end: hasActions }}
    >
      <table
        ref={tableRef}
        className={`w-full border-separate border-spacing-0 text-sm [&>tbody>tr:last-child>td]:border-b-0 ${tableClassName}`}
        aria-busy={busy || undefined}
        data-testid={props['data-testid']}
        data-view="table"
      >
        {caption ? (
          <caption className="px-3 py-2 text-left font-semibold">{caption}</caption>
        ) : (
          <caption className="sr-only">{label}</caption>
        )}
        <thead>
          <tr className="bg-white text-left">
            {selection ? (
              <th
                scope="col"
                className={`${thBase} ${stickyCls} left-0 w-11 min-w-11 px-0 py-0 ${tickShadow}`}
              >
                <Tick
                  label={selection.allLabel ?? t('ui.table.selectAll')}
                  checked={allTicked}
                  indeterminate={someTicked && !allTicked}
                  disabled={selection.disabled || !keys.length}
                  onToggle={() => {
                    const next = new Set(selection.selected);
                    keys.forEach((k) => (allTicked ? next.delete(k) : next.add(k)));
                    selection.onChange(next);
                  }}
                />
              </th>
            ) : null}
            {shown.map((c) => (
              <th
                key={c.id}
                scope="col"
                data-col={c.id}
                aria-sort={c.sort}
                className={`${thBase} ${alignCls[c.align ?? 'start']} ${c.sticky === 'start' ? `${stickyCls} ${startLeft} ${startShadow}` : ''} ${c.className ?? ''}`}
              >
                {c.header}
              </th>
            ))}
            {hasActions ? (
              <th scope="col" className={`${thBase} ${stickyCls} right-0 ${endShadow}`}>
                <span className="sr-only">{t('common.actions')}</span>
              </th>
            ) : null}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => {
            const key = rowKey(row);
            const ticked = !!selection?.selected.has(key);
            const extra = rowProps?.(row);
            const detailId = `${baseId}-more-${i}`;
            const expanded = folds && open.has(key);
            // What the row has open (`expanded`), drawn across the table under it.
            const rowOpen = unfolded?.(row);
            const entries = moreActions?.(row) ?? [];
            return (
              <Fragment key={key}>
                <tr
                  {...extra}
                  // The sticky cells take the row's background (`bg-inherit`).
                  className={`${ticked ? 'bg-indigo-50' : 'bg-white'} ${extra?.className ?? ''}`}
                >
                  {selection ? (
                    <td
                      className={`${tdBase} ${stickyCls} left-0 w-11 min-w-11 px-0 py-0 ${tickShadow}`}
                    >
                      <Tick
                        label={tickName(row)}
                        checked={ticked}
                        disabled={selection.disabled}
                        onToggle={(shift) => toggle(i, shift)}
                      />
                    </td>
                  ) : null}
                  {shown.map((c) => {
                    const Cell = c.rowHeader ? 'th' : 'td';
                    return (
                      <Cell
                        key={c.id}
                        scope={c.rowHeader ? 'row' : undefined}
                        data-col={c.id}
                        className={`${tdBase} ${alignCls[c.align ?? 'start']} ${c.sticky === 'start' ? `${stickyCls} ${startLeft} ${startShadow}` : ''} ${c.className ?? ''}`}
                      >
                        <Clamp col={c} row={row} />
                      </Cell>
                    );
                  })}
                  {hasActions ? (
                    // Above the sticky cells of the rows below while its «⋯» menu is open (the
                    // menu is drawn inside the cell).
                    <td
                      className={`${tdBase} ${stickyCls} right-0 py-1 ${endShadow} has-[[data-more-menu][aria-expanded=true]]:z-30`}
                    >
                      <div className="flex items-center justify-end gap-2 whitespace-nowrap">
                        {below1024 ? (
                          <CompactAction cap={capActions}>{primaryAction?.(row)}</CompactAction>
                        ) : (
                          primaryAction?.(row)
                        )}
                        {folds ? (
                          <button
                            type="button"
                            aria-expanded={expanded}
                            aria-controls={expanded ? detailId : undefined}
                            aria-label={t('ui.table.moreDataFor', { name: rowLabel(row) })}
                            title={t('ui.table.moreData')}
                            className="grid h-7 w-7 flex-none place-items-center rounded-md text-slate-600 hover:bg-slate-100 hover:text-navy pointer-coarse:h-11 pointer-coarse:w-11"
                            onClick={() => flip(key)}
                          >
                            <ChevronDownIcon
                              className={`h-4 w-4 transition-transform ${expanded ? 'rotate-180' : ''}`}
                            />
                          </button>
                        ) : null}
                        {entries.length ? (
                          <MoreMenu
                            label={moreName(row)}
                            entries={entries}
                            {...menuProps(key)}
                            className="pointer-coarse:min-h-11 pointer-coarse:min-w-11 pointer-coarse:justify-center"
                          />
                        ) : null}
                      </div>
                    </td>
                  ) : null}
                </tr>
                {expanded ? (
                  <tr
                    id={detailId}
                    className={ticked ? 'bg-indigo-50' : 'bg-slate-50'}
                    data-detail=""
                  >
                    <td colSpan={span} className={`${tdBase} h-auto`}>
                      {/* Kept at the left edge of the scroller when the table is scrolled. */}
                      <dl className="sticky left-3 grid max-w-[calc(100vw-4rem)] grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
                        {hidden.map((c) => (
                          <div key={c.id} className="contents">
                            <dt className="text-xs font-semibold text-slate-600">
                              {c.label ?? c.header}
                            </dt>
                            <dd className="min-w-0 break-words">{c.cell(row)}</dd>
                          </div>
                        ))}
                        {details?.(row)}
                      </dl>
                    </td>
                  </tr>
                ) : null}
                {rowOpen != null && rowOpen !== false ? (
                  <tr className={ticked ? 'bg-indigo-50' : 'bg-white'} data-expanded="">
                    <td colSpan={span} className={`${tdBase} h-auto`}>
                      {/* Kept at the left edge of the scroller when the table is scrolled. */}
                      <div className="sticky left-3 max-w-[calc(100vw-4rem)]">{rowOpen}</div>
                    </td>
                  </tr>
                ) : null}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </TableScroll>
  );
}
