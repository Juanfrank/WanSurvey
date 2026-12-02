import type { Me } from '../api.js';

/**
 * The signed-in person, kept on the device so the app still opens with no connection (offline
 * interviewing), for a limited time (security audit M10): once the person has not signed in
 * with the server reachable for `offlineDays` days, the copy no longer opens the app and a
 * sign-in is needed. What the device keeps waits, encrypted, until then.
 */
const ME_KEY = 'wansurvey.me';
const DAYS_KEY = 'wansurvey.offlineDays';
/** The server's OFFLINE_SIGNIN_DAYS until the device has heard it (docs/security.md). */
export const DEFAULT_OFFLINE_DAYS = 14;
const DAY_MS = 86_400_000;

/** The copy of the signed-in person is older than the limit: a sign-in is needed. */
export class OfflineTooLong extends Error {
  constructor(readonly days: number) {
    super(`Not signed in with a connection for more than ${days} days`);
  }
}

/** The limit the server last gave (`/devices/status`), or the default. */
export function offlineDays(): number {
  try {
    const n = Number(localStorage.getItem(DAYS_KEY));
    return Number.isInteger(n) && n > 0 ? n : DEFAULT_OFFLINE_DAYS;
  } catch {
    return DEFAULT_OFFLINE_DAYS;
  }
}

export function setOfflineDays(days: number) {
  try {
    if (Number.isInteger(days) && days > 0) localStorage.setItem(DAYS_KEY, String(days));
  } catch {
    // Storage may be unavailable: the default holds.
  }
}

/** Keeps the person as the server just gave them, with when. */
export function keepMe(me: Me, now = Date.now()) {
  try {
    localStorage.setItem(ME_KEY, JSON.stringify({ me, at: new Date(now).toISOString() }));
  } catch {
    // Storage may be unavailable; the app still works online.
  }
}

/**
 * The person kept on the device, for opening with no connection; null when none. Throws
 * `OfflineTooLong` when it is older than the limit. A copy kept by an older version of the app
 * (without its date) counts from now: nobody in the field is locked out by the update.
 */
export function cachedMe(now = Date.now()): Me | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(ME_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  let kept: unknown;
  try {
    kept = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!kept || typeof kept !== 'object') return null;
  if (!('at' in kept) && 'user' in kept) {
    keepMe(kept as Me, now);
    return kept as Me;
  }
  const { me, at } = kept as { me?: Me; at?: string };
  if (!me || typeof at !== 'string') return null;
  const days = offlineDays();
  const t = Date.parse(at);
  if (!Number.isFinite(t) || now - t > days * DAY_MS) throw new OfflineTooLong(days);
  return me;
}

export function forgetMe() {
  try {
    localStorage.removeItem(ME_KEY);
  } catch {
    // Nothing kept.
  }
}
