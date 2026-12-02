import 'fake-indexeddb/auto';
import { Blob as NodeBlob } from 'node:buffer';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../src/api.js';
import {
  cachedMe,
  DEFAULT_OFFLINE_DAYS,
  keepMe,
  OfflineTooLong,
  setOfflineDays,
} from '../src/device/offline-session.js';
import { audioDbName, IdbSegmentStore, LEGACY_AUDIO_DB } from '../src/interview/audio.js';
import { checkDevice, wipeDevice } from '../src/interview/device.js';
import {
  DeviceError,
  InterviewStore,
  LEGACY_DB,
  openExisting,
  setDeviceUser,
  userDbName,
  type DeviceCase,
  type NewOp,
} from '../src/interview/store.js';
import { DEVICE_REVOKED_EVENT, Syncer } from '../src/interview/sync.js';
import { newDeviceKey, openBytes, seal, sealBytes, unseal } from '../src/interview/vault.js';

/**
 * The device's offline data at rest (security audit M10): sealed with a non-extractable key,
 * one database per person, the unencrypted data of the time before moved in without losing
 * pending work, and deleted when the device is revoked.
 */

const ANA = '0b6f3c1e-aaaa-4a2b-8c3d-000000000001';
const BEA = '0b6f3c1e-bbbb-4a2b-8c3d-000000000002';
let n = 0;
const uid = () => `0b6f3c1e-cccc-4a2b-8c3d-${String(++n).padStart(12, '0')}`;

const answer = (variable: string, newValue: unknown): NewOp => ({
  kind: 'answer',
  variable,
  oldValue: null,
  newValue,
  at: '2026-12-01T10:00:00.000Z',
  source: 'interviewer',
  reason: null,
});

const aCase = (caseId: string): DeviceCase => ({
  caseId,
  projectId: 'p1',
  projectName: 'Hogares',
  externalId: 'H-001',
  context: { case: { name: 'Rosa Quispe', address: 'Jr. Lima 123' } },
  questionnaireVersionId: 'v1',
  interviewId: null,
  status: 'ready',
  disposition: null,
  problem: null,
  downloadedAt: '2026-12-01T09:00:00.000Z',
  capi: { gps: 'off', gpsNotice: '' },
});

/** Every value of a store as IndexedDB holds it, without the app's key. */
async function raw(dbName: string, store: string): Promise<unknown[]> {
  const db = (await openExisting(dbName))!;
  try {
    return await new Promise((resolve, reject) => {
      const r = db.transaction(store, 'readonly').objectStore(store).getAll();
      r.onsuccess = () => resolve(r.result as unknown[]);
      r.onerror = () => reject(r.error);
    });
  } finally {
    db.close();
  }
}

const text = (v: unknown) =>
  JSON.stringify(v, (_k, x: unknown) =>
    ArrayBuffer.isView(x) || Object.prototype.toString.call(x) === '[object ArrayBuffer]'
      ? '<bytes>'
      : x,
  );

/** Writes a database as versions before M10 did: plain values, shared by everyone. */
async function legacyDb(name: string, fill: (tx: IDBTransaction) => void) {
  await new Promise<void>((resolve, reject) => {
    const open = indexedDB.open(name, 2);
    open.onupgradeneeded = () => {
      const db = open.result;
      db.createObjectStore('meta');
      db.createObjectStore('interviews', { keyPath: 'id' });
      db.createObjectStore('outbox', { keyPath: ['interviewId', 'seq'] });
      db.createObjectStore('versions', { keyPath: 'id' });
      db.createObjectStore('cases', { keyPath: 'caseId' }).createIndex('project', 'projectId');
    };
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const db = open.result;
      const tx = db.transaction(['meta', 'interviews', 'outbox', 'versions', 'cases'], 'readwrite');
      fill(tx);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => reject(tx.error);
    };
  });
}

