/* global __ENV */
// CAWI: web respondents coming through the open link, each with an address of their own: open the
// link, start, send the answers, submit. 50 completes a second by default (spec §11);
// PROFILE=ramp raises the rate step by step to find where the deployment stops keeping up.
import { summaryTrendStats, thresholds } from './lib.js';
import { cawiStep, respondentNumber } from './roles.js';

const RATE = Number(__ENV.RATE ?? 50);

const scenarios = {
  burst: {
    executor: 'constant-arrival-rate',
    rate: RATE,
    timeUnit: '1s',
    duration: __ENV.DURATION ?? '2m',
    preAllocatedVUs: 200,
    maxVUs: 600,
  },
  ramp: {
    executor: 'ramping-arrival-rate',
    startRate: 10,
    timeUnit: '1s',
    preAllocatedVUs: 300,
    maxVUs: 1500,
    stages: [25, 50, 75, 100, 125, 150].map((target) => ({ target, duration: '30s' })),
  },
};
const profile = __ENV.PROFILE ?? 'burst';

export const options = {
  scenarios: { [profile]: scenarios[profile] },
  summaryTrendStats,
  thresholds: { ...thresholds, completes_failed: ['count<1'] },
};

export default function () {
  cawiStep(respondentNumber());
}
