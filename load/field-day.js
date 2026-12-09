/* global __ENV */
// A field day in every mode at once, in one run: telephone interviewers on the call queue,
// tablets syncing and submitting, and web respondents at a steady rate, all against the same
// database. The totals and the targets are those of the three together; k6 tags each request
// with its scenario (cati, capi, cawi), so the summary can be split by it.
//
// CATI_VUS and CAPI_VUS (all accounts by default), CAWI_RATE (20 a second), DURATION (5m).
// Each mode's interviewers start together (constant-vus), as at the start of a shift.
import { sleep } from 'k6';
import exec from 'k6/execution';
import { summaryTrendStats, thresholds } from './lib.js';
import { capiStep, catiStep, cawiStep, loadData, personOf, respondentNumber } from './roles.js';

const DATA = loadData();
const DURATION = __ENV.DURATION ?? '5m';
const upTo = (n, list) => Math.min(Number(n ?? list.length), list.length);
const CATI_VUS = upTo(__ENV.CATI_VUS, DATA.cati);
const CAPI_VUS = upTo(__ENV.CAPI_VUS, DATA.capi);
const CAWI_RATE = Number(__ENV.CAWI_RATE ?? 20);

const scenarios = {};
if (CATI_VUS > 0) {
  scenarios.cati = {
    executor: 'constant-vus',
    exec: 'cati',
    vus: CATI_VUS,
    duration: DURATION,
    gracefulStop: '30s',
  };
}
if (CAPI_VUS > 0) {
  scenarios.capi = {
    executor: 'constant-vus',
    exec: 'capi',
    vus: CAPI_VUS,
    duration: DURATION,
    gracefulStop: '30s',
  };
}
if (CAWI_RATE > 0) {
  scenarios.cawi = {
    executor: 'constant-arrival-rate',
    exec: 'cawi',
    rate: CAWI_RATE,
    timeUnit: '1s',
    duration: DURATION,
    preAllocatedVUs: Math.max(20, CAWI_RATE * 4),
    maxVUs: Math.max(100, CAWI_RATE * 12),
  };
}

export const options = {
  scenarios,
  summaryTrendStats,
  thresholds: {
    ...thresholds,
    'http_req_duration{step:next}': ['p(95)<800'],
    'http_req_duration{step:outcome}': ['p(95)<800'],
    'http_req_duration{step:checkout}': ['p(95)<2000'],
    vus_without_person: ['count==0'],
  },
};

const me = {};

export function cati() {
  me.id ??= exec.vu.idInTest;
  const user = personOf(me, DATA.cati, true);
  if (user) catiStep(me, user, DATA);
  else sleep(30);
}

export function capi() {
  me.id ??= exec.vu.idInTest;
  const user = personOf(me, DATA.capi, true);
  if (!user) return sleep(30);
  if (!capiStep(me, user, DATA)) sleep(30); // every case of the tablet is done
}

export function cawi() {
  cawiStep(respondentNumber());
}