afterEach(() => {
  setDeviceUser(null);
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe('the device key', () => {
  it('seals with AES-GCM under a key nobody can read out, and each seal differs', async () => {
    const key = await newDeviceKey();
    expect(key.extractable).toBe(false);
    expect(key.algorithm).toMatchObject({ name: 'AES-GCM', length: 256 });
    await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow();
    const a = await seal(key, { name: 'Rosa' });
    const b = await seal(key, { name: 'Rosa' });
    expect(a.iv).toHaveLength(12);
    expect(new Uint8Array(a.ct)).not.toEqual(new Uint8Array(b.ct));
    expect(await unseal(key, a)).toEqual({ name: 'Rosa' });
    // Another key, or a changed byte, does not open it.
    await expect(unseal(await newDeviceKey(), a)).rejects.toThrow();
    const bytes = await sealBytes(key, new Uint8Array([1, 2, 3]));
    expect(new Uint8Array(await openBytes(key, bytes))).toEqual(new Uint8Array([1, 2, 3]));
  });
});

describe('the device store at rest', () => {
  it('keeps case data, answers and the outbox sealed, and the key as a non-extractable CryptoKey', async () => {
    const name = `vault-${uid()}`;
    const store = await InterviewStore.open(name);
    await store.putCase(aCase('c1'));
    await store.record('i1', [answer('NAME', 'Rosa Quispe')], {
      state: { answers: { NAME: 'Rosa Quispe' } },
      position: 'NAME',
      activeMs: 1,
      totalMs: 1,
    });
    await store.patch('i1', {
      meta: {
        projectId: 'p1',
        caseId: 'c1',
        externalId: 'H-001',
        questionnaireVersionId: 'v1',
        mode: 'CAPI',
        language: 'es',
        startedAt: '2026-12-01T09:00:00.000Z',
        context: { case: { address: 'Jr. Lima 123' } },
      },
    });
    // The app reads it all back.
    expect((await store.getCase('c1'))!.context).toEqual(aCase('c1').context);
    expect((await store.cases('p1')).map((c) => c.externalId)).toEqual(['H-001']);
    expect(await store.get('i1')).toMatchObject({
      seq: 1,
      state: { answers: { NAME: 'Rosa Quispe' } },
    });
    expect((await store.pending('i1'))[0]).toMatchObject({ seq: 1, newValue: 'Rosa Quispe' });
    expect(await store.projectsHeld()).toEqual(['p1']);
    store.close();
    // On disk: no name, address or answer in clear; only the keys IndexedDB needs.
    for (const s of ['cases', 'interviews', 'outbox']) {
      const rows = text(await raw(name, s));
      expect(rows, s).not.toMatch(/Rosa|Quispe|Lima|H-001/);
      expect(rows, s).toContain('sealed');
    }
    expect(text(await raw(name, 'cases'))).toContain('"projectId":"p1"');
    const [key] = (await raw(name, 'keys')) as CryptoKey[];
    expect(key!.extractable).toBe(false);
    expect(key!.usages.sort()).toEqual(['decrypt', 'encrypt']);
    // Opened again, the same key reads it.
    const again = await InterviewStore.open(name);
    expect((await again.getCase('c1'))!.context).toEqual(aCase('c1').context);
    again.close();
  });

  it('gives each person a database of their own; another person shares nothing', async () => {
    const a = uid();
    const b = uid();
    setDeviceUser(null);
    await expect(InterviewStore.open()).rejects.toMatchObject({ code: 'NO_DEVICE_USER' });
    setDeviceUser(a);
    const sa = await InterviewStore.open(undefined, { legacy: null });
    const deviceA = await sa.deviceId();
    await sa.record('i1', [answer('A', 1)], { state: {}, position: null, activeMs: 0, totalMs: 0 });
    await sa.putCase(aCase('c1'));
    sa.close();
    setDeviceUser(b);
    const sb = await InterviewStore.open(undefined, { legacy: null });
    expect(await sb.all()).toEqual([]);
    expect(await sb.allCases()).toEqual([]);
    expect(await sb.deviceId()).not.toBe(deviceA);
    // Clearing the other person's device leaves the first person's unsent work alone.
    await sb.clearAll();
    sb.close();
    setDeviceUser(a);
    const back = await InterviewStore.open(undefined, { legacy: null });
    expect(await back.unsynced()).toEqual(['i1']);
    expect(await back.deviceId()).toBe(deviceA);
    await expect(back.clearAll()).rejects.toBeInstanceOf(DeviceError);
    back.close();
    expect(userDbName(a.toUpperCase())).toBe(userDbName(a));
  });

  it('moves the unencrypted data of the time before into the first person’s store, unsent work included', async () => {
    const legacy = `legacy-${uid()}`;
    await legacyDb(legacy, (tx) => {
      tx.objectStore('meta').put('web-old-device', 'deviceId');
      tx.objectStore('meta').put('2026-11-30T10:00:00.000Z', 'lastSync:p1');
      tx.objectStore('interviews').put({
        id: 'i1',
        seq: 2,
        acked: 1,
        state: { answers: { NAME: 'Rosa Quispe' } },
        position: 'NAME',
        activeMs: 5,
        totalMs: 5,
        updatedAt: '2026-11-30T10:00:00.000Z',
      });
      tx.objectStore('outbox').put({ ...answer('NAME', 'Rosa Quispe'), seq: 2, interviewId: 'i1' });
      tx.objectStore('versions').put({ id: 'v1', version: 1, compiled: {} });
      tx.objectStore('cases').put(aCase('c1'));
    });
    const a = uid();
    setDeviceUser(a);
    const store = await InterviewStore.open(undefined, { legacy });
    expect(await store.deviceId()).toBe('web-old-device');
    expect(await store.unsynced()).toEqual(['i1']);
    expect(await store.pending('i1')).toEqual([{ ...answer('NAME', 'Rosa Quispe'), seq: 2 }]);
    expect((await store.getCase('c1'))!.context).toEqual(aCase('c1').context);
    expect(await store.getVersion('v1')).toMatchObject({ version: 1 });
    expect(await store.getMeta('lastSync:p1')).toBe('2026-11-30T10:00:00.000Z');
    store.close();
    expect(text(await raw(userDbName(a), 'outbox'))).not.toContain('Rosa');
    // The plain copy is gone, so a second person cannot take it too.
    expect(await openExisting(legacy)).toBeNull();
    setDeviceUser(uid());
    const other = await InterviewStore.open(undefined, { legacy });
    expect(await other.all()).toEqual([]);
    other.close();
    // Opening again moves nothing twice.
    setDeviceUser(a);
    const again = await InterviewStore.open(undefined, { legacy });
    expect(await again.pending('i1')).toHaveLength(1);
    again.close();
  });

  it('keeps recordings sealed per person, and moves the old shared ones in', async () => {
    const legacy = `audio-legacy-${uid()}`;
    await new Promise<void>((resolve) => {
      const open = indexedDB.open(legacy, 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore('segments', { keyPath: ['interviewId', 'n'] });
        open.result.createObjectStore('meta');
      };
      open.onsuccess = () => {
        const tx = open.result.transaction(['segments', 'meta'], 'readwrite');
        tx.objectStore('segments').put({
          interviewId: 'i1',
          n: 0,
          durationMs: 30_000,
          // Node's Blob: the test's IndexedDB clones only that kind (a browser clones any).
          blob: new NodeBlob(['OLD-VOICE'], { type: 'audio/webm' }),
        });
        tx.objectStore('meta').put({ decided: true, granted: true, next: 1 }, 'i1');
        tx.oncomplete = () => {
          open.result.close();
          resolve();
        };
      };
    });
    const a = uid();
    setDeviceUser(a);
    const store = new IdbSegmentStore(undefined, legacy);
    await store.put({
      interviewId: 'i1',
      n: 1,
      durationMs: 1000,
      blob: new Blob(['NEW-VOICE'], { type: 'audio/webm' }),
    });
    const segs = await store.list('i1');
    expect(segs.map((s) => s.n)).toEqual([0, 1]);
    expect(await segs[0]!.blob.text()).toBe('OLD-VOICE');
    expect(await segs[1]!.blob.text()).toBe('NEW-VOICE');
    expect(segs[1]!.blob.type).toBe('audio/webm');
    expect(await store.meta('i1')).toMatchObject({ granted: true, next: 1 });
    const disk = (await raw(audioDbName(a), 'segments')) as { sealed: { ct: ArrayBuffer } }[];
    for (const r of disk) expect(new TextDecoder().decode(r.sealed.ct)).not.toMatch(/VOICE/);
    expect(await openExisting(legacy)).toBeNull();
  });
});

describe('a revoked device', () => {
  it('deletes the person’s stores and the old shared ones, and tells the server', async () => {
    const a = uid();
    setDeviceUser(a);
    const store = await InterviewStore.open(undefined, { legacy: null });
    const deviceId = await store.deviceId();
    // Unsent: a lost device's pending work goes all the same.
    await store.record('i1', [answer('A', 1)], {
      state: {},
      position: null,
      activeMs: 0,
      totalMs: 0,
    });
    store.close();
    await new IdbSegmentStore().put({
      interviewId: 'i1',
      n: 0,
      durationMs: 1,
      blob: new Blob(['x']),
    });
    await legacyDb(LEGACY_DB, () => undefined);
    const calls: { url: string; body: unknown }[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ url, body: JSON.parse(String(init.body)) });
        const revoked = url.endsWith('/devices/status');
        return new Response(JSON.stringify(revoked ? { revoked: true, offlineDays: 7 } : {}), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }),
    );
    expect(await checkDevice()).toEqual({ revoked: true, offlineDays: 7 });
    await wipeDevice(a);
    for (const name of [userDbName(a), audioDbName(a), LEGACY_DB, LEGACY_AUDIO_DB])
      expect(await openExisting(name), name).toBeNull();
    expect(calls.map((c) => [c.url, c.body])).toEqual([
      ['/api/v1/devices/status', { deviceId }],
      ['/api/v1/devices/wiped', { deviceId }],
    ]);
    // Nothing left to ask about: no database is made by asking.
    expect(await checkDevice()).toBeNull();
    expect(await openExisting(userDbName(a))).toBeNull();
  });

  it('a sync the server refuses as revoked tells the app', async () => {
    const store = await InterviewStore.open(`revoked-${uid()}`);
    await store.record('i1', [answer('A', 1)], {
      state: {},
      position: null,
      activeMs: 0,
      totalMs: 0,
    });
    const { ApiError } = await import('../src/api.js');
    const heard = vi.fn();
    window.addEventListener(DEVICE_REVOKED_EVENT, heard);
    const syncer = new Syncer(store, 'web-x', async () => {
      throw new ApiError(403, { code: 'DEVICE_REVOKED', message: 'revoked' });
    });
    await expect(syncer.flush(['i1'])).rejects.toThrow('revoked');
    expect(heard).toHaveBeenCalledTimes(1);
    window.removeEventListener(DEVICE_REVOKED_EVENT, heard);
    store.close();
  });
});

