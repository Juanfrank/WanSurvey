import type { ShortcutSettings } from '@wansurvey/schema';
import { storageManager } from '../browser.js';
import { deviceKeyOf, exclusive, isSealed, seal, unseal, type Sealed } from './vault.js';
import { writeTx } from './durable.js';
/**
 * The interview's copy on this device (IndexedDB): the engine snapshot and an outbox of
 * numbered changes waiting for the server. Every change is written here before the screen
 * says it is saved, so closing the tab or losing the connection never loses an answer.
 */

export type Op =
  | {
      seq: number;
      kind: 'answer';
      variable: string;
      oldValue: unknown;
      newValue: unknown;
      at: string;
      source: string;
      reason: string | null;
    }
  | {
      seq: number;
      kind: 'paradata';
      type: string;
      at: string;
      monotonicMs?: number;
      payload: Record<string, unknown>;
    };

/** An op before it gets its number. */
export type NewOp = Op extends infer O ? (O extends Op ? Omit<O, 'seq'> : never) : never;

/** How an interview started on this device without the server: sent with its first sync. */
export interface OfflineStart {
  caseId: string;
  questionnaireVersionId: string;
  mode: 'CAPI';
  language: string;
  startedAt: string;
}

/** What is needed to open an interview with no connection. */
export interface InterviewMeta {
  projectId: string;
  caseId: string;
  externalId: string;
  questionnaireVersionId: string;
  mode: string;
  language: string;
  startedAt: string;
  context: Record<string, unknown>;
}

/** A submission waiting for the connection: sent once everything is acknowledged. */
export interface PendingSubmit {
  seq: number;
  path: string[];
}

/** A compiled questionnaire version kept on the device. */
export interface DeviceVersion {
  id: string;
  version: number;
  compiled: unknown;
}

/**
 * A visit without an interview (nobody at home, a refusal at the door, an appointment), recorded
 * on this device, with or without a connection: it waits in the case's copy until the server has
 * it (`sent`), so it is never lost, and stays there for the interviewer to see. Visits the case
 * already had come with it when it is downloaded, sent.
 */
export interface DeviceVisit {
  /** Made here: the server records a visit sent twice once. */
  id: string;
  /** When it was made, by this device's clock. */
  at: string;
  /** One of `VISIT_OUTCOMES`. */
  outcome: string;
  appointmentAt: string | null;
  note: string | null;
  sent: boolean;
}

/** The visits of a case the server does not have yet. */
export const unsentVisits = (c: Pick<DeviceCase, 'visits'>) =>
  (c.visits ?? []).filter((v) => !v.sent);

/** A case downloaded to this device. */
export interface DeviceCase {
  caseId: string;
  projectId: string;
  projectName: string;
  externalId: string;
  context: Record<string, unknown>;
  questionnaireVersionId: string;
  interviewId: string | null;
  /** ready: not started; started; queued: submitted, waiting to be sent; done. */
  status: 'ready' | 'started' | 'queued' | 'done';
  disposition: string | null;
  problem: string | null;
  downloadedAt: string;
  /** `maxVisits`: absent from cases downloaded before visits were recorded. */
  capi: { gps: 'off' | 'start_end'; gpsNotice: string; maxVisits?: number };
  /** Visits without an interview, oldest first. */
  visits?: DeviceVisit[];
  /** The project's keyboard shortcuts, kept for interviews started offline. */
  shortcuts?: ShortcutSettings;
  /** Present when the project records interviews: what the device needs to draw and ask. */
  audio?: { samplePercent: number; consentText: string; consentVersion: number };
  /** When the case's assignment expires (the project's deadline), noted while online. */
  dueAt?: string | null;
  /** The case's priority, noted while online. */
  priority?: number;
}

/** Whether an interview copy still holds something the server has not got. */
export const hasUnsent = (l: LocalInterview) => l.seq > l.acked || !!l.start || !!l.submit;

export interface LocalInterview {
  id: string;
  /** The last change number given out on this device. */
  seq: number;
  /** The last change number the server acknowledged. */
  acked: number;
  state: unknown;
  position: string | null;
  activeMs: number;
  totalMs: number;
  updatedAt: string;
  /**
   * The server's state version this copy builds on (`stateVersion`), sent with each snapshot;
   * absent on copies made before versions existed.
   */
  base?: number;
  meta?: InterviewMeta;
  start?: OfflineStart;
  submit?: PendingSubmit;
}

