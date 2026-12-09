/* global __ENV */
// Spike test: the worst minute of a field day. An invitation mailing makes web respondents jump
// from a trickle to a flood in ten seconds, and at that same moment the telephone shift starts:
// every interviewer signs in together. Then the flood stops and the run watches the recovery.
//
// Phases (BASE_RATE and PEAK_RATE respondents a second):
//   0:00–0:30 trickle · 0:30–0:40 rise · 0:40–1:40 peak (+ shift starts at 0:30) ·
//   1:40–1:50 fall · 1:50–2:50 recovery.
// Load shedding (503 with Retry-After) during the peak is expected beyond capacity; the run
// fails if more than MAX_FAILED of all requests fail (5 % by default) or the targets are missed.
import exec from 'k6/execution';
import { summaryTrendStats, thresholds } from './lib.js';
import { catiStep, cawiStep, loadData, personOf, respondentNumber } from './roles.js';

const DATA = loadData();
const BASE_RATE = Number(__ENV.BASE_RATE ?? 5);
const PEAK_RATE = Number(__ENV.PEAK_RATE ?? 150);
const SHIFT = Math.min(Number(__ENV.SHIFT ?? DATA.cati.length), DATA.cati.length);

const scenarios = {
  mailing: {
    executor: 'ramping-arrival-rate',
    exec: 'respondent',
    startRate: BASE_RATE,
    timeUnit: '1s',
    preAllocatedVUs: 300,
    maxVUs: 1500,
    stages: [
      { target: BASE_RATE, duration: '30s' },
      { target: PEAK_RATE, duration: '10s' },
      { target: PEAK_RATE, duration: '1m' },
      { target: BASE_RATE, duration: '10s' },
      { target: BASE_RATE, duration: '1m' },
    ],
  },
};
if (SHIFT > 0) {
  // Every interviewer at once, from the start of the rise to the end of the recovery.
  scenarios.shift = {
    executor: 'constant-vus',
    exec: 'interviewer',
    vus: SHIFT,
    startTime: '30s',
    duration: '2m20s',
    gracefulStop: '30s',
  };
}

export const options = {
  scenarios,
  summaryTrendStats,
  thresholds: {
    ...thresholds,
    http_req_failed: [`rate<${Number(__ENV.MAX_FAILED ?? 0.05)}`],
    'http_req_duration{step:next}': ['p(95)<800'],
    'http_req_duration{step:outcome}': ['p(95)<800'],
  },
};

const me = {};

export function respondent() {
  cawiStep(respondentNumber());
}

export function interviewer() {
  me.id ??= exec.vu.idInTest;
  const user = personOf(me, DATA.cati, true);
  if (user) catiStep(me, user, DATA);
}
