/**
 * Browser features the DOM types promise but some runtimes lack: no `window` when rendered on
 * a server, no `matchMedia` or `Element.animate` in jsdom and in older tablet browsers. The
 * renderer checks for them before use.
 */

/** The media query's list, or undefined where there is no window or no `matchMedia`. */
export function mediaQuery(query: string): MediaQueryList | undefined {
  const win: { matchMedia?: Window['matchMedia'] } | undefined =
    typeof window === 'undefined' ? undefined : window;
  return win?.matchMedia?.(query);
}

/** Whether the element has the Web Animations API. */
export function canAnimate(el: Element): boolean {
  const e: { animate?: unknown } = el;
  return typeof e.animate === 'function';
}
