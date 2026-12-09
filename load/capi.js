/* global __ENV, __VU */
// CAPI: tablets working offline. Each interviewer signs in, downloads their cases to the device
// (checkout), and then, one interview at a time, syncs what was answered on the device (the
// interview is created by that sync) and submits it. A tablet also syncs on its own rhythm, so
// every iteration sends a second sync before the submission.
import { sleep } from 'k6';
import { summaryTrendStats, thresholds } from './lib.js';
import { capiStep, loadData, personOf } from './roles.js';

const DATA = loadData();
const VUS = Math.min(Number(__ENV.VUS ?? DATA.capi.length), DATA.capi.length);

export const options = {
  scenarios: {
    capi: {
      executor: 'ramping-vus',
      startVUs: 0,
      // Everyone signs in within the first 30 s, as at the start of a field day.
      stages: [
        { target: VUS, duration: __ENV.RAMP ?? '30s' },
        { target: VUS, duration: __ENV.DURATION ?? '3m' },
      ],
      gracefulRampDown: '30s',
    },
  },
  summaryTrendStats,
  thresholds: { ...thresholds, 'http_req_duration{step:checkout}': ['p(95)<2000'] },
};

const session = {};

export default function () {
  const me = (session[__VU] ??= { id: __VU });
  const user = personOf(me, DATA.capi, false);
  if (user && !capiStep(me, user, DATA)) sleep(30); // every case of the tablet is done
}
