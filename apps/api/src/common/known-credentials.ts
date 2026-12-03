import { createHash } from 'node:crypto';

const MAX = 50_000;
const KEEP_MS = 15 * 60_000;
/** How often a credential still in use is written to the shared list again. */
const SHARE_EVERY_MS = 5 * 60_000;

/** Where every instance can see the credentials accepted lately (Redis, when configured). */
export interface SharedCredentials {
  remember(hash: string, ttlMs: number): Promise<void>;
  isKnown(hash: string): Promise<boolean>;
  forget(hash: string): Promise<void>;
}

/** Hashes of session cookies and API keys accepted here lately → until when, last shared. */
const known = new Map<string, { until: number; shared: number }>();
let shared: SharedCredentials | null = null;

/** The list that every instance shares, or none (each process keeps its own only). */
export function shareCredentialsThrough(store: SharedCredentials | null) {
  shared = store;
}

/** A credential's name in counters and in these lists: a hash, never the credential itself. */
export const credentialHash = (value: string) =>
  createHash('sha256').update(value).digest('base64url').slice(0, 22);

/**
 * Remembers a session cookie or API key that was just accepted (or issued), for a quarter of an
 * hour after its last use. Until then its requests count against itself in the rate limits and
 * are not held back by the failed authentications of their address; anything not in this list
 * counts against the address it comes from (L16: an invented cookie gets no quota of its own).
 * Kept in this process, and in Redis when it is configured so that every instance knows it.
 */
export function rememberCredential(value: string, now = Date.now()) {
  const h = credentialHash(value);
  const was = known.get(h);
  known.delete(h);
  if (known.size >= MAX) {
    // The least recently used go first (a Map keeps insertion order).
    for (const k of known.keys()) {
      known.delete(k);
      if (known.size < MAX * 0.9) break;
    }
  }
  const share = !was || was.until <= now || now - was.shared >= SHARE_EVERY_MS;
  known.set(h, { until: now + KEEP_MS, shared: share ? now : was.shared });
  if (share && shared) shared.remember(h, KEEP_MS).catch(() => undefined);
}

/** Forgets a credential that was refused (signed out, expired, revoked). */
export function forgetCredential(value: string) {
  const h = credentialHash(value);
  known.delete(h);
  // Another instance may have accepted it before it ended.
  if (shared) shared.forget(h).catch(() => undefined);
}

/** Whether this process accepted the credential lately (`rememberCredential`). */
export function isKnownCredential(value: string, now = Date.now()): boolean {
  const h = credentialHash(value);
  const c = known.get(h);
  if (!c) return false;
  if (c.until <= now) {
    known.delete(h);
    return false;
  }
  return true;
}

/** Whether this process or (with Redis) any instance accepted the credential lately. */
export async function isKnownAnywhere(value: string, now = Date.now()): Promise<boolean> {
  if (isKnownCredential(value, now)) return true;
  if (!shared) return false;
  return shared.isKnown(credentialHash(value)).catch(() => false);
}
