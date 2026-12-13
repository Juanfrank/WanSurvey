import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { settleClosedProject } from '../src/interview/device.js';
import { InterviewStore, unsentVisits, type DeviceCase } from '../src/interview/store.js';
import { recordVisitIn, sendVisits, type VisitsReply } from '../src/interview/visits.js';

let dbN = 0;
const AT = new Date('2026-12-13T15:00:00.000Z');
const minutes = (n: number) => new Date(AT.getTime() + n * 60_000);

const deviceCase = (caseId: string, over: Partial<DeviceCase> = {}): DeviceCase => ({
  caseId,
  projectId: 'p',
  projectName: 'Hogares',
  externalId: caseId.toUpperCase(),
  context: { case: { address: 'Calle 1' } },
  questionnaireVersionId: 'v1',
  interviewId: null,
  status: 'ready',
  disposition: null,
  problem: null,
  downloadedAt: AT.toISOString(),
  capi: { gps: 'off', gpsNotice: '', maxVisits: 3 },
  ...over,
});

async function holding(...cases: DeviceCase[]) {
  const store = await InterviewStore.open(`visits-${++dbN}`);
  await store.putVersion({ id: 'v1', version: 1, compiled: {} });
  for (const c of cases) await store.putCase(c);
  return store;
}

describe('visits without an interview on the device', () => {
  it('are kept on the device with no connection, and a closing one stops the case', async () => {
    const store = await holding(deviceCase('h1'), deviceCase('h2'));
    const v = await recordVisitIn(store, 'h1', { outcome: 'nobody_home', note: ' Perro ' }, AT);
    expect(v).toMatchObject({ outcome: 'nobody_home', note: 'Perro', sent: false });
    expect(await store.getCase('h1')).toMatchObject({ status: 'ready', visits: [v] });
    // A refusal at the door: the case waits to be sent, and takes no other visit meanwhile.
    await recordVisitIn(store, 'h2', { outcome: 'refusal' }, AT);
    expect(await store.getCase('h2')).toMatchObject({ status: 'queued', disposition: 'REFUSAL' });
    await expect(recordVisitIn(store, 'h2', { outcome: 'nobody_home' }, AT)).rejects.toMatchObject({
      code: 'CASE_NOT_READY',
    });
    // What was not sent is never thrown away.
    await expect(store.purgeProject('p')).rejects.toMatchObject({ code: 'UNSENT_ON_DEVICE' });
    await expect(store.clearAll()).rejects.toMatchObject({ code: 'UNSENT_ON_DEVICE' });
    store.close();
  });

  it('ask the time of an appointment, not one already past, and stop at the last visit allowed', async () => {
    const store = await holding(
      deviceCase('h1', { capi: { gps: 'off', gpsNotice: '', maxVisits: 2 } }),
    );
    await expect(recordVisitIn(store, 'h1', { outcome: 'appointment' }, AT)).rejects.toMatchObject({
      code: 'VISIT_TIME_REQUIRED',
    });
    await expect(
      recordVisitIn(
        store,
        'h1',
        { outcome: 'appointment', appointmentAt: minutes(-5).toISOString() },
        AT,
      ),
    ).rejects.toMatchObject({ code: 'VISIT_TIME_PAST' });
    // Only an appointment or someone away keeps a time.
    const a = await recordVisitIn(
      store,
      'h1',
      { outcome: 'nobody_home', appointmentAt: minutes(60).toISOString() },
      AT,
    );
    expect(a.appointmentAt).toBeNull();
    // The second of two visits: waiting to be sent, the server decides.
    await recordVisitIn(store, 'h1', { outcome: 'nobody_home' }, minutes(30));
    expect(await store.getCase('h1')).toMatchObject({ status: 'queued' });
    store.close();
  });

  it('are sent oldest first, then marked sent; a case the server closed is done', async () => {
    const store = await holding(deviceCase('h1'), deviceCase('h2'), deviceCase('h3'));
    const late = await recordVisitIn(store, 'h1', { outcome: 'nobody_home' }, minutes(30));
    const early = await recordVisitIn(store, 'h2', { outcome: 'refusal' }, minutes(10));
    const send = vi.fn(async (_p: string, _body: unknown): Promise<VisitsReply> => ({
      results: {
        [late.id]: { disposition: 'NOBODY_HOME', final: false },
        [early.id]: { disposition: 'REFUSAL', final: true },
      },
      errors: {},
    }));
    expect(await sendVisits(store, 'p', 'dev', send)).toEqual({
      sent: 2,
      closed: 1,
      problems: {},
    });
    expect(send).toHaveBeenCalledTimes(1);
    const body = send.mock.calls[0]![1] as { deviceId: string; visits: { id: string }[] };
    expect(body.deviceId).toBe('dev');
    expect(body.visits.map((v) => v.id)).toEqual([early.id, late.id]);
    expect(body.visits[0]).toEqual({
      id: early.id,
      caseId: 'h2',
      outcome: 'refusal',
      at: minutes(10).toISOString(),
    });
    expect(await store.getCase('h1')).toMatchObject({ status: 'ready', disposition: null });
    expect(unsentVisits((await store.getCase('h1'))!)).toEqual([]);
    expect(await store.getCase('h2')).toMatchObject({ status: 'done', disposition: 'REFUSAL' });
    // Nothing left to send: no request.
    expect(await sendVisits(store, 'p', 'dev', send)).toEqual({ sent: 0, closed: 0, problems: {} });
    expect(send).toHaveBeenCalledTimes(1);
    store.close();
  });

  it('stay unsent when the connection fails or the server refuses one, with the reason', async () => {
    const store = await holding(
      deviceCase('h1', { capi: { gps: 'off', gpsNotice: '', maxVisits: 1 } }),
      deviceCase('h2'),
    );
    const v1 = await recordVisitIn(store, 'h1', { outcome: 'respondent_away' }, AT);
    const v2 = await recordVisitIn(store, 'h2', { outcome: 'nobody_home' }, AT);
    const offline = vi.fn(async (): Promise<VisitsReply> => {
      throw new TypeError('Failed to fetch');
    });
    await expect(sendVisits(store, 'p', 'dev', offline)).rejects.toThrow('Failed to fetch');
    expect(unsentVisits((await store.getCase('h1'))!)).toHaveLength(1);
    // The server took h1's (and left the case open: the device thought it the last one) and
    // refused h2's, which waits with the reason.
    const answer = vi.fn(async (): Promise<VisitsReply> => ({
      results: { [v1.id]: { disposition: 'RESPONDENT_UNAVAILABLE', final: false } },
      errors: { [v2.id]: 'NOT_THIS_DEVICE' },
    }));
    expect(await sendVisits(store, 'p', 'dev', answer)).toEqual({
      sent: 1,
      closed: 0,
      problems: { h2: 'NOT_THIS_DEVICE' },
    });
    expect(await store.getCase('h1')).toMatchObject({
      status: 'ready',
      disposition: 'RESPONDENT_UNAVAILABLE',
      problem: null,
    });
    const h2 = (await store.getCase('h2'))!;
    expect(h2.problem).toBe('NOT_THIS_DEVICE');
    expect(unsentVisits(h2).map((v) => v.id)).toEqual([v2.id]);
    // A closed project keeps it on the device too.
    const checkin = vi.fn(async () => ({ checkedIn: [] }));
    expect(await settleClosedProject(store, 'p', 'dev', AT.toISOString(), checkin)).toMatchObject({
      removed: 0,
      kept: 1,
    });
    expect(checkin).not.toHaveBeenCalled();
    store.close();
  });
});