/**
 * The database of the time before each person had their own (security audit M10): unencrypted,
 * shared by whoever signed in on the browser. Its content moves, sealed, into the database of
 * the first person who opens theirs after the update, then it is deleted.
 */
export const LEGACY_DB = 'wansurvey';
/** Each person's own database on this browser: another person signing in shares nothing. */
export const userDbName = (userId: string) => `wansurvey-u-${userId.toLowerCase()}`;
/** The web survey's copy of a respondent's own answers (no account on this browser). */
export const RESPONDENT_DB = 'wansurvey-respondent';
const VERSION = 3;

let deviceUser: string | null = null;

/**
 * Whose data the pages open from now on: the signed-in person (the app sets it as soon as it
 * knows who that is, from the server or from the copy it keeps for offline use), or nobody.
 */
export function setDeviceUser(userId: string | null) {
  deviceUser = userId ? userId.toLowerCase() : null;
  if (!userId) wiped = null;
}
export const currentDeviceUser = () => (deviceUser && deviceUser !== wiped ? deviceUser : null);

/** A person whose offline data is being wiped (M10): nothing opens it again, which would make it again. */
let wiped: string | null = null;
export function stopDeviceUser(userId: string) {
  wiped = userId.toLowerCase();
}

/** A full device reads as such (nothing was written), anything else as it is. */
const storageError = (e: DOMException | null, fallback: string): Error =>
  e?.name === 'QuotaExceededError'
    ? new DeviceError('STORAGE_FULL', 'This device has no space left for offline data')
    : (e ?? new Error(fallback));

function req<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(storageError(r.error, 'IndexedDB request failed'));
  });
}

function done(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(storageError(tx.error, 'IndexedDB transaction failed'));
    tx.onabort = () => reject(storageError(tx.error, 'IndexedDB transaction aborted'));
  });
}

/**
 * Asks the browser to keep this site's data under storage pressure (and past Safari's seven
 * days without a visit), so interviews not yet synced are never evicted. Returns whether it
 * agreed; browsers that cannot say answer false.
 */
export async function keepStorage(): Promise<boolean> {
  try {
    if (await storageManager()?.persisted?.()) return true;
    return (await storageManager()?.persist?.()) ?? false;
  } catch {
    return false;
  }
}

/** Whether the browser promised to keep this site's data, and how much room it uses and has. */
export interface StorageProtection {
  /**
   * True only when the browser said it will not evict the data on its own. False when it did
   * not, and where it cannot say (no storage manager outside a secure context, or an old
   * browser): the data may then go under storage pressure or after a long time unvisited.
   */
  persisted: boolean;
  /** Bytes this site uses and may use, when the browser tells (an estimate, often rounded). */
  usage?: number;
  quota?: number;
}

/** Asks the browser, without requesting anything, how safe this site's offline data is. */
export async function storageProtection(): Promise<StorageProtection> {
  const manager = storageManager();
  let persisted = false;
  try {
    persisted = (await manager?.persisted?.()) ?? false;
  } catch {
    // Some browsers throw in private windows; nothing is promised there.
  }
  try {
    const e = await manager?.estimate?.();
    if (e?.quota !== undefined && e.usage !== undefined)
      return { persisted, usage: e.usage, quota: e.quota };
  } catch {
    // The estimate is only shown, never needed.
  }
  return { persisted };
}

/** A problem on this device, with a code the interface translates (`apiError.<code>`). */
export class DeviceError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Opens a database only if it exists (an open would otherwise create it): null when it does
 * not, or cannot be opened now.
 */
export function openExisting(name: string): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const open = indexedDB.open(name);
    open.onupgradeneeded = (e) => {
      if (e.oldVersion === 0) open.transaction?.abort();
    };
    open.onerror = () => resolve(null);
    open.onblocked = () => resolve(null);
    open.onsuccess = () => {
      open.result.onversionchange = () => open.result.close();
      resolve(open.result);
    };
  });
}

/**
 * Deletes a database, waiting at most a few seconds: a tab of an older version holding it open
 * closes it on the request (or the deletion completes when it does).
 */
export function dropDatabase(name: string, waitMs = 3000): Promise<void> {
  if (typeof indexedDB === 'undefined') return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, waitMs);
    const r = indexedDB.deleteDatabase(name);
    r.onsuccess = r.onerror = () => {
      clearTimeout(timer);
      resolve();
    };
  });
}

