/* global __ENV, open */
// What one simulated person does in one iteration, for each way people reach the API. The
// scenario files (cati.js, capi.js, cawi.js, smoke.js, spike.js, field-day.js) only choose who
// runs it and at what pace. `users.json` is written by `pnpm --filter @wansurvey/api db:load-setup`.
import http from 'k6/http';
import { check, sleep } from 'k6';
import exec from 'k6/execution';
import { Counter, Trend } from 'k6/metrics';
import {
  capiStart,
  catiAnswered,
  cawiSubmit,
  cawiSync,
  deviceSubmit,
  deviceSync,
  uuid,
} from './flows.js';
import { API, expect, ipFor, post, signIn } from './lib.js';

/** The organisation, project and accounts the setup made; read once, at init. */
export const loadData = () => JSON.parse(open(__ENV.USERS ?? './users.json'));

const queueEmpty = new Counter('cati_queue_empty');
const catiCompletes = new Counter('cati_completes');
const capiCompletes = new Counter('capi_completes');
const completeTime = new Trend('complete_duration', true);
const completesFailed = new Counter('completes_failed');
const noPerson = new Counter('vus_without_person');

/**
 * The account a virtual user works as, chosen once per VU. A scenario of its own (cati.js,
 * capi.js) can use the VU number; when several scenarios share the test, VU numbers are handed
 * out across all of them, so the person is the scenario's iteration number at the VU's first
 * iteration instead: unique within the scenario, and 0…N−1 when its VUs start together
 * (constant-vus). A VU left without a person (more VUs than accounts) idles and is counted.
 */
export function personOf(me, list, byScenario) {
  if (me.person === undefined) {
    const i = byScenario ? exec.scenario.iterationInTest : exec.vu.idInTest - 1;
    me.person = i < list.length ? i : -1;
    if (me.person < 0) noPerson.add(1);
  }
  return me.person < 0 ? null : list[me.person];
}

const OTHER = ['no_answer', 'busy', 'voicemail', 'refusal'];

/**
 * CATI: a telephone interviewer. Signs in once, then: next case, "dial" for a few seconds,
 * outcome; half answer, and that interview is started, synced and submitted.
 */
export function catiStep(me, user, data) {
  if (!me.headers) {
    me.n = 0;
    me.headers = signIn(user.email, data.password, ipFor(me.id));
    if (!me.headers) return sleep(10);
    me.device = `k6-phone-${me.id}`;
  }
  const { headers } = me;
  const next = post(`/projects/${data.projectId}/cati/next`, headers, {}, 'next');
  if (next.status === 204) {
    queueEmpty.add(1);
    return sleep(5);
  }
  if (!expect(next, 'next case')) return sleep(5);
  const attempt = next.json('attempt.id');
  sleep(2 + Math.random() * 4); // dialling and ringing
  me.n += 1;
  const n = me.id * 10000 + me.n;
  if (Math.random() < 0.5) {
    const id = uuid();
    const answered = post(
      `/cati/attempts/${attempt}/outcome`,
      headers,
      catiAnswered(id, me.device, data.questionnaireId),
      'outcome',
    );
    if (!expect(answered, 'answered')) return;
    sleep(3 + Math.random() * 4); // the conversation
    const sync = post('/interviews/sync', headers, deviceSync(me.device, id, n), 'sync');
    if (!check(sync, { synced: (r) => r.status === 200 && r.json(`acks.${id}`) === 3 })) return;
    const submit = post(`/interviews/${id}/submit`, headers, deviceSubmit(me.device), 'submit');
    if (expect(submit, 'submitted')) catiCompletes.add(1);
  } else {
    expect(
      post(
        `/cati/attempts/${attempt}/outcome`,
        headers,
        { outcome: OTHER[n % OTHER.length] },
        'outcome',
      ),
      'outcome recorded',
    );
  }
  sleep(1 + Math.random() * 2); // wrap-up
}

/**
 * CAPI: a tablet working offline. Signs in, downloads the interviewer's cases (checkout), then
 * one interview at a time: the sync that creates it, a second sync, the submission. `pace`
 * scales the time spent on the device (1 as in the field; `CAPI_PACE`). Returns false once every
 * case of the tablet is done.
 */
export function capiStep(me, user, data, pace = Number(__ENV.CAPI_PACE ?? 1)) {
  if (!me.headers) {
    me.done = 0;
    me.headers = signIn(user.email, data.password, ipFor(me.id));
    if (!me.headers) {
      sleep(10);
      return true;
    }
    me.device = `k6-tablet-${me.id}`;
    const co = post(
      `/projects/${data.projectId}/capi/checkout`,
      me.headers,
      { deviceId: me.device, caseIds: user.caseIds, questionnaireId: data.questionnaireId },
      'checkout',
    );
    if (!expect(co, 'checked out')) {
      me.headers = null;
      sleep(10);
      return true;
    }
    me.cases = co.json('cases').map((c) => ({
      id: c.caseId,
      versionId: c.questionnaireVersionId,
    }));
  }
  const next = me.cases[me.done];
  if (!next) return false;
  const { headers, device } = me;
  const id = uuid();
  const n = me.id * 10000 + me.done;
  sleep(pace * (5 + Math.random() * 10)); // the conversation, on the device
  const start = capiStart(next.id, next.versionId);
  const first = post('/interviews/sync', headers, deviceSync(device, id, n, start), 'sync');
  if (!expect(first, 'created by sync')) return true;
  sleep(pace * (2 + Math.random() * 3));
  const again = post('/interviews/sync', headers, deviceSync(device, id, n), 'sync');
  if (!expect(again, 'synced again')) return true;
  const submit = post(`/interviews/${id}/submit`, headers, deviceSubmit(device), 'submit');
  if (expect(submit, 'submitted')) {
    capiCompletes.add(1);
    me.done += 1;
  }
  return true;
}

/**
 * CAWI: one web respondent through the open link, with an address of their own: open the link,
 * start, send the answers, submit. `n` makes the address and the answers differ per respondent.
 */
export function cawiStep(n, slug = __ENV.SLUG ?? 'load-open') {
  const headers = { 'content-type': 'application/json', 'x-forwarded-for': ipFor(n) };
  const t0 = Date.now();
  const opened = http.post(`${API}/public/o/${slug}/start`, '{}', {
    headers,
    tags: { step: 'open' },
  });
  if (!expect(opened, 'opened')) return completesFailed.add(1);
  const token = opened.json('token');
  const device = `k6-browser-${n}`;
  const start = http.get(`${API}/public/s/${token}?device=${device}`, {
    headers,
    tags: { step: 'start' },
  });
  if (!expect(start, 'started')) return completesFailed.add(1);
  const sync = http.post(`${API}/public/s/${token}/sync`, JSON.stringify(cawiSync(device, n)), {
    headers,
    tags: { step: 'sync' },
  });
  if (!expect(sync, 'synced')) return completesFailed.add(1);
  const submit = http.post(`${API}/public/s/${token}/submit`, JSON.stringify(cawiSubmit(device)), {
    headers,
    tags: { step: 'submit' },
  });
  if (!expect(submit, 'submitted')) return completesFailed.add(1);
  completeTime.add(Date.now() - t0);
}

/** A number unique to this iteration over the whole test, for CAWI respondents. */
export const respondentNumber = () => exec.vu.idInTest * 100000 + exec.vu.iterationInInstance;
