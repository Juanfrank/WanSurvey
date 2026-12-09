/* global __ENV, __VU */
// CATI: telephone interviewers working the call queue. Each signs in once, then loops: ask for
// the next case, "dial" for a few seconds, record the outcome; when someone answers, the
// interview is started, its answers synced and submitted (roles.js). `users.json` is written by
// `pnpm --filter @wansurvey/api db:load-setup`.
import { summaryTrendStats, thresholds } from './lib.js';
import { catiStep, loadData, personOf } from './roles.js';

const DATA = loadData();
const VUS = Math.min(Number(__ENV.VUS ?? DATA.cati.length), DATA.cati.length);

export const options = {
  scenarios: {
    cati: {
      executor: 'ramping-vus',
      startVUs: 0,
      stages: [
        { target: VUS, duration: __ENV.RAMP ?? '30s' },
        { target: VUS, duration: __ENV.DURATION ?? '3m' },
      ],
      gracefulRampDown: '30s',
    },
  },
  summaryTrendStats,
  thresholds: {
    ...thresholds,
    'http_req_duration{step:next}': ['p(95)<800'],
    'http_req_duration{step:outcome}': ['p(95)<800'],
  },
};

const session = {};

export default function () {
  const me = (session[__VU] ??= { id: __VU });
  const user = personOf(me, DATA.cati, false);
  if (user) catiStep(me, user, DATA);
}