/** Every record of a store with its key, or none when the store is missing. */
async function dump(db: IDBDatabase, name: string): Promise<[IDBValidKey, unknown][]> {
  if (!db.objectStoreNames.contains(name)) return [];
  const store = db.transaction(name, 'readonly').objectStore(name);
  const [keys, values] = await Promise.all([req(store.getAllKeys()), req(store.getAll())]);
  return keys.map((k, i) => [k, values[i]]);
}

/** Interview copies, cases and outbox entries as kept on disk: keys in clear, the rest sealed. */
interface SealedCase {
  caseId: string;
  projectId: string;
  sealed: Sealed;
}
interface SealedInterview {
  id: string;
  sealed: Sealed;
}
interface SealedOp {
  interviewId: string;
  seq: number;
  sealed: Sealed;
}

const emptyCopy = (id: string): LocalInterview => ({
  id,
  seq: 0,
  acked: 0,
  state: null,
  position: null,
  activeMs: 0,
  totalMs: 0,
  updatedAt: '',
});

/**
 * One person's offline data on this device. Case data (personal fields, addresses), interview
 * copies (answers) and the outbox are sealed with that person's device key (`vault.ts`); the
 * keys IndexedDB needs (ids, project, change numbers), questionnaires and bookkeeping (sync
 * times, the device id) are not.
 */
export class InterviewStore {
  private constructor(
    private readonly db: IDBDatabase,
    private readonly name: string,
    private readonly key: CryptoKey,
  ) {}

