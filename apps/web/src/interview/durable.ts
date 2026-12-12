/**
 * A read-write transaction whose `complete` means the data is on disk. Since Chrome 121 a
 * read-write transaction is `relaxed` unless asked otherwise: it completes once the data is
 * handed to the operating system, before it is written, so a tablet whose battery dies (or
 * whose app is killed) right after "Saved" could lose the last answers. Everything this device
 * keeps and cannot get back (answers, the outbox, downloaded cases, recordings, its key) is
 * written `strict`, as every browser did before.
 * https://developer.chrome.com/blog/indexeddb-durability-mode-now-defaults-to-relaxed
 */
export const STRICT: IDBTransactionOptions = { durability: 'strict' };

export function writeTx(db: IDBDatabase, stores: string | string[]): IDBTransaction {
  return db.transaction(stores, 'readwrite', STRICT);
}
