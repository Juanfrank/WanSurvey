/**
 * Encryption at rest of what a device keeps for offline work (security audit M10): case data,
 * answers, the outbox and recordings are written to IndexedDB sealed with AES-GCM.
 *
 * The key is made on the device for each person (each person has a database of their own,
 * `store.ts`), by WebCrypto, as non-extractable: script, extensions and DevTools can use it
 * through WebCrypto but never read its bytes. It is kept in that same database as a CryptoKey
 * object; the browser's structured clone keeps it non-extractable there.
 *
 * What this protects against: values read straight from the database (DevTools' IndexedDB
 * view, an extension or a tool that lists the database's values, its files copied and read with
 * ordinary tools) are ciphertext; another site cannot use the key either. What it does not:
 * anyone who can run the app as the signed-in person (the screen unlocked, the session open, or
 * the browser profile copied whole and opened in a browser) reads the data as the app does; and
 * the browser writes the key's bytes into its own profile files, so a forensic copy of those
 * files can recover it. Against a lost device the remote wipe, the limit on offline use and the
 * operating system's own disk encryption and screen lock do the rest (docs/security.md,
 * "Offline devices").
 */
import { writeTx } from './durable.js';

/** A value sealed with the device key: a fresh 96-bit IV and the ciphertext with its tag. */
export interface Sealed {
  iv: Uint8Array<ArrayBuffer>;
  ct: ArrayBuffer;
}

// By shape, not `instanceof`: what comes back from IndexedDB may be of another realm.
export const isSealed = (v: unknown): v is Sealed =>
  !!v &&
  typeof v === 'object' &&
  ArrayBuffer.isView((v as Sealed).iv) &&
  Object.prototype.toString.call((v as Sealed).ct) === '[object ArrayBuffer]';

/** A new key for one person on this device: AES-256-GCM, never extractable. */
export function newDeviceKey(): Promise<CryptoKey> {
  return crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}

export async function sealBytes(key: CryptoKey, data: BufferSource): Promise<Sealed> {
  const iv = crypto.getRandomValues(new Uint8Array(new ArrayBuffer(12)));
  return { iv, ct: await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, data) };
}

export function openBytes(key: CryptoKey, s: Sealed): Promise<ArrayBuffer> {
  return crypto.subtle.decrypt({ name: 'AES-GCM', iv: s.iv }, key, s.ct);
}

/** Seals a value that is sent to the server as JSON anyway (case data, answers, ops). */
export function seal(key: CryptoKey, value: unknown): Promise<Sealed> {
  return sealBytes(key, new TextEncoder().encode(JSON.stringify(value ?? null)));
}

export async function unseal<T>(key: CryptoKey, s: Sealed): Promise<T> {
  return JSON.parse(new TextDecoder().decode(await openBytes(key, s))) as T;
}

/** The key kept in a database's `keys` store, made on first use. */
export async function deviceKeyOf(db: IDBDatabase): Promise<CryptoKey> {
  const read = () =>
    new Promise<CryptoKey | undefined>((resolve, reject) => {
      const r = db.transaction('keys', 'readonly').objectStore('keys').get('data');
      r.onsuccess = () => resolve(r.result as CryptoKey | undefined);
      r.onerror = () => reject(r.error ?? new Error('IndexedDB request failed'));
    });
  const found = await read();
  if (found) return found;
  // Made outside the transaction (WebCrypto would let it close); `add` keeps the first one
  // when two tabs make a key at the same moment, and the other reads that one.
  const key = await newDeviceKey();
  const added = await new Promise<boolean>((resolve, reject) => {
    const tx = writeTx(db, 'keys');
    const r = tx.objectStore('keys').add(key, 'data');
    r.onerror = (e) => {
      if (r.error?.name === 'ConstraintError') {
        e.preventDefault();
        resolve(false);
      }
    };
    tx.oncomplete = () => resolve(true);
    tx.onabort = () =>
      tx.error?.name === 'ConstraintError' || r.error?.name === 'ConstraintError'
        ? resolve(false)
        : reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });
  if (added) return key;
  const other = await read();
  if (!other) throw new Error('The device key could not be kept');
  return other;
}

const chains = new Map<string, Promise<unknown>>();

/**
 * Runs `fn` alone for `name`, across this browser's tabs where it can (Web Locks), else within
 * this tab. A change that reads a record, decrypts, changes and encrypts it cannot be one
 * IndexedDB transaction (it closes while WebCrypto works), so writers take turns instead.
 */
export function exclusive<T>(name: string, fn: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  if (locks?.request) return locks.request(`ws:${name}`, fn) as Promise<T>;
  const prev = chains.get(name) ?? Promise.resolve();
  const run = prev.then(fn, fn);
  const tail = run.catch(() => undefined);
  chains.set(name, tail);
  void tail.then(() => {
    if (chains.get(name) === tail) chains.delete(name);
  });
  return run;
}