  /**
   * Opens the signed-in person's database (or `name`, for tests and the web survey), making its
   * key on first use, and moves into it the unencrypted data of the time before (`legacy`;
   * by default the old shared database, for a person's own database).
   */
  static async open(name?: string, opts: { legacy?: string | null } = {}): Promise<InterviewStore> {
    if (typeof indexedDB === 'undefined')
      throw new DeviceError('NO_OFFLINE_STORAGE', 'This browser cannot store data offline');
    let dbName = name;
    let legacy = opts.legacy ?? null;
    if (!dbName) {
      const user = currentDeviceUser();
      if (!user)
        throw new DeviceError('NO_DEVICE_USER', 'Sign in to use the offline data of this device');
      dbName = userDbName(user);
      if (opts.legacy === undefined) legacy = LEGACY_DB;
    }
    const open = indexedDB.open(dbName, VERSION);
    open.onupgradeneeded = (e) => {
      const db = open.result;
      if (e.oldVersion < 1) {
        db.createObjectStore('meta');
        db.createObjectStore('interviews', { keyPath: 'id' });
        db.createObjectStore('outbox', { keyPath: ['interviewId', 'seq'] });
      }
      if (e.oldVersion < 2) {
        // Offline work (slice 8): compiled versions and downloaded cases.
        db.createObjectStore('versions', { keyPath: 'id' });
        db.createObjectStore('cases', { keyPath: 'caseId' }).createIndex('project', 'projectId');
      }
      // The device key (M10).
      if (e.oldVersion < 3) db.createObjectStore('keys');
    };
    // Another tab holding the old version blocks an upgrade: say so instead of waiting.
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(storageError(open.error, 'IndexedDB open failed'));
      open.onblocked = () =>
        reject(
          new DeviceError(
            'STORAGE_BLOCKED',
            'Close the other WanSurvey tabs on this device, then try again',
          ),
        );
    });
    // A newer version opened elsewhere, or a wipe: let it go on (this tab reopens on next use).
    db.onversionchange = () => db.close();
    try {
      const store = new InterviewStore(db, dbName, await deviceKeyOf(db));
      if (legacy) await store.adoptLegacy(legacy);
      return store;
    } catch (e) {
      db.close();
      throw e;
    }
  }

  close() {
    this.db.close();
  }

  /** Writers take turns: each reads, decrypts, changes, encrypts and writes (`exclusive`). */
  private locked<T>(fn: () => Promise<T>): Promise<T> {
    return exclusive(this.name, fn);
  }

  private async openCase(r: SealedCase | DeviceCase): Promise<DeviceCase> {
    if (!('sealed' in r) || !isSealed(r.sealed)) return r as DeviceCase;
    return {
      ...(await unseal<Omit<DeviceCase, 'caseId' | 'projectId'>>(this.key, r.sealed)),
      caseId: r.caseId,
      projectId: r.projectId,
    };
  }

  private async sealCase(c: DeviceCase): Promise<SealedCase> {
    const { caseId, projectId, ...rest } = c;
    return { caseId, projectId, sealed: await seal(this.key, rest) };
  }

  private async openCopy(r: SealedInterview | LocalInterview | undefined) {
    if (!r) return null;
    if (!('sealed' in r) || !isSealed(r.sealed)) return r as LocalInterview;
    return { ...(await unseal<Omit<LocalInterview, 'id'>>(this.key, r.sealed)), id: r.id };
  }

  private async sealCopy(l: LocalInterview): Promise<SealedInterview> {
    const { id, ...rest } = l;
    return { id, sealed: await seal(this.key, rest) };
  }

  private async openOp(r: SealedOp | (Op & { interviewId?: string })): Promise<Op> {
    if (!('sealed' in r) || !isSealed(r.sealed)) {
      const { interviewId: _i, ...op } = r as Op & { interviewId?: string };
      return op;
    }
    return { ...(await unseal<Omit<Op, 'seq'>>(this.key, r.sealed)), seq: r.seq } as Op;
  }

  private async sealOp(interviewId: string, op: Op): Promise<SealedOp> {
    const { seq, ...rest } = op;
    return { interviewId, seq, sealed: await seal(this.key, rest) };
  }

  private async readCopy(id: string) {
    const tx = this.db.transaction('interviews', 'readonly');
    return this.openCopy(
      (await req(tx.objectStore('interviews').get(id))) as SealedInterview | undefined,
    );
  }

  private async readCopies(): Promise<LocalInterview[]> {
    const tx = this.db.transaction('interviews', 'readonly');
    const rows = (await req(tx.objectStore('interviews').getAll())) as SealedInterview[];
    return (await Promise.all(rows.map((r) => this.openCopy(r)))) as LocalInterview[];
  }

  private async readCases(projectId?: string): Promise<DeviceCase[]> {
    const tx = this.db.transaction('cases', 'readonly');
    const store = tx.objectStore('cases');
    const rows = (await req(
      projectId === undefined ? store.getAll() : store.index('project').getAll(projectId),
    )) as SealedCase[];
    return Promise.all(rows.map((r) => this.openCase(r)));
  }

  /**
   * Moves the unencrypted data of the shared database of the time before into this one, sealed,
   * once (M10): nothing waiting to be sent is lost. The old database is emptied in the same
   * step it is read from, so a second person cannot take it too, then deleted.
   */
  private adoptLegacy(legacy: string): Promise<void> {
    return this.locked(async () => {
      if (await this.getMeta<string>('legacyChecked')) return;
      const old = await openExisting(legacy);
      if (old) {
        try {
          const [meta, interviews, outbox, versions, cases] = await Promise.all([
            dump(old, 'meta'),
            dump(old, 'interviews'),
            dump(old, 'outbox'),
            dump(old, 'versions'),
            dump(old, 'cases'),
          ]);
          const sealedCopies = await Promise.all(
            interviews.map(([, v]) => this.sealCopy(v as LocalInterview)),
          );
          const sealedOps = await Promise.all(
            outbox.map(([, v]) => {
              const { interviewId, ...op } = v as Op & { interviewId: string };
              return this.sealOp(interviewId, op);
            }),
          );
          const sealedCases = await Promise.all(
            cases.map(([, v]) => this.sealCase(v as DeviceCase)),
          );
          const stores = ['meta', 'interviews', 'outbox', 'versions', 'cases'];
          const tx = writeTx(this.db, stores);
          for (const [k, v] of meta) tx.objectStore('meta').put(v, k);
          for (const r of sealedCopies) tx.objectStore('interviews').put(r);
          for (const r of sealedOps) tx.objectStore('outbox').put(r);
          for (const [, v] of versions) tx.objectStore('versions').put(v);
          for (const r of sealedCases) tx.objectStore('cases').put(r);
          tx.objectStore('meta').put(new Date().toISOString(), 'legacyChecked');
          await done(tx);
          // Kept here now: the plain copy goes.
          const present = stores.filter((s) => old.objectStoreNames.contains(s));
          if (present.length) {
            const clear = writeTx(old, present);
            for (const s of present) clear.objectStore(s).clear();
            await done(clear);
          }
        } finally {
          old.close();
        }
        await dropDatabase(legacy);
        return;
      }
      await this.setMetaNow('legacyChecked', new Date().toISOString());
    });
  }

  /** This device's id, created once. */
  async deviceId(): Promise<string> {
    const tx = writeTx(this.db, 'meta');
    const meta = tx.objectStore('meta');
    let id = (await req(meta.get('deviceId'))) as string | undefined;
    if (!id) {
      id = `web-${crypto.randomUUID()}`;
      meta.put(id, 'deviceId');
    }
    await done(tx);
    return id;
  }

  /** The device id if one was made, without making one. */
  async knownDeviceId(): Promise<string | null> {
    return this.getMeta<string>('deviceId');
  }

  get(id: string): Promise<LocalInterview | null> {
    return this.readCopy(id);
  }

  /**
   * Starts (or re-aligns) the local copy with what the server has acknowledged. Changes still
   * in the outbox are dropped: the copy now continues from the server's.
   */
  adopt(id: string, base: Omit<LocalInterview, 'id' | 'updatedAt'>): Promise<void> {
    return this.locked(async () => {
      const cur = await this.readCopy(id);
      const row = await this.sealCopy({
        ...(cur?.meta ? { meta: cur.meta } : {}),
        id,
        ...base,
        updatedAt: new Date().toISOString(),
      });
      const tx = writeTx(this.db, ['interviews', 'outbox']);
      tx.objectStore('outbox').delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]));
      tx.objectStore('interviews').put(row);
      await done(tx);
    });
  }

  /** Changes fields of the local copy (start sent, submission queued…). */
  patch(id: string, fields: Partial<Omit<LocalInterview, 'id'>>): Promise<void> {
    return this.locked(async () => {
      const cur = await this.readCopy(id);
      if (!cur) return;
      const next: Record<string, unknown> = { ...cur, ...fields };
      for (const [k, v] of Object.entries(fields)) if (v === undefined) delete next[k];
      const row = await this.sealCopy(next as unknown as LocalInterview);
      const tx = writeTx(this.db, 'interviews');
      tx.objectStore('interviews').put(row);
      await done(tx);
    });
  }

  all(): Promise<LocalInterview[]> {
    return this.readCopies();
  }

  async putVersion(v: DeviceVersion): Promise<void> {
    const tx = writeTx(this.db, 'versions');
    tx.objectStore('versions').put(v);
    await done(tx);
  }

  async getVersion(id: string): Promise<DeviceVersion | null> {
    const tx = this.db.transaction('versions', 'readonly');
    return ((await req(tx.objectStore('versions').get(id))) as DeviceVersion | undefined) ?? null;
  }

  putCase(c: DeviceCase): Promise<void> {
    return this.locked(async () => {
      const row = await this.sealCase(c);
      const tx = writeTx(this.db, 'cases');
      tx.objectStore('cases').put(row);
      await done(tx);
    });
  }

  async getCase(id: string): Promise<DeviceCase | null> {
    const tx = this.db.transaction('cases', 'readonly');
    const r = (await req(tx.objectStore('cases').get(id))) as SealedCase | undefined;
    return r ? this.openCase(r) : null;
  }

  async patchCase(id: string, fields: Partial<DeviceCase>): Promise<void> {
    await this.updateCase(id, () => fields);
  }

  /**
   * Changes a case from what it holds now, read and written in one turn (`locked`), so two
   * changes made together (a visit recorded while a sync marks another sent) keep both.
   * Resolves to the case as written, or null when it is not on this device.
   */
  updateCase(
    id: string,
    change: (c: DeviceCase) => Partial<DeviceCase>,
  ): Promise<DeviceCase | null> {
    return this.locked(async () => {
      const cur = await this.getCase(id);
      if (!cur) return null;
      const next = { ...cur, ...change(cur) };
      const row = await this.sealCase(next);
      const tx = writeTx(this.db, 'cases');
      tx.objectStore('cases').put(row);
      await done(tx);
      return next;
    });
  }

  async cases(projectId: string): Promise<DeviceCase[]> {
    const rows = await this.readCases(projectId);
    return rows.sort((a, b) => a.externalId.localeCompare(b.externalId));
  }

  removeCase(id: string): Promise<void> {
    return this.locked(async () => {
      const tx = writeTx(this.db, 'cases');
      tx.objectStore('cases').delete(id);
      await done(tx);
    });
  }

  /** Every case on this device, whatever its project. */
  allCases(): Promise<DeviceCase[]> {
    return this.readCases();
  }

  /**
   * Forgets everything kept for offline work (cases with their personal data, questionnaires,
   * interview copies, sync times), keeping only this device's id and key. Refuses, changing
   * nothing, while an interview or a visit still holds something unsent: that is never thrown
   * away.
   */
  clearAll(): Promise<void> {
    return this.locked(async () => {
      if (
        (await this.readCopies()).some(hasUnsent) ||
        (await this.readCases()).some((c) => unsentVisits(c).length)
      )
        throw new DeviceError('UNSENT_ON_DEVICE', 'Interviews on this device are not sent yet');
      const stores = ['interviews', 'outbox', 'versions', 'cases', 'meta'];
      const tx = writeTx(this.db, stores);
      const meta = tx.objectStore('meta');
      const deviceId = (await req(meta.get('deviceId'))) as string | undefined;
      const checked = (await req(meta.get('legacyChecked'))) as string | undefined;
      for (const name of stores) tx.objectStore(name).clear();
      if (deviceId) meta.put(deviceId, 'deviceId');
      if (checked) meta.put(checked, 'legacyChecked');
      await done(tx);
    });
  }

  /**
   * The projects this device holds something of: downloaded cases, or interview copies.
   */
  async projectsHeld(): Promise<string[]> {
    const cases = await this.readCases();
    const all = await this.readCopies();
    return [
      ...new Set([
        ...cases.map((c) => c.projectId),
        ...all.flatMap((l) => (l.meta?.projectId ? [l.meta.projectId] : [])),
      ]),
    ];
  }

  /**
   * Forgets everything this device keeps of one project (its cases with their personal data,
   * its interview copies, the questionnaires nothing else uses, its sync time), for a project
   * that was closed. Refuses, changing nothing, while one of its interviews or visits still
   * holds something unsent: that is never thrown away. Resolves to what was removed.
   */
  purgeProject(projectId: string): Promise<{ cases: number; interviews: number }> {
    return this.locked(async () => {
      const allCases = await this.readCases();
      const all = await this.readCopies();
      const mine = allCases.filter((c) => c.projectId === projectId);
      const ofCases = new Set(mine.flatMap((c) => (c.interviewId ? [c.interviewId] : [])));
      const copies = all.filter((l) => l.meta?.projectId === projectId || ofCases.has(l.id));
      if (copies.some(hasUnsent) || mine.some((c) => unsentVisits(c).length))
        throw new DeviceError('UNSENT_ON_DEVICE', 'Interviews on this device are not sent yet');
      const stores = ['interviews', 'outbox', 'versions', 'cases', 'meta'];
      const tx = writeTx(this.db, stores);
      for (const c of mine) tx.objectStore('cases').delete(c.caseId);
      for (const l of copies) {
        tx.objectStore('interviews').delete(l.id);
        tx.objectStore('outbox').delete(
          IDBKeyRange.bound([l.id, 0], [l.id, Number.MAX_SAFE_INTEGER]),
        );
      }
      // Questionnaires still needed by another project's cases or interviews stay.
      const gone = new Set(copies.map((l) => l.id));
      const used = new Set([
        ...allCases.filter((c) => c.projectId !== projectId).map((c) => c.questionnaireVersionId),
        ...all
          .filter((l) => !gone.has(l.id))
          .flatMap((l) => (l.meta ? [l.meta.questionnaireVersionId] : [])),
      ]);
      const versions = tx.objectStore('versions');
      const keys = (await req(versions.getAllKeys())) as string[];
      const ownVersions = new Set([
        ...mine.map((c) => c.questionnaireVersionId),
        ...copies.flatMap((l) => (l.meta ? [l.meta.questionnaireVersionId] : [])),
      ]);
      for (const k of keys) if (ownVersions.has(k) && !used.has(k)) versions.delete(k);
      tx.objectStore('meta').delete(`lastSync:${projectId}`);
      await done(tx);
      return { cases: mine.length, interviews: copies.length };
    });
  }

  async deleteMeta(key: string): Promise<void> {
    const tx = writeTx(this.db, 'meta');
    tx.objectStore('meta').delete(key);
    await done(tx);
  }

  /** Every meta value whose key starts with `prefix`, by key. */
  async metaWith<T>(prefix: string): Promise<Record<string, T>> {
    const tx = this.db.transaction('meta', 'readonly');
    const store = tx.objectStore('meta');
    const range = IDBKeyRange.bound(prefix, `${prefix}￿`);
    const [keys, values] = await Promise.all([
      req(store.getAllKeys(range)) as Promise<string[]>,
      req(store.getAll(range)) as Promise<T[]>,
    ]);
    // Both lists come from the same range in one transaction: value i is key i's.
    return Object.fromEntries(
      values.flatMap((v, i) => {
        const k = keys[i];
        return k === undefined ? [] : [[k.slice(prefix.length), v]];
      }),
    );
  }

  /** The device's meta values (last sync time…). */
  async getMeta<T>(key: string): Promise<T | null> {
    const tx = this.db.transaction('meta', 'readonly');
    return ((await req(tx.objectStore('meta').get(key))) as T | undefined) ?? null;
  }

  private async setMetaNow(key: string, value: unknown): Promise<void> {
    const tx = writeTx(this.db, 'meta');
    tx.objectStore('meta').put(value, key);
    await done(tx);
  }

  setMeta(key: string, value: unknown): Promise<void> {
    return this.setMetaNow(key, value);
  }

  /**
   * Numbers the new ops, adds them to the outbox and stores the snapshot, in one transaction.
   * Resolves to the last number given out.
   */
  record(
    id: string,
    ops: NewOp[],
    snapshot: Pick<LocalInterview, 'state' | 'position' | 'activeMs' | 'totalMs'>,
  ): Promise<number> {
    return this.locked(async () => {
      const cur = (await this.readCopy(id)) ?? emptyCopy(id);
      let seq = cur.seq;
      const rows = await Promise.all(ops.map((op) => this.sealOp(id, { ...op, seq: ++seq })));
      const copy = await this.sealCopy({
        ...cur,
        ...snapshot,
        seq,
        updatedAt: new Date().toISOString(),
      });
      const tx = writeTx(this.db, ['interviews', 'outbox']);
      const outbox = tx.objectStore('outbox');
      for (const r of rows) outbox.put(r);
      tx.objectStore('interviews').put(copy);
      await done(tx);
      return seq;
    });
  }

  /** Changes not yet acknowledged, oldest first. */
  async pending(id: string, limit = 500): Promise<Op[]> {
    const tx = this.db.transaction('outbox', 'readonly');
    const range = IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
    const rows = (await req(tx.objectStore('outbox').getAll(range, limit))) as SealedOp[];
    return Promise.all(rows.map((r) => this.openOp(r)));
  }

  /**
   * The server has everything up to `upto`: drop it from the outbox. `version`: the server
   * wrote this copy's snapshot as that state version.
   */
  acknowledge(id: string, upto: number, version?: number): Promise<void> {
    return this.locked(async () => {
      const cur = await this.readCopy(id);
      const row =
        cur && (upto > cur.acked || version !== undefined)
          ? await this.sealCopy({
              ...cur,
              acked: Math.max(upto, cur.acked),
              ...(version !== undefined ? { base: version } : {}),
            })
          : null;
      const tx = writeTx(this.db, ['interviews', 'outbox']);
      tx.objectStore('outbox').delete(IDBKeyRange.bound([id, 0], [id, upto]));
      if (row) tx.objectStore('interviews').put(row);
      await done(tx);
    });
  }

  /** Interviews with changes still to send (or not yet created on the server). */
  async unsynced(): Promise<string[]> {
    const all = await this.readCopies();
    return all.filter((i) => i.seq > i.acked || i.start).map((i) => i.id);
  }

  /** Forgets a submitted interview. */
  remove(id: string): Promise<void> {
    return this.locked(async () => {
      const tx = writeTx(this.db, ['interviews', 'outbox']);
      tx.objectStore('interviews').delete(id);
      tx.objectStore('outbox').delete(IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]));
      await done(tx);
    });
  }
}

