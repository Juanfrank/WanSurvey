import * as Tabs from '@radix-ui/react-tabs';
import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { documentFonts } from '../browser.js';
import { MoreMenu, type MenuEntry } from './MoreMenu.js';
import { useMedia } from './SideDrawer.js';
import { must } from '@wansurvey/schema';

/** First level: underlined tabs across the page. */
export const tabCls =
  '-mb-px border-b-2 border-transparent px-3 py-2 text-sm font-medium text-slate-600 hover:text-navy data-[state=active]:border-indigo-600 data-[state=active]:font-semibold data-[state=active]:text-indigo-ink-600';

/**
 * Second level: soft pills under a tab. On a touch screen (`pointer: coarse`) they are 44 px
 * high, a finger's target; with a mouse they keep their size.
 */
export const subTabCls =
  '[@media(pointer:coarse)]:min-h-11 rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 data-[state=active]:bg-indigo-50 data-[state=active]:font-semibold data-[state=active]:text-indigo-ink-700';

/** The list of a first-level tab set. */
export function TabBar({
  label,
  items,
}: {
  label: string;
  items: { value: string; label: ReactNode }[];
}) {
  return (
    <Tabs.List aria-label={label} className="flex flex-wrap gap-1 border-b border-slate-200">
      {items.map((x) => (
        <Tabs.Trigger key={x.value} value={x.value} className={tabCls}>
          {x.label}
        </Tabs.Trigger>
      ))}
    </Tabs.List>
  );
}

/** The list of a second-level tab set. */
export function SubTabBar({
  label,
  items,
}: {
  label: string;
  items: { value: string; label: ReactNode }[];
}) {
  return (
    <Tabs.List aria-label={label} className="flex flex-wrap gap-1">
      {items.map((x) => (
        <Tabs.Trigger key={x.value} value={x.value} className={subTabCls}>
          {x.label}
        </Tabs.Trigger>
      ))}
    </Tabs.List>
  );
}

export interface OverflowTab {
  value: string;
  label: string;
  /** Seldom used: kept in "More" unless it is the open tab. */
  rarely?: boolean;
  /** Called on a click on the tab (or on its entry in "More"), besides selecting it. */
  onClick?: () => void;
  /** Shown after the label in the row (a count); in "More" only the label is shown. */
  badge?: ReactNode;
  /** The entry's text in "More", when it differs from the label (it carries the badge's count). */
  menuLabel?: string;
}

/** The gap between two tabs (gap-1). */
const GAP = 4;

/**
 * A link at the right end of a tab row (the designer's "Distribution →"): in the row when the
 * tabs and it fit, otherwise an entry of "More ▾" (after the tabs there), so it never cuts a tab.
 */
export interface TrailingLink {
  /** Its text, also its entry in "More". */
  label: string;
  /** How it looks in the row (the hidden copy that measures it takes the same classes). */
  className: string;
  /** What it is in the row: a link, with `className`. */
  node: ReactNode;
  /** Its entry in "More": goes where the link goes. */
  onSelect(): void;
  /** A short line under its entry in "More" (the link's title). */
  hint?: string;
}

/**
 * A first-level tab list that stays on one line. Tabs marked `rarely` (People, the project's
 * settings) go in a "More ▾" menu after the list, and so do the last tabs that do not fit the
 * width; the open tab is never hidden: when it is one of those, it shows in the row. A phone
 * folds the same way (a row that only scrolled sideways cut its last tab at the edge, with
 * nothing to say there were more); if even the open tab and "More" do not fit, the row scrolls.
 *
 * Use it inside a Radix `Tabs.Root` whose value is `value`; `onSelect` does what the root's
 * `onValueChange` does, for the entries picked from "More".
 *
 *   <Tabs.Root value={tab} onValueChange={setTab}>
 *     <OverflowTabList
 *       label={t('cases.tabs.label')}
 *       value={tab}
 *       onSelect={setTab}
 *       items={[
 *         { value: 'overview', label: t('cases.tabs.overview') },
 *         { value: 'settings', label: t('cases.tabs.settings'), rarely: true },
 *       ]}
 *     />
 *     <Tabs.Content value="overview">…</Tabs.Content>
 *   </Tabs.Root>
 *
 * No tab is ever cut: one goes in the row whole or in "More". `trailing` (a link at the right
 * end) goes in "More" too when it does not fit beside the tabs. With `minFit`, the row asks for
 * the width of the open tab and "More" as its minimum, so a parent that wraps (`flex-wrap`) moves
 * it to a line of its own rather than squeezing the open tab.
 *
 * In end-to-end tests, `gotoTab(page, name)` (e2e/helpers.ts) opens a tab wherever it is.
 */
