import { createHash } from 'node:crypto';
import type { Plugin } from 'vite';

/** Files in `public/` the app shell needs offline. */
const PUBLIC = [
  '/manifest.webmanifest',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable.png',
  '/theme.js',
];

/** How long a page load waits for the network before the cached app shell answers it. */
export const NAVIGATION_TIMEOUT_MS = 3_000;

/** The message the page sends a new worker, waiting, when the person chooses to update. */
export const SKIP_WAITING = 'wansurvey:skip-waiting';

/**
 * The service worker (D3), written at build time with the list of built files so the whole
 * app shell is cached on install:
 * - a new version installs in the background and waits: it takes over only when the person
 *   chooses to update (`sw-update.ts`), or once every page of the app is closed. A page that
 *   stays open keeps loading its own files: the previous version's cache is kept, one version
 *   back, and lookups search every cache;
 * - page loads: network first, falling back to the cached `index.html` with no connection or
 *   after NAVIGATION_TIMEOUT_MS (one bar of signal in the field);
 * - built assets (`/assets/*`, hashed): cache first;
 * - the API is never cached: interview data lives in IndexedDB.
 */
export function serviceWorker(): Plugin {
  return {
    name: 'wansurvey-service-worker',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle)
        .filter((f) => !f.endsWith('.map'))
        .map((f) => `/${f}`);
      const shell = ['/', ...files, ...PUBLIC];
      const version = createHash('sha256').update(shell.join('\n')).digest('hex').slice(0, 12);
      this.emitFile({ type: 'asset', fileName: 'sw.js', source: source(shell, version) });
    },
  };
}

/** The worker's code for one build (exported for the tests). */
export function source(shell: string[], version: string) {
  return `// Generated at build time (apps/web/service-worker.ts).
const CACHE = 'wansurvey-${version}';
const SHELL = ${JSON.stringify(shell)};

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === '${SKIP_WAITING}') self.skipWaiting();
});

// The caches of older versions go, except the one just before this: a page of that version
// still open (another tab, an interview under way) keeps finding the files it loads late.
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => {
        const older = keys.filter((k) => k.startsWith('wansurvey-') && k !== CACHE);
        return Promise.all(older.slice(0, -1).map((k) => caches.delete(k)));
      })
      .then(() => self.clients.claim()),
  );
});

/** The network's answer, or null once it fails or takes longer than the limit. */
const withinTime = (req) =>
  new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), ${NAVIGATION_TIMEOUT_MS});
    fetch(req).then(
      (res) => {
        clearTimeout(t);
        resolve(res);
      },
      () => {
        clearTimeout(t);
        resolve(null);
      },
    );
  });

const cachedShell = () =>
  caches
    .match('/index.html', { ignoreVary: true })
    .then((hit) => hit || caches.match('/', { ignoreVary: true }));

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (req.mode === 'navigate') {
    // Slow or no answer: the cached shell; with no cached shell, wait for the network after all.
    event.respondWith(
      withinTime(req).then((res) =>
        res ? res : cachedShell().then((hit) => hit || fetch(req)),
      ),
    );
    return;
  }
  event.respondWith(
    // The files are cached by their hashed address and the server answers them with
    // \`Vary: Origin\`; recent browsers send an Origin header on module scripts that the cached
    // copy was not stored with, so the Vary header must not decide the match.
    caches.match(req, { ignoreVary: true }).then(
      (hit) =>
        hit ||
        fetch(req).then((res) => {
          if (res.ok && url.pathname.startsWith('/assets/')) {
            const copy = res.clone();
            void caches.open(CACHE).then((cache) => cache.put(req, copy));
          }
          return res;
        }),
    ),
  );
});

// Web notifications (ADR 0001, decision 6): the text comes ready from the server and holds no
// personal data; tapping it brings the app to the front, or opens it.
self.addEventListener('push', (event) => {
  let m = {};
  try {
    m = event.data ? event.data.json() : {};
  } catch (e) {
    m = {};
  }
  event.waitUntil(
    self.registration.showNotification(m.title || 'WanSurvey', {
      body: m.body || '',
      tag: m.tag,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      data: { url: m.url || '/' },
    }),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || '/';
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      for (const c of list) {
        if ('focus' in c) {
          if ('navigate' in c) c.navigate(url).catch(() => undefined);
          return c.focus();
        }
      }
      return self.clients.openWindow(url);
    }),
  );
});
`;
}