/** What a page or a sync needs of the device's copy (`InterviewStore`, or `MemoryStore`). */
export type LocalStore = Pick<
  InterviewStore,
  'deviceId' | 'get' | 'adopt' | 'patch' | 'record' | 'pending' | 'acknowledge' | 'remove' | 'close'
>;

/**
 * A copy kept in memory only, under a device id of its own: for a page whose browser storage
 * has failed, so its answers can still be sent while it stays open.
 */
export class MemoryStore implements LocalStore {
  private readonly id = `web-${crypto.randomUUID()}`;
  private readonly rows = new Map<string, LocalInterview>();
  private readonly outbox = new Map<string, Op[]>();

  close() {}

  async deviceId() {
    return this.id;
  }

  async get(id: string) {
    const r = this.rows.get(id);
    return r ? { ...r } : null;
  }

  async adopt(id: string, base: Omit<LocalInterview, 'id' | 'updatedAt'>) {
    this.outbox.delete(id);
    this.rows.set(id, { id, ...base, updatedAt: new Date().toISOString() });
  }

  async patch(id: string, fields: Partial<Omit<LocalInterview, 'id'>>) {
    const cur = this.rows.get(id);
    if (cur) this.rows.set(id, { ...cur, ...fields });
  }

  async record(
    id: string,
    ops: NewOp[],
    snapshot: Pick<LocalInterview, 'state' | 'position' | 'activeMs' | 'totalMs'>,
  ) {
    const cur = this.rows.get(id) ?? {
      id,
      seq: 0,
      acked: 0,
      state: null,
      position: null,
      activeMs: 0,
      totalMs: 0,
      updatedAt: '',
    };
    let seq = cur.seq;
    const box = this.outbox.get(id) ?? [];
    for (const op of ops) box.push({ ...op, seq: ++seq });
    this.outbox.set(id, box);
    this.rows.set(id, { ...cur, ...snapshot, seq, updatedAt: new Date().toISOString() });
    return seq;
  }

