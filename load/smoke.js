/* global __ENV */
// Smoke test: one person of each kind, a few times each, to check that a deployment answers
// before anything heavier (and after each deployment). One telephone interviewer works two
// cases, one tablet downloads its cases and sends two interviews, one web respondent completes
// three times. Any failed check or request fails the run.
import exec from 'k6/execution';
import { summaryTrendStats, thresholds } from './lib.js';
import { capiStep, catiStep, cawiStep, loadData, personOf, respondentNumber } from './roles.js';

const DATA = loadData();
const once = (iterations) => ({
  executor: 'per-vu-iterations',
  vus: 1,
  iterations,
  maxDuration: '2m',
});

export const options = {
  scenarios: {
    cati: { ...once(2), exec: 'cati' },
    // The first iteration downloads the cases and sends one interview; then one more.
    capi: { ...once(2), exec: 'capi' },
    cawi: { ...once(3), exec: 'cawi' },
  },
  summaryTrendStats,
  thresholds: {
    ...thresholds,
    checks: ['rate==1'],
    http_req_failed: ['rate==0'],
    vus_without_person: ['count==0'],
  },
};

const me = {};

export function cati() {
  me.id ??= exec.vu.idInTest;
  const user = personOf(me, DATA.cati, true);
  if (user) catiStep(me, user, DATA);
}

export function capi() {
  me.id ??= exec.vu.idInTest;
  const user = personOf(me, DATA.capi, true);
  // The time on the device is cut to a tenth: this checks the requests, not the pace.
  if (user) capiStep(me, user, DATA, Number(__ENV.CAPI_PACE ?? 0.1));
}

export function cawi() {
  cawiStep(respondentNumber());
}