describe('opening the app offline', () => {
  const me = { user: { id: ANA, name: 'Ana' } } as unknown as Me;

  it('opens from the kept copy for the limit, then asks for a sign-in', () => {
    const now = Date.parse('2026-12-02T10:00:00Z');
    keepMe(me, now);
    expect(cachedMe(now + (DEFAULT_OFFLINE_DAYS - 1) * 86_400_000)?.user.id).toBe(ANA);
    expect(() => cachedMe(now + (DEFAULT_OFFLINE_DAYS + 1) * 86_400_000)).toThrow(OfflineTooLong);
    // The server's setting, once heard, is the limit.
    setOfflineDays(3);
    expect(() => cachedMe(now + 4 * 86_400_000)).toThrow(OfflineTooLong);
    expect(cachedMe(now + 2 * 86_400_000)?.user.id).toBe(ANA);
  });

  it('a copy kept by an older version counts from the update', () => {
    const now = Date.parse('2026-12-02T10:00:00Z');
    localStorage.setItem('wansurvey.me', JSON.stringify({ user: { id: BEA } }));
    expect(cachedMe(now)?.user.id).toBe(BEA);
    expect(cachedMe(now + 2 * 86_400_000)?.user.id).toBe(BEA);
    expect(() => cachedMe(now + 30 * 86_400_000)).toThrow(OfflineTooLong);
  });
});
