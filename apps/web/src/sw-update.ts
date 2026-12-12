/**
 * The service worker from the page's side (D3): registration, and the update the person chooses.
 *
 * A new version of the app installs in the background and waits (`service-worker.ts`): it
 * takes over when the person chooses to update, here, or once every page of the app is closed.
 * Taking over on its own, mid-shift, left a page that stays open (an interview on a tablet, with
 * no connection) asking for files of a version no longer cached.
 */

/** The message that tells a waiting worker to take over; the same as `SKIP_WAITING` in the worker. */
const SKIP_WAITING = 'wansurvey:skip-waiting';
/** How often an open page asks whether a new version came out (also each time it is shown). */
const CHECK_EVERY_MS = 60 * 60_000;
/** A reload after a missing file is not repeated within this (the new file is missing too). */
const RELOAD_GUARD_MS = 10_000;
const RELOAD_KEY = 'ws:reloaded-for-files';

let waiting: ServiceWorker | null = null;
let asked = false;
const listeners = new Set<() => void>();

const publish = (w: ServiceWorker | null) => {
  waiting = w;
  listeners.forEach((l) => l());
};

/** Whether a new version waits for the person to update (for `useSyncExternalStore`). */
export const updateWaiting = () => waiting !== null;

export const onUpdateChange = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The person chose to update: the waiting version takes over and the page reloads with it. */
export function applyUpdate(): void {
  if (!waiting) return;
  asked = true;
  waiting.postMessage({ type: SKIP_WAITING });
}

/** Follows a worker until it is installed; then, if an older one controls this page, it waits. */
function watch(worker: ServiceWorker | null, container: ServiceWorkerContainer) {
  if (!worker) return;
  const check = () => {
    if (worker.state === 'installed' && container.controller) publish(worker);
    else if (worker.state === 'redundant' && waiting === worker) publish(null);
  };
  check();
  worker.addEventListener('statechange', check);
}

/**
 * Registers the service worker, for the staff application only: a respondent's phone does not
 * download the whole app in the background for a survey it fills in once.
 */
export function registerServiceWorker(
  container: ServiceWorkerContainer | undefined = 'serviceWorker' in navigator
    ? navigator.serviceWorker
    : undefined,
): void {
  if (!container) return;
  // The first install also takes control of the page (`clients.claim`): only an update the
  // person asked for reloads it.
  container.addEventListener('controllerchange', () => {
    if (!asked) return;
    asked = false;
    window.location.reload();
  });
  container
    .register('/sw.js')
    .then((reg) => {
      watch(reg.waiting, container);
      reg.addEventListener('updatefound', () => watch(reg.installing, container));
      const look = () => {
        if (document.visibilityState === 'visible' && navigator.onLine)
          void reg.update().catch(() => undefined);
      };
      document.addEventListener('visibilitychange', look);
      setInterval(look, CHECK_EVERY_MS);
    })
    .catch(() => undefined);
}

/**
 * A file of the app that cannot be loaded (`vite:preloadError`: a page of a version that is no
 * longer deployed nor cached) reloads the page once, which loads the current version.
 */
export function reloadOnMissingFiles(
  storage: Pick<Storage, 'getItem' | 'setItem'> = sessionStorage,
) {
  window.addEventListener('vite:preloadError', (event) => {
    const last = Number(storage.getItem(RELOAD_KEY) ?? 0);
    if (Date.now() - last < RELOAD_GUARD_MS) return;
    storage.setItem(RELOAD_KEY, String(Date.now()));
    event.preventDefault();
    window.location.reload();
  });
}