export function OverflowTabList({
  label,
  items,
  value,
  onSelect,
  end,
  trailing,
  minFit = false,
  sub = false,
}: {
  label: string;
  items: OverflowTab[];
  value: string;
  onSelect(value: string): void;
  /**
   * Small things at the right end of the row (a status), not counted in the tabs' width.
   * Under 640 px they get a row of their own above the tabs.
   */
  end?: ReactNode;
  /** A link after the tabs, which goes in "More" when it does not fit (see `TrailingLink`). */
  trailing?: TrailingLink;
  /** The row's minimum width is what the open tab and "More" need (for a parent that wraps). */
  minFit?: boolean;
  /** Second level: soft pills (subTabCls), without the line under the row. */
  sub?: boolean;
}) {
  const cls = sub ? subTabCls : tabCls;
  const { t } = useTranslation();
  const wrap = useRef<HTMLDivElement>(null);
  // `room` is the part of the row the tabs have (all of it but `end`).
  const { room, measure, narrow, shown, hidden, trailingShown, need } = useOverflowFit(
    items,
    value,
    GAP,
    trailing?.label,
  );
  const more = hidden.map((x) => ({
    type: 'item' as const,
    id: x.value,
    label: x.menuLabel ?? x.label,
    onSelect: () => {
      x.onClick?.();
      onSelect(x.value);
      // The tab picked now shows in the row: the focus goes to it.
      requestAnimationFrame(() =>
        wrap.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus(),
      );
    },
  }));
  const entries: MenuEntry[] =
    trailing && !trailingShown
      ? [
          ...more,
          ...(more.length ? [{ type: 'separator' as const }] : []),
          {
            type: 'item' as const,
            id: '\u0000trailing',
            label: trailing.label,
            hint: trailing.hint,
            onSelect: trailing.onSelect,
          },
        ]
      : more;
  const row = (
    <div
      ref={wrap}
      className={`relative flex min-w-0 gap-x-3 ${sub ? 'flex-1 items-center' : 'items-end border-b border-slate-200'} ${minFit ? '[contain:inline-size]' : ''}`}
      // Its content does not count in its minimum width (contain), only what the open tab and
      // "More" need: a parent that wraps moves it to a line of its own just when that is short.
      style={minFit && need ? { minWidth: need } : undefined}
      data-tab-row=""
    >
      <div
        ref={room}
        className={`flex min-w-0 flex-1 gap-x-1 ${sub ? 'items-center' : 'items-end'}`}
      >
        <Tabs.List
          aria-label={label}
          className={`flex min-w-0 gap-1 ${narrow ? 'overflow-x-auto' : ''}`}
          data-overflow-tabs=""
        >
          {shown.map((x) => (
            <Tabs.Trigger
              key={x.value}
              value={x.value}
              className={`${cls} whitespace-nowrap`}
              onClick={x.onClick}
            >
              {x.label}
              {x.badge}
            </Tabs.Trigger>
          ))}
        </Tabs.List>
        {entries.length ? (
          <MoreMenu
            label={t('ui.moreSections')}
            unstyled
            className={
              sub
                ? '[@media(pointer:coarse)]:min-h-11 inline-flex flex-none items-center gap-1 whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium text-slate-600 hover:bg-slate-100 aria-expanded:text-navy'
                : '-mb-px inline-flex flex-none items-center gap-1 whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-sm font-medium text-slate-600 hover:text-navy aria-expanded:text-navy'
            }
            entries={entries}
          >
            {t('ui.more')}
            <span aria-hidden="true" className="text-xs">
              ▾
            </span>
          </MoreMenu>
        ) : null}
        {trailing && trailingShown ? (
          <div className="ml-auto flex flex-none items-center">{trailing.node}</div>
        ) : null}
      </div>
      {end && !narrow ? <div className="mb-1 flex-none self-center">{end}</div> : null}
      {/* A copy of the row out of sight, to know how wide each tab is. */}
      <div
        ref={measure}
        aria-hidden="true"
        className="pointer-events-none invisible absolute left-0 top-0 flex h-0 w-max overflow-hidden whitespace-nowrap"
      >
        {items.map((x) => (
          <span key={x.value} className={`${cls} flex-none font-semibold`}>
            {x.label}
            {x.badge}
          </span>
        ))}
        <span className={`${cls} flex-none`}>{t('ui.more')} ▾</span>
        {trailing ? (
          <span className={`${trailing.className} flex-none`}>{trailing.label}</span>
        ) : null}
      </div>
    </div>
  );
  // The row keeps its place (a fragment) when `end` moves above it, so it is not remounted.
  return (
    <>
      {end && narrow ? <div className="flex min-w-0 justify-end">{end}</div> : null}
      {row}
    </>
  );
}