  async pending(id: string, limit = 500) {
    return (this.outbox.get(id) ?? []).slice(0, limit);
  }

  async acknowledge(id: string, upto: number, version?: number) {
    this.outbox.set(
      id,
      (this.outbox.get(id) ?? []).filter((o) => o.seq > upto),
    );
    const cur = this.rows.get(id);
    if (cur)
      this.rows.set(id, {
        ...cur,
        acked: Math.max(upto, cur.acked),
        ...(version !== undefined ? { base: version } : {}),
      });
  }

  async remove(id: string) {
    this.rows.delete(id);
    this.outbox.delete(id);
  }
}

/** The server's copy of an interview, as its payload gives it. */
export interface ServerCopy {
  id: string;
  lastSeq: number;
  state: unknown;
  /** Absent from servers that predate state versions. */
  stateVersion?: number;
  /** This device wrote the server's snapshot last. */
  ownState?: boolean;
  activeMs: number;
  totalMs: number;
}

/** The server's copy in an interview payload (a start, a resume, a checkout, a web survey). */
export function serverCopy(p: {
  interview: Omit<ServerCopy, 'lastSeq'> & { stateVersion?: number; ownState?: boolean };
  lastSeq: number;
}): ServerCopy {
  const i = p.interview;
  return {
    id: i.id,
    lastSeq: p.lastSeq,
    state: i.state,
    ...(i.stateVersion !== undefined ? { stateVersion: i.stateVersion } : {}),
    ...(i.ownState !== undefined ? { ownState: i.ownState } : {}),
    activeMs: i.activeMs,
    totalMs: i.totalMs,
  };
}

