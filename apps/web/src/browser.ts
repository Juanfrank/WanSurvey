/**
 * Browser APIs that the DOM types declare as always there but that some browsers, contexts or
 * test environments lack.
 */

/** A media query; none where the browser has no `matchMedia` (jsdom, some old browsers). */
export function mediaQuery(q: string): MediaQueryList | undefined {
  const w: { matchMedia?: Window['matchMedia'] } = window;
  return w.matchMedia?.(q);
}

/** Microphones and cameras; none outside a secure context (plain http) or in old browsers. */
export function mediaDevices(): MediaDevices | undefined {
  const n: { mediaDevices?: MediaDevices } = navigator;
  return n.mediaDevices;
}

/**
 * The site's storage manager; none outside a secure context, and older browsers lack some of
 * its methods (Safari before 15.2 has no `persist`).
 */
export function storageManager(): Partial<StorageManager> | undefined {
  const n: { storage?: Partial<StorageManager> } = navigator;
  return n.storage;
}

/** The device's position service; none outside a secure context or in some webviews. */
export function geolocation(): Geolocation | undefined {
  const n: { geolocation?: Geolocation } = navigator;
  return n.geolocation;
}

/** The page's web fonts; none in jsdom. */
export function documentFonts(): FontFaceSet | undefined {
  const d: { fonts?: FontFaceSet } = document;
  return d.fonts;
}

/** Scrolls an element into view, where the environment can (jsdom cannot). */
export function scrollIntoView(el: Element | null, options?: ScrollIntoViewOptions): void {
  const e: { scrollIntoView?: Element['scrollIntoView'] } | null = el;
  e?.scrollIntoView?.(options);
}

/** The clipboard; none outside a secure context (a page served over plain http). */
export function clipboard(): Clipboard | undefined {
  const n: { clipboard?: Clipboard } = navigator;
  return n.clipboard;
}