/** What `useOverflowFit` needs of an entry of the row. */
export interface FitItem {
  value: string;
  label: string;
  rarely?: boolean;
}

/**
 * The measuring behind `OverflowTabList`, for a row of other things (the administration's
 * section links): which entries show in the row and which go in "More ▾".
 *
 * Put `room` on the part of the row the entries and "More" share (its width is what they have),
 * and `measure` on a hidden copy of the row (`invisible absolute w-max`) holding one child per
 * item, in order, styled as in the row, then one for "More ▾". `gap` is the gap between two
 * entries, in pixels. A phone folds the same way; `narrow` (under 640 px) only tells the row
 * to move what sits at its end (`OverflowTabList`'s `end`) to a line of its own.
 *
 * With `trailing` (the label of a link after the entries), the hidden copy holds one more child,
 * after "More": the link shows in the row (`trailingShown`) only when every entry and it fit;
 * otherwise it goes in "More". `need` is the width the open entry and "More" take together, the
 * least the row can do with (0 until measured).
 */
export function useOverflowFit<T extends FitItem>(
  items: readonly T[],
  value: string,
  gap: number,
  trailing?: string,
) {
  const { t } = useTranslation();
  const room = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const narrow = useMedia('(max-width: 639px)');
  const [width, setWidth] = useState(Number.POSITIVE_INFINITY);
  const [sizes, setSizes] = useState<number[]>([]);

  useLayoutEffect(() => {
    const el = room.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const on = () => setWidth(el.clientWidth || Number.POSITIVE_INFINITY);
    on();
    const ro = new ResizeObserver(on);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // The width of every entry (and of "More", last), measured on a hidden copy of the row.
  const labels = `${items.map((x) => x.label).join('\u0000')}\u0000${t('ui.more')}\u0000${trailing ?? ''}`;
  useLayoutEffect(() => {
    const el = measure.current;
    if (!el) return;
    const read = () => {
      const next = [...el.children].map((c) => (c as HTMLElement).offsetWidth);
      setSizes((s) => (s.length === next.length && s.every((v, i) => v === next[i]) ? s : next));
    };
    read();
    // Again when the web font arrives or the text changes size (the copy's width follows).
    let live = true;
    void documentFonts()?.ready.then(() => live && read());
    const ro = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(read);
    ro?.observe(el);
    return () => {
      live = false;
      ro?.disconnect();
    };
  }, [labels]);

  const kept = items.filter((x) => !x.rarely || x.value === value);
  let shown = kept;
  let trailingShown = trailing !== undefined;
  let need = 0;
  const count = items.length + 1 + (trailing === undefined ? 0 : 1);
  const known = sizes.length === count && sizes.every((s) => s > 0);
  if (known && Number.isFinite(width)) {
    // Every entry is measured (`known`): the entries, then "More", then the link.
    const sizeAt = (i: number) => must(sizes[i], `the measured width of entry ${i}`);
    const w = (x: T) => sizeAt(items.indexOf(x)) + gap;
    const moreSize = sizeAt(items.length);
    const all = kept.reduce((a, x) => a + w(x), 0);
    const trail = trailing === undefined ? 0 : sizeAt(items.length + 1) + gap;
    const active = kept.find((x) => x.value === value);
    need = (active ? w(active) : 0) + moreSize + gap;
    // The link stays in the row only beside every entry (and "More", for a seldom used one);
    // otherwise it goes in "More".
    const moreW = kept.length < items.length ? moreSize + gap : 0;
    if (all + moreW + trail > width) trailingShown = false;
    // "More" is there for a seldom used tab, for the link, or for tabs that do not fit.
    if (kept.length < items.length || (trailing !== undefined && !trailingShown) || all > width) {
      // Room for "More", then the open entry, then the others in order while they fit.
      let left = width - moreSize - gap;
      if (active) left -= w(active);
      const fit = new Set(active ? [active.value] : []);
      for (const x of kept) {
        if (x === active) continue;
        if (w(x) > left) break;
        left -= w(x);
        fit.add(x.value);
      }
      shown = kept.filter((x) => fit.has(x.value));
    }
  }
  const hidden = items.filter((x) => !shown.includes(x));
  return { room, measure, narrow, shown, hidden, trailingShown, need };
}