/**
 * Lines this device's copy up with the server's, and returns it. The server's copy is taken
 * when the device has nothing left to send (the server then holds everything this device
 * confirmed, and whatever another device or a reviewer did since), when the server
 * acknowledged more than the device numbered, or when another device or a reviewer wrote a
 * newer state than the one the copy builds on: the device's unsent changes would be refused
 * then anyway. Otherwise the device's copy, with its unsent changes (or an offline start, or a
 * queued submission), goes on.
 */
export async function alignCopy(store: LocalStore, p: ServerCopy): Promise<LocalInterview | null> {
  const local = await store.get(p.id);
  const pending = !!local && (local.seq > local.acked || !!local.start || !!local.submit);
  const overtaken =
    !!local &&
    !local.start &&
    local.base !== undefined &&
    p.stateVersion !== undefined &&
    p.stateVersion > local.base &&
    !p.ownState;
  if (local && pending && local.seq >= p.lastSeq && !overtaken) return local;
  await store.adopt(p.id, {
    seq: p.lastSeq,
    acked: p.lastSeq,
    state: p.state,
    position: null,
    activeMs: p.activeMs,
    totalMs: p.totalMs,
    ...(p.stateVersion !== undefined ? { base: p.stateVersion } : {}),
  });
  return store.get(p.id);
}

/** Warns when the browser leaves less than 50 MB for this site. */
export async function lowOnSpace(): Promise<boolean> {
  try {
    const e = await storageManager()?.estimate?.();
    if (!e?.quota || e.usage === undefined) return false;
    return e.quota - e.usage < 50 * 1024 * 1024;
  } catch {
    return false;
  }
}
