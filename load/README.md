# Load tests (k6)

Scenarios for the three ways people reach the API, alone or together, run on demand (not in CI):

| File           | Who                                        | What it does                                                                                                                                                                                                     |
| -------------- | ------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `cawi.js`      | Web respondents                            | Open link, start, send the answers, submit; a constant rate (50 a second) or a ramp (`PROFILE=ramp`).                                                                                                            |
| `cati.js`      | Telephone interviewers                     | Sign in once; next case, "dial", outcome. Half answer: interview started, synced and submitted.                                                                                                                  |
| `capi.js`      | Face-to-face interviewers (tablets)        | Sign in once, download the cases (checkout); interviews created by the sync, synced again, submitted.                                                                                                            |
| `smoke.js`     | One of each                                | One telephone interviewer works two cases, one tablet sends two interviews, one web respondent completes three times. Any failure fails the run: a check after each deployment.                                  |
| `spike.js`     | Web respondents and telephone interviewers | An invitation mailing: respondents jump from 5 to 150 a second in ten seconds, hold a minute, then fall back; every telephone interviewer signs in at the start of the rise. The last minute shows the recovery. |
| `field-day.js` | All three modes at once                    | CATI, CAPI and CAWI as three scenarios of one run, against the same database: the totals of a real field day, in one summary.                                                                                    |

What each person does is in `roles.js`; the scenario files only choose who runs it and at what
pace.

`flows.js` holds the bodies of the requests. They are played against the real API by
`apps/api/test/mssql/load-flows-http.test.ts`, so a change in the API that would break these
scenarios breaks that test first.

## 1. A database

A development database with the migrations applied (`pnpm --filter @wansurvey/api db:migrate`),
or a staging copy. **Never production**: the setup adds an organisation and accounts.

## 2. Data

From the repository root, with the owner connection string of the database:

```bash
DATABASE_ADMIN_URL='mssql://sa:…@localhost:1433/wansurvey?trustServerCertificate=true' \
  pnpm --filter @wansurvey/api db:load-setup
```

It creates an organisation with one project (CATI, CAPI and CAWI), a three-question
questionnaire, the open link `load-open`, 50 telephone interviewers with 200 cases each (all with
a phone number) and 150 face-to-face interviewers with 10 cases each, and writes `load/users.json`
(git-ignored). Ordinary accounts, password `load-password-123`: nothing is turned off. Change the
amounts with `LOAD_CATI_USERS`, `LOAD_CAPI_USERS`, `LOAD_CATI_CASES`, `LOAD_CAPI_CASES`,
`LOAD_PASSWORD` and `LOAD_SLUG`. Every run adds a new organisation.

## 3. The API under test

Start it as for development (or point `BASE` at staging). Three settings matter for a test whose
virtual users all come from one machine:

- `RATE_LIMIT_PER_IP`: raise it (the default is 5000 a minute). Each simulated person sends their
  own `X-Forwarded-For`, which the API reads with `TRUST_PROXY_HOPS=1` (the default), so the limits
  per address apply to each of them, as in the field. If the deployment's proxy overwrites that
  header, spread the load generators instead.
- `RATE_LIMIT_PER_IP_TOTAL`: requests a minute from one address over all routes together (1200 by
  default); raise it or set `0` the same way.
- `LOGIN_RATE_LIMIT`: per address too; the default (10 a minute) is enough with the header above.
- `MAX_CONCURRENT_REQUESTS`: leave it unset (5 × `DB_POOL_MAX`) to see load shedding (503 with `Retry-After`) or set
  `0` to measure the database alone.

Jobs (e-mail, dashboards, exports) need the worker, or run in the API process without Redis.

## 4. Run

```bash
cd load
k6 run -e BASE=http://localhost:3000 cati.js          # 50 phones, 30 s ramp, 3 minutes
k6 run -e BASE=http://localhost:3000 capi.js          # 150 tablets
k6 run -e BASE=http://localhost:3000 cawi.js          # 50 completes a second for 2 minutes
k6 run -e PROFILE=ramp cawi.js                         # 10 → 150 a second, to find the knee
k6 run -e VUS=20 -e DURATION=1m cati.js                # fewer people, shorter
k6 run -e DEBUG=1 cati.js                              # print the body of a failed request
k6 run -e BASE=https://staging.example.org smoke.js    # one of each, a minute: after a deployment
k6 run spike.js                                         # mailing spike + shift start, about 3 minutes
k6 run -e PEAK_RATE=300 -e SHIFT=0 spike.js            # a bigger spike, web respondents only
k6 run field-day.js                                     # every mode at once, 5 minutes
k6 run -e CAWI_RATE=50 -e CAPI_VUS=50 -e DURATION=15m field-day.js
```

**Smoke** needs the setup data like the others; its tablet spends a tenth of the usual time "on
the device" (`CAPI_PACE`, 0.1 here, 1 elsewhere). It fails on any failed check or request, so it
can gate a deployment.

**Spike** (`spike.js`): `BASE_RATE` (5) and `PEAK_RATE` (150) respondents a second; `SHIFT`
interviewers sign in at 0:30, when the rise starts (all accounts by default, `0` for none). Load
shedding (503 with `Retry-After`) at the peak is expected beyond capacity, so the run allows up to
`MAX_FAILED` failed requests (0.05); read the recovery minute in the time series: answers should
be back under the targets within seconds of the fall.

**Field day** (`field-day.js`): `CATI_VUS` and `CAPI_VUS` (all accounts by default), `CAWI_RATE`
(20 a second) and `DURATION` (5m). Each mode's interviewers start together, as at the start of a
shift. k6 tags every request with its scenario, so an output such as `--out json=…` splits the
numbers by mode. When several scenarios share a run, k6 numbers the
virtual users across all of them, so the account a VU works as is the scenario's iteration number
at its first iteration; a VU left without an account (more VUs than accounts) idles and is counted
in `vus_without_person`, which must stay at 0.

`users.json` is read from this folder; `-e USERS=path` points to another. A CATI virtual user stops
when its 200 cases are gone (`cati_queue_empty` counts the empty answers); a tablet stops when its
10 cases are done. Make more with `LOAD_CATI_CASES` / `LOAD_CAPI_CASES` for longer runs.

## Reading the result

Targets (spec §11): p95 under 800 ms for `next`, `outcome`, `sync` and `submit`; sign-in under
2 s; failed requests under 1 %. A threshold that fails makes k6 exit with an error. Also look at:

- **503** answers: load shedding at `MAX_CONCURRENT_REQUESTS`. Normal beyond the limit, a sign of
  too little capacity below it.
- **Database**: connections in use against `DB_POOL_MAX` and `DB_WORKER_POOL_MAX`, and waits
  (`sys.dm_exec_requests`); the CATI queue and the CAPI sync are the heavy writers.
- **Worker**: jobs waiting after the test (statistics and BI refresh); the queue should be empty
  within a minute.

Record each run (date, size of the deployment, numbers) where the team keeps its results.
