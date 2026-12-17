# Operations

How to run WanSurvey in production: what runs, how it is configured, and the routine tasks.

## What runs

| Process    | Image / command                                        | Scale                          | Needs                     |
| ---------- | ------------------------------------------------------ | ------------------------------ | ------------------------- |
| Web        | `apps/web/Dockerfile` (nginx, port 8080)               | 2+ behind the load balancer    | —                         |
| API        | `apps/api/Dockerfile`, `node dist/main.js` (port 3000) | 2+                             | SQL Server, Redis         |
| Worker     | same image, `node dist/worker.js`                      | 1–2 (jobs are taken once each) | SQL Server, Redis         |
| SQL Server | Azure SQL Database or SQL Server 2022                  | per the service tier           | encryption, daily backups |
| Redis 7    | managed service                                        | 1 (with persistence)           | —                         |

TLS terminates at the load balancer, which sends `/` to the web containers. nginx serves the app with its security headers and proxies `/api/` to the API, so the session cookie stays first-party. Server-Sent Events (`/api/v1/projects/:id/live`) need proxy buffering off and a long read timeout; `infra/nginx/templates/default.conf.template` sets both, and a load balancer in front needs an idle timeout above 30 s.

On Azure App Service, see [`azure.md`](azure.md). `docker compose --profile full up` runs the whole stack locally (SQL Server, Redis, API, worker, web on http://localhost:8080; the API's port 3000 only on this machine).

### Proxies and timeouts

Every limit per address (sign-in, respondents, open links) reads the client's address from `X-Forwarded-For`, trusting as many proxies as `TRUST_PROXY_HOPS` says. Count each proxy that adds to that header between the client and the API: with too few, every user counts as the nearest proxy and the whole installation shares one allowance (429 for everyone in the field); with too many, a client can write the address it likes. Only the proxies may reach the API's port: one that clients reach directly lets them write their own address whatever the setting.

| Deployment                                                          | Proxies in front of the API               | `TRUST_PROXY_HOPS` |
| ------------------------------------------------------------------- | ----------------------------------------- | ------------------ |
| App Service from the zip (`main.bicep`, docs/appservice-zip.md)     | App Service's front end                   | 1                  |
| `docker compose --profile full`                                     | nginx (the web container)                 | 1                  |
| Load balancer → nginx → API (the table above)                       | load balancer, nginx                      | 2                  |
| nginx and the API in one App Service (sidecar, `localhost:3000`)    | App Service's front end, nginx            | 2                  |
| nginx in one App Service, proxying to an API App Service of its own | front end, nginx, the API app's front end | 3                  |

To check, sign in from outside and look at the latest sign-in in the audit log: the address must be your own public one, not a private address (10.x, 172.16-31.x, 192.168.x, 169.254.x) of a proxy.

The timeouts along the way, shortest first, so that the API, not a proxy, decides how a slow request ends:

| Where                                                      | Value                                                                          |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------ |
| API: whole request received (`HTTP_REQUEST_TIMEOUT_MS`)    | 300 s; 200 s on App Service (checked every 30 s), then 408                     |
| nginx: waiting for the API's answer (`proxy_read_timeout`) | 220 s (live dashboards: 1 h; they send a heartbeat every 15 s)                 |
| App Service's front end                                    | 230 s per request; about 240 s for an idle connection                          |
| API keep-alive (`HTTP_KEEPALIVE_MS`)                       | 65 s by default; 245 s on App Service: above the idle time of what is in front |
| nginx keep-alive with clients (`keepalive_timeout`)        | 245 s, for the same reason when a load balancer or front end is in front       |

A load balancer of your own in front of nginx or the API: keep its idle timeout below these keep-alives (Azure Load Balancer: 4 minutes by default; AWS ALB: 60 s) and above 30 s (the live dashboards).

## Configuration

API and worker read the same environment (validated at start; see `apps/api/.env.example`):

**Settings editable in the app.** Twenty of these variables are only defaults: `ORG_NAME`,
`PRIVACY_CONTACT`, `APP_HOLDER`, `MAIL_FROM`, `SMS_FROM`, `SMS_PRICE_PER_SEGMENT`, `SMS_CONFIRM_ABOVE`,
`EXPORT_RETENTION_DAYS`, `SESSION_IDLE_MINUTES`, `SESSION_ABSOLUTE_HOURS`, `REAUTH_MAX_AGE_MINUTES`,
`LOGIN_LOCK_AFTER`, `LOGIN_LOCK_MINUTES`, `OFFLINE_SIGNIN_DAYS`, `GEOCODER_EMAIL`, `VAPID_SUBJECT`,
and the limits `OPEN_LINK_DAILY_STARTS`, `IMPORT_MAX_ROWS`, `IMPORT_MAX_MB` and `GEOCODE_MAX`, whose
variable is also the most the app may set. _Administración › Ajustes de la instalación_ changes them
(with one organisation its administrators; with several, only `INSTALLATION_OPERATORS`); a saved
value wins over the variable, reaches the API and the worker within a minute without a restart, and is
audited (`app.installation_settings_changed`). It is kept in `app_settings` (key `installation`);
clearing a value there, or deleting that row, brings the variable back. The ranges the app accepts
are narrower than some variables allow (sessions idle 5–720 minutes, at most 168 hours, recent
sign-in 1–60 minutes, lock after 3–20 attempts, offline 1–30 days, export files 1–3650 days); the
variables keep their own ranges (`LOGIN_LOCK_AFTER=0` and `EXPORT_RETENTION_DAYS=0` still mean never).
Uploads stop at the deployment's `IMPORT_MAX_MB`; a lower value set in the app is checked after.

| Variable                                                                      | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| --------------------------------------------------------------------          | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                                | Restricted role `wansurvey_app` (row-level security applies)                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `DATABASE_ADMIN_URL`                                                          | Owner role, for migrations only                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `ENCRYPTION_KEY`                                                              | 32 bytes, base64. Encrypts TOTP secrets, SSO secrets, respondent and share tokens, personal sample fields and contacts (phones, e-mails, addresses). **Losing it loses that data**: keep it in a secrets manager with a backup                                                                                                                                                                                                                                                                                        |
| `ENCRYPTION_KEY_PREVIOUS`                                                     | Only during a [key rotation](#rotating-the-encryption-key): the key(s) `ENCRYPTION_KEY` replaced, comma-separated, which still open what the `crypto.rekey` job has not moved yet                                                                                                                                                                                                                                                                                                                                     |
| `ENCRYPTION_INDEX_KEY`                                                        | The root of the keyed hashes (contact and name lookups, PAPI page codes, the signed ids of e-mail links). Without it `ENCRYPTION_KEY` is the root. Set it to the original `ENCRYPTION_KEY` before the first rotation, then never change it                                                                                                                                                                                                                                                                            |
| `REDIS_URL`                                                                   | Jobs and live updates. Required for the worker; `rediss://` (TLS) in production unless Redis is on the same machine                                                                                                                                                                                                                                                                                                                                                                                                   |
| `PUBLIC_URL`                                                                  | Links in e-mails; the Microsoft redirect                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `MAILER`, `SMTP_URL`, `MAIL_FROM`, `MAIL_WEBHOOK_SECRET`                      | E-mail and the bounce webhook                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `SESSION_IDLE_MINUTES`, `SESSION_ABSOLUTE_HOURS`, `LOGIN_RATE_LIMIT`          | Session and login limits                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `REAUTH_MAX_AGE_MINUTES`                                                      | How recent a sign-in must be for a sensitive action (default 10; 1–1440): Microsoft sign-in settings, API keys, webhooks, roles, exports with personal answers. Older, the person signs in again (docs/security.md, "Signing in again for sensitive actions")                                                                                                                                                                                                                                                         |
| `RATE_LIMIT_PER_IP`                                                           | Requests a minute from one address to each route, counted per route (default 5000): a ceiling against floods of one route. The ceiling over all routes together is the next one                                                                                                                                                                                                                                                                                                                                       |
| `AUTH_FAILURES_PER_IP`                                                        | Failed authentications a minute from one address (default 60; 0 off): session cookies that open no session and refused API keys. Past it 429 `TOO_MANY_REQUESTS` without asking the database; sessions and keys accepted lately go on (known to every instance with Redis)                                                                                                                                                                                                                                            |
| `RATE_LIMIT_PER_IP_TOTAL`                                                     | Requests a minute from one address over all routes (default 1200; 0 off), refused with 429 before the body is read. Raise it for a large office or call centre behind one public address (docs/concurrency.md)                                                                                                                                                                                                                                                                                                        |
| `ANALYSIS_CACHE_MB`                                                           | Memory (MB, default 256) each API process may use to keep projects' data for toplines, crosstabs, summaries and share links, least recently used first out; 0 keeps nothing. A project whose data alone is larger is read again on each request (a warning in the log at most once a minute): raise it, or the App Service plan's memory, for very large projects                                                                                                                                                     |
| `OPEN_LINK_DAILY_STARTS`                                                      | New interviews one open link starts per UTC day (default 5000), on top of 20 a minute per address; beyond it the respondent reads «this survey is not accepting more answers today» (429 `OPEN_LINK_LIMIT`). Counted in Redis when `REDIS_URL` is set, else in the process (a restart starts the day's count again)                                                                                                                                                                                                   |
| `SHUTDOWN_GRACE_MS`                                                           | Longest graceful shutdown on SIGTERM (default 25 000 ms): requests under way get up to 40 % of it, jobs up to 40 % (the worker's 80 %), then the database pool and Redis close and the process exits; past it the process exits anyway. Keep it below the platform's stop limit (`WEBSITES_CONTAINER_STOP_TIME_LIMIT` on App Service, `stop_grace_period` with Docker Compose, `terminationGracePeriodSeconds` on Kubernetes) (docs/concurrency.md, «Shutdown»)                                                       |
| `WEB_CONCURRENCY`                                                             | HTTP processes of one API instance sharing its port (`node:cluster`): a number, or `auto` for one per core; default 1. The first process migrates, then watches the workers: it starts again one that exits (exit code 1 at the fifth exit within a minute), kills one silent for longer than `WORKER_STALL_MS` (60 s; 0: never) so that it starts again, and stops them all on SIGTERM. Pools, `MAX_CONCURRENT_REQUESTS`, live stream limits and, without Redis, rate limits count per process (docs/concurrency.md) |
| `EXPORT_RATE_LIMIT`                                                           | Export requests a minute per signed-in session (default 5; 429). On top of it a person may have at most 2 exports waiting to be built (queued or running) in a project, and an organisation 10 (429 `TOO_MANY_EXPORTS`). While nothing builds them (a worker down with Redis up) the waiting ones keep counting, so an organisation stops at 10 until the worker is back                                                                                                                                              |
| `OFFLINE_SIGNIN_DAYS`                                                         | Days a device opens the app offline since its person last reached the server (default 14; docs/security.md, "Offline devices")                                                                                                                                                                                                                                                                                                                                                                                        |
| `APPLICATIONINSIGHTS_CONNECTION_STRING`, `APPLICATIONINSIGHTS_SAMPLE_PERCENT` | Telemetry to Application Insights: failures, and that share of the API requests with their SQL statements (10 %; 0: failures only). See "Monitoring"                                                                                                                                                                                                                                                                                                                                                                  |
| `SENTRY_DSN`, `OTEL_EXPORTER_OTLP_ENDPOINT`                                   | Optional error and trace export                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |

## Deploying a version

On Azure App Service from the zip (the production layout): [`docs/azure.md`](azure.md#first-deployment). With the containers:

1. Build both images from the same commit.
2. Run migrations once: `node dist/db/mssql/migrate.js` in the API image (or in the unpacked zip), with `DATABASE_ADMIN_URL` and `DATABASE_URL` set (it also keeps the restricted role up to date). Migrations are additive and run before the new code starts.
3. Roll out the API and the worker, then the web image.
4. Check `/health` (database included) and the worker's log line `Worker listening on queue wansurvey`.

Open pages keep the version they loaded: people see a banner offering the new one ("Update now" or "Later"; not during an interview), and get it anyway once they close every tab of the app. Interviewers working offline get it at their next connection.

## Background jobs

| Job                 | When                                                     | What                                                                                                                                                                                                                                                                                                                                                        |
| ------------------- | -------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `mail.dispatch`     | every 15 s                                               | Sends queued invitations and due reminders, up to 200 per organisation per run (a run starts no send after 5 minutes; what is left waits for the next). Each send is checked against the run's lease first, so two runs (a second process, a staging slot) never send the same message on purpose; e-mail is sent at least once (see `docs/concurrency.md`) |
| `stats.refresh`     | after each submission or review decision (debounced 1 s) | Recomputes one project day of `stats_daily`, then announces it to dashboards                                                                                                                                                                                                                                                                                |
| `stats.nightly`     | 02:00 UTC                                                | Recomputes all daily figures                                                                                                                                                                                                                                                                                                                                |
| `exports.build`     | on request                                               | Builds an export file page by page into export storage (up to `EXPORT_MAX_BYTES`, 2 GB)                                                                                                                                                                                                                                                                     |
| `pii.encrypt`       | at start, then hourly at :15                             | Seals personal sample fields still in plain text (for example after a field is marked personal), 1000 cases per transaction, and contacts written before they were encrypted (with their keyed hash)                                                                                                                                                        |
| `crypto.rekey`      | a minute after start, then hourly at :45                 | Seals again, under the current `ENCRYPTION_KEY` and in the current format, every value sealed with a previous key or in the former format; logs when nothing is left                                                                                                                                                                                        |
| `privacy.retention` | 02:30 UTC                                                | Removes personal data from cases past their project's retention period, and from open cases and unselected frame units of projects closed for that long; 100 cases per transaction, up to 5000 per project and night                                                                                                                                        |
| `bi.refresh`        | `BI_REFRESH_CRON` (every 6 h at :40 UTC)                 | Refreshes the analysis model, the `bi_` tables and views ([bi.md](bi.md)), when its data changed; stands aside once a frequency is set in the application                                                                                                                                                                                                   |
| `bi.tick`           | every 10 minutes                                         | Refreshes the analysis model when the frequency set in the application has passed                                                                                                                                                                                                                                                                           |
| `jobs.sweep`        | every 5 minutes                                          | Requeues exports and scanned batches left queued or abandoned by a lost worker; fails them after 3 tries (a failed batch drops its PDF); deletes scanned pages that belong to no form 30 days after their batch ended                                                                                                                                       |
| `imports.abandon`   | 03:20 UTC                                                | Abandons sample imports never committed after 24 hours, in every organisation, and drops their staged rows                                                                                                                                                                                                                                                  |
| `idempotency.sweep` | hourly at :50                                            | Deletes the `Idempotency-Key`s of creation requests (and their kept answers) older than a day, in every organisation                                                                                                                                                                                                                                        |

With Redis the schedules live in Redis and the worker writes them at each start; a schedule it does not make, because configuration turned it off (`BI_REFRESH_CRON=off`, `DISPATCH_INTERVAL_MS=0`, no `EXPORT_RETENTION_DAYS`) or a newer version dropped it, is removed then, with its next run (log line `Schedule … removed`). Workers sharing a Redis should therefore share that configuration: the last one to start decides which schedules exist.

Without Redis (App Service from a zip, `docs/appservice-zip.md`) jobs run in the API's process, on a database pool of their own (see "Pool size and concurrency"), with the same limits: `JOB_CONCURRENCY` light jobs and `HEAVY_JOB_CONCURRENCY` heavy ones at a time, three tries each (`JOB_RETRY_MS`, doubled). Every schedule in the table runs there too, on timers (cron patterns in UTC), and the start runs ("at start") with the API's start. Each scheduled run takes the SQL Server application lock `wansurvey-job:<job>` first (`sp_getapplock`, exclusive, without waiting, owned by a transaction held for the run on one pooled connection); when another process on the same database (a staging slot, a second instance) holds it, that run is skipped (logged at `debug`), and a run never overlaps the previous one in the same process. Each cron schedule's last run is recorded in `job_schedule_runs`: a run missed while no process was running (a restart or a deploy at its time) is made up once at the next start, if it is less than a day old; a schedule's first start only records it. With several HTTP processes on the instance (`WEB_CONCURRENCY`) the schedules and the start runs are armed in worker 1 only, so the instance runs each once; jobs a request queues run in the worker that took it. With Redis the worker runs the schedules through BullMQ instead, which runs each once. Failed jobs retry three times with backoff; the 500 most recent failed jobs (a week at most) are kept in Redis for inspection. Without the worker, e-mail stops, dashboards stop updating and exports stay queued; the API keeps working. Without Redis, the API still answers: jobs are not queued (submissions, exports and uploads go through; the sweeper and the nightly recompute catch up), live notices are skipped and rate limits are counted by each instance on its own (a little looser with several instances, never off).

An export or a scanned batch being built belongs to the worker that took it: the worker renews its claim every minute (`heartbeat_at` on the row), and the sweeper offers the job again only once that claim is 30 minutes old, so a job of several hours is never built twice while its worker is alive. A worker that finds its job taken by another (it was stalled for longer than that) stops and writes nothing more; the log says `Export <id> is no longer held by this worker` (or `Scanned batch <id> …`). Export files are stored under `<organisation>/<export>/<claim>/<file>`. After an erasure the analysis model is refreshed: with Redis about 10 seconds later, once for every erasure in that window; without it at once.

### Pool size and concurrency

Each process has one pool of database connections: `DB_POOL_MAX` for the API, `DB_WORKER_POOL_MAX` for the worker; without Redis the API has a second, small one for the jobs it runs (below). A request or job takes one connection for each transaction and gives it back at the end; it never holds two at once (in development and the tests a second transaction opened inside an open one fails; in production it is logged as an error).

- **Requests at once.** `MAX_CONCURRENT_REQUESTS` is five per connection of the API's pool: when not set it is 5 × `DB_POOL_MAX` (50 with the default pool of 10; the Bicep sets 60 with a pool of 12). More would only queue for a connection: beyond it the API answers 503 `BUSY` with `Retry-After` at once.
- **Waiting for a connection.** A request that finds no free connection waits up to 8 s, then answers 503 `BUSY` with `Retry-After: 2` (clients try again), never a bare 500 after 30 s. A job in the worker waits up to 60 s. A connection that cannot be opened (a failover, a refused login) is tried again every second, and the reason is logged at most every 30 s (`Cannot open a database connection: …`).
- **Failovers and transient errors.** When Azure SQL fails over or reconfigures (planned maintenance, a change of tier) or answers that it is out of resources, a transaction that failed before its COMMIT was sent runs again on another connection after about 0.2 s, 0.8 s and 2 s; so do the sign-in and key lookups (not the counting of failed attempts). Each new try is logged at `warn` (`Transient database error (error 40613); trying the transaction again in 210 ms`). When every try fails the answer is 503 `BUSY` with `Retry-After`; a job fails and is retried as usual. A failure while the COMMIT was on its way is not tried again (the work may have been saved) and answers 500 as before. Many such lines in a row outside a maintenance window point at the database tier's limits (10928/10929) or at the network.
- **Reusing connections.** An idle connection is kept 5 minutes (each new one is a TLS login), well within the half hour after which Azure SQL's gateway drops one. Before handing a connection out the pool checks it with `select 1` (one round trip) only when it sat idle more than 10 s or a statement failed on it last time; one that came back moments ago from work that went well, and whose driver saw no error or close since, is handed out at once. A connection the server closed is replaced without a round trip, as before. Errors of a pooled connection (a broken socket) are logged at `warn` (`Database connection error: …`), not printed to stderr.
- **Health.** `/health` and the worker's `WORKER_HEALTH_PORT` check the database on a connection of their own, outside the pool, and answer within 3 s: a busy pool does not make a healthy instance look dead, and a database that is down still shows as down (503).
- **Jobs in the API's process** (no Redis: App Service from a zip). Jobs have a pool of their own, never the requests': 2 × (`JOB_CONCURRENCY` + `HEAVY_JOB_CONCURRENCY`) connections (10 with the defaults: a scheduled run holds its application lock on one connection while it works on another, so every lane may need two), the worker's statement time limit (`DB_WORKER_REQUEST_TIMEOUT_MS`, 10 minutes, not a request's 30 s), a wait of up to 60 s for a connection, and sessions named `wansurvey-jobs`. So `DB_POOL_MAX` is all for requests. The rule: a job takes its connections from the jobs' pool, a request from the API's; code knows which by where it runs (a job sets a context that the database layer reads), not by a choice of its own. At most 500 jobs are kept queued or running in the process: beyond it a request that would queue one (an export) answers 503 `BUSY` with `Retry-After`, a job offered by other work is left for the sweeper or the nightly recompute (logged as `not queued`), and a scheduled run waits for its next time.
- **The worker.** Keep `JOB_CONCURRENCY` + `HEAVY_JOB_CONCURRENCY` at most `DB_WORKER_POOL_MAX` − 1, so webhooks, notices and the bus still find a connection.
- **Several HTTP processes per instance** (`WEB_CONCURRENCY` above 1): each worker process has all of the above (its `DB_POOL_MAX`, without Redis its jobs' pool, its health connection), so the API's part is multiplied by `WEB_CONCURRENCY`; the primary opens none once the workers run, and logs the instance's total at start (`2 HTTP workers: at most 42 database connections from this instance`). `MAX_CONCURRENT_REQUESTS` stays per process. Usually lower `DB_POOL_MAX` per process when raising `WEB_CONCURRENCY` ([concurrency.md](concurrency.md), "Several processes on one instance").
- **Over every instance**, the sessions are instances × (`WEB_CONCURRENCY` × (`DB_POOL_MAX` + 2 × (`JOB_CONCURRENCY` + `HEAVY_JOB_CONCURRENCY`) for the jobs of an API without Redis + 1 for the health check of each process) + `DB_WORKER_POOL_MAX` + 1 where a worker runs), twice that during a slot swap, plus one owner connection per instance at start; keep them within the database tier's limit ([concurrency.md](concurrency.md)).

Sessions are named after the process (`program_name` in `sys.dm_exec_sessions`): `wansurvey-api`, `wansurvey-worker`, `wansurvey-jobs` (jobs run by an API without Redis), `wansurvey-migrate` (migrations and the first administrator), and `wansurvey-api-health` / `wansurvey-worker-health` for the health checks.

A locked account (too many failed passwords or codes) opens by itself after `LOGIN_LOCK_MINUTES`; to open it sooner: `UPDATE users SET locked_until = NULL, failed_logins = 0 WHERE LOWER(email) = LOWER('…');`.

## Backups and restore

- SQL Server: daily full backups and point-in-time recovery (automatic on Azure SQL Database), kept 30 days, encrypted at rest. On Azure, `infra/azure/main.bicep` sets it: point-in-time restore for `sqlBackupRetentionDays` (30; Azure's own default is 7), long-term retention of full backups (`sqlLtrWeeks` 8 weekly, `sqlLtrMonths` 12 monthly, `sqlLtrYears` 0 yearly, so a year at most; 0 turns one off) and geo-redundant backup storage (`sqlBackupRedundancy=Geo`: a restore is possible in the paired region after a regional outage). Restore with `az sql db restore` (a point in time) or `az sql db ltr-backup restore` (a long-term backup), always into a new database. Backups keep erased personal data until they expire, and a restore brings it back (`docs/security.md`, "Personal data"). Test a restore every quarter into a separate database and run `pnpm --filter @wansurvey/api test:mssql` against it.
- Blob Storage (recordings, export files): on Azure, zone-redundant (`storageSku=Standard_ZRS`) with soft delete of blobs and containers for `storageSoftDeleteDays` (7): a file or container deleted by mistake is recovered in the portal (the container → **Show deleted blobs** → Undelete) or with `az storage blob undelete`.
- Redis holds only queues and pub/sub; it can be lost. Scheduled jobs are re-created when the worker starts, and a nightly recompute rebuilds the figures.
- `ENCRYPTION_KEY` (and `ENCRYPTION_INDEX_KEY`, when set) is backed up separately from the database backups. A backup taken before a key rotation needs the key of its time: keep a retired key as long as the backups it opens.

## Rotating the encryption key

Every sealed value carries the id of the key that sealed it (`v2.<key id>.…`, eight characters), so the key can change while the application runs: the new key seals, the former one still opens, and the `crypto.rekey` job moves what is left. Lookup indexes, PAPI page codes and e-mail link signatures come from a separate root (`ENCRYPTION_INDEX_KEY`) that does not change, so printed forms, links already sent and searches keep working.

1. **Once, before the first rotation**: set `ENCRYPTION_INDEX_KEY` to the current value of `ENCRYPTION_KEY` (in Key Vault, as a reference, like the key itself) and restart. Nothing changes for the data; from now on the root stays put when the key rotates. Skipping this step makes every keyed hash change with the key: searches by name and contact stop finding old rows, printed PAPI forms are refused and the open and unsubscribe links of e-mails already sent stop working.
2. Generate the new key: `openssl rand -base64 32`.
3. Set `ENCRYPTION_KEY_PREVIOUS` to the current key and `ENCRYPTION_KEY` to the new one, on the API and the worker at the same time (both read the same settings), and restart. Old values keep opening with the previous key; new values are sealed with the new one.
4. The worker runs `crypto.rekey` a minute after it starts, then every hour. It logs `Re-encryption under key <id>: N values sealed again` and, once nothing is sealed with a previous key, `Re-encryption complete: … ENCRYPTION_KEY_PREVIOUS can be removed`. A value that cannot be opened (a key missing from `ENCRYPTION_KEY_PREVIOUS`) is counted as `could not be opened` and left as it is. To check by hand, as the owner: `SELECT COUNT(*) FROM contacts WHERE value LIKE 'v1.%' OR (value LIKE 'v2.%' AND LEFT(value, 12) <> 'v2.<new id>.')` (and the same for the other sealed columns listed in `apps/api/src/privacy/field-sealing.ts`).
5. Remove `ENCRYPTION_KEY_PREVIOUS` and restart, no sooner than a day after step 3: the answers kept for an `Idempotency-Key` (`idempotency_keys.response`, a day at most) are not sealed again, and one sealed under the old key could not be replayed. Keep the retired key with the backups taken before the rotation.

A person's second factor is moved as part of their organisation's pass. A Microsoft sign-in under way during the restart (its state cookie lasts minutes) opens with the previous key as well.

If a key was **exposed**, rotate it as above, and also consider the index root: whoever holds it can compute the lookup hashes of a phone or e-mail they already know. Changing `ENCRYPTION_INDEX_KEY` is not automated: it invalidates printed PAPI forms and the open and unsubscribe links of e-mails already sent, and every hash column (`*_hash`, `sample_pii_index`) would have to be computed again from the opened values, which the application does not do today.

## Creating the database with least privilege

`infra/sql/` has the provisioning scripts, tested end to end on SQL Server 2022: `01-create-database.sql`
(the database and its owner login) and `02-migrate.md` (the migrations, run with the owner, which make the
schema, the tables and the two users). Three principals: the **owner** (owns the database, deploys, has no
server role, then disable it), the **application** (no role, only the grants of the migrations, always under
row-level security) and the **reader** (only `SELECT` on the `bi_` tables and views). The names are yours: `DATABASE_SCHEMA`
(the one schema of everything: the analysis model is `<schema>.bi_*` and the row-level security `<schema>.rls_*`), the user of `DATABASE_URL` and the user of
`DATABASE_READONLY_URL`. See `02-migrate.md`.

## About and Privacy pages

`/about` and `/privacy` are public pages (no sign-in), linked from the sign-in page, the account
menu and the foot of every web survey. They say what the application does with data, and they
name the organisation that answers for it from two settings: `ORG_NAME` (the controller) and
`PRIVACY_CONTACT` (an e-mail address or a postal address where people write about their data),
both also editable in _Ajustes de la instalación_. The About page also names the
author (fixed in the project) and the holder of the rights over the application when `APP_HOLDER` is set (they are not the
organisation that runs the installation).
Without them the pages say the organisation that runs the installation answers, and to write to
the person who sent the invitation. **Set both before the first real survey.**

The pages also name the outside services that are on (the SMS provider, Microsoft sign-in,
OpenStreetMap geocoding) and say nothing of those that are off. The text is in
`apps/web/src/about/content.ts`; **the institution's legal area should read it and agree it**
(legal basis, retention periods, transfers and the authority to complain to depend on the
country) before it is published. The legal basis of each survey is a project setting.

## A project's status: draft, active, closed, archived

A new project is a **draft**: it is set up (settings, people, questionnaire, sample, waves,
paper forms, test interviews in the preview), not worked. While it is a draft, no fieldwork
happens: the call queue serves none of its cases, devices do not download its cases and their
sync of its interviews is refused, web invitations and reminders are not sent, its personal and
open links answer "not open yet", and paper data entry is refused. Each of these answers 409
`PROJECT_NOT_OPEN` (ADR 0003). Handing cases out and preparing waves still work.

The setup wizard (`GET /projects/:id/setup`) lists what is still missing, and in `pending` what
is still to do without stopping the opening (open cases nobody holds, unless cases are handed out
from a pool; outreach not sent). Its last step asks before opening: what starts in each of the
project's modes, that the time zone, languages and modes stay as they are, and those pending
items with a start date still to come; once open, it offers the next steps (send the outreach,
assign the cases, follow fieldwork on the project's page). Opening the project
(`PATCH /projects/:id` with `status: "active"`) waits until every required step is done (409
`PROJECT_NOT_READY`, with the `missing` steps); someone with `projects.update` may open it anyway
with `force: true`, and the activity log keeps the steps that were missing
(`project.opened_unready`). **Active** projects work in the field; **closed** and **archived**
ones stop it again (409 `PROJECT_CLOSED`), and reopening a closed project makes it active.
Closing an active project also closes its pending cases with their final disposition (those on a
device or being interviewed stay open until that interview is sent), and reopening it opens
those cases again as they were; interviews waiting for review stay waiting, and only
administrators can still review them while the project is closed. A
draft is opened, not closed or archived (409 `PROJECT_NOT_OPEN`). An active project can also go
**back to draft**: fieldwork stops at once as above, nobody loses access and the interviews
received are kept; opening it again waits for the setup steps as the first time. The status page
asks before doing it, naming what stops and what is waiting (interviews started or returned,
cases on devices).

The upgrade that brought this (migration `0047`) made active every draft that already had
fieldwork: an interview, an invitation or personal link, an open link that is on, a case held by
someone, or a case downloaded to or synced from a device. Drafts without any stay drafts: open
them when they are ready.

## Lawful basis for contacting people

Before calling or visiting, a project declares why it may contact its sample (Settings → Privacy:
consent, legitimate interest, contract or public task), one for telephone and one for visits;
e-mail and SMS have theirs in the web settings (also listed under Privacy). Only the channels of
the project's modes are asked for: a face-to-face project is not asked about calls, a web-only one
only about invitations, and a paper-only one about none. Without it the call queue, the start of a call or
visit interview and the download to a tablet answer 409 `NO_LAWFUL_BASIS`. **After updating, set it
in every project already in the field**, or its interviewers are stopped. Agree the choice with the
institution's legal area; research and official statistics may rest on a public task, marketing
usually does not.

## Information notice

The information notice (who answers for the data, what it is for, that taking part is voluntary,
how to use one's rights) is the first question of the questionnaire: a text with the role
"consent" followed by the yes/no question whose refusal ends the interview. Add it in the designer
with the **Information notice** button of the outline, complete the organisation, the purpose and
the contact in each language, and it is shown, translated, previewed, printed on paper and
exported like any item. A project can require it (Settings → Privacy → "Do not publish a
questionnaire that does not open with the information notice"). **Agree the wording with the
institution's legal area.**

## Terms of use and confidentiality of staff

Every person who works in the application accepts, before using it, the terms of use and the
confidentiality undertaking (`/terms`, also readable without signing in): authorised use only, no
copying of personal data out of the means the organisation authorises, secrecy that outlasts the
job, what is recorded, how to report an incident, consequences. The acceptance is kept with the
version of the text and its date, and in the activity log (`user.terms_accepted`). The text is in
`apps/web/src/about/content.ts` (`termsPage`); when it changes, raise `TERMS_VERSION` in
`packages/schema/src/constants.ts` and everyone is asked again at their next access. **Agree the
wording, and how it fits the employment or service contract, with the institution's legal area.**
It binds only people who use the application's screens: an integration API key is not asked.

## Sensitive data and minors

Mark a question as **sensitive** in the designer (health, racial or ethnic origin, political
opinions, religion, sexual orientation, trade-union membership, biometric or genetic data,
judicial record): it is kept as personal data (masked, encrypted, left out of exports without
`pii.view`), and the questionnaire cannot be published without the information notice; consider an
express-consent question too. Under many laws such data needs a prior impact assessment.

To keep minors out, set a minimum age in Settings → Privacy: the designer offers an **Age screen**
button (a question about age that ends the interview as not eligible, `SCREENED_OUT`, under that
age) and the questionnaire cannot be published without it. The usual age is 18 but depends on the
country. Interviewing minors needs their guardian's consent and a decision of the institution's
legal area; this feature only excludes them.

### Reads that do not wait for writers (`READ_COMMITTED_SNAPSHOT`)

With `READ_COMMITTED_SNAPSHOT` on, a read sees the last committed version of a row instead of waiting for a writer's locks, so the nightly retention, a large import or a long export do not make other users' screens wait (and answer 503 `BUSY` after `DB_LOCK_TIMEOUT_MS`). Azure SQL Database has it on always. On SQL Server and Managed Instance it starts off: the migrations turn it on after their transaction (`ALTER DATABASE … SET` cannot run inside one), when the login that runs them may (ALTER on the database: the owner may). It is done once (later starts find it on and do nothing), `WITH ROLLBACK IMMEDIATE`: the sessions that have a transaction open in the database at that moment (requests of other instances still running during a rolling deploy) lose it and their connection, so a few requests may fail once; idle connections are left alone. It takes a few seconds and holds the migrations' lock meanwhile: while another process migrates it stands aside and is done at the next start, and a migration whose connection it closed is tried again by itself. Without the permission, or if it fails, the migration goes on and logs a warning (`READ_COMMITTED_SNAPSHOT is off …`): the application works as before, and the DBA can run `infra/sql/07-read-committed-snapshot.sql` at a quiet time (before deploying, to avoid even those few failed requests). With `db:script` files, run that script after them. To check: `SELECT is_read_committed_snapshot_on FROM sys.databases WHERE name = DB_NAME()`. It keeps row versions in tempdb (or in the database with accelerated database recovery): a little more space and I/O. It applies to the whole database: if other applications share it, check them with it first.

## Retention and data subject requests

- Set **Settings → Personal data retention** per project (days after a case is finished). Each night the worker removes the personal data of older finished and withdrawn cases; answers that are not personal stay for statistics. Each case is recorded in the audit log (`case.anonymised`).
- The same period also counts from the project's **closing** (Settings → close the project; archiving counts too, reopening stops the count): once a project has been closed for longer, the worker removes the personal data of its cases left open (fresh, assigned or in progress), as for a finished case, and of the units of its sampling frame that never became cases (their sealed fields and contacts; stratum, weights and the other fields stay; one `cases.frame_anonymised` entry per project, night and batch of up to 500 units). While a project is open its frame stays whole, for supplementary samples and replacements.
- Erasure also removes the position recorded at the start and end of a face-to-face interview (the `gps` paradata), and the analysis model is refreshed at once, whatever its schedule.
- **Short transactions.** The nightly retention works through each project in batches of 100 cases (500 frame units), each in its own transaction, up to 5000 cases per project and night (the rest the next night; the retention preview says so). A batch that fails is rolled back alone and logged (`Retention failed for project …`); the batches before it stay done and the other projects go on. The files of the recordings of erased interviews are deleted **after** the batch (or the erasure request) has committed, with no transaction open, and then their rows: a file that cannot be deleted (Blob Storage unavailable) is logged (`Recording … not deleted, tried again tonight`), keeps its row and is deleted by the next night's run; the erasure itself is done either way. The hourly sealing (`pii.encrypt`) works in pages of 1000 cases, one transaction each.
- Sample files uploaded and never imported: their rows (a copy of the file) are dropped after 24 hours, by the next upload in the project or, at the latest, by the nightly `imports.abandon` job.
- A person asking for their data: open the case → **Personal data → Download what is held (JSON)**. A person rarely has one case: someone with an organisation-wide role that sees personal data, every case and the registry (a project manager or administrator for the whole organisation) can use **Administration → Privacy requests** (or **Everything about this person in the organisation…** in any case) instead, with the phone or e-mail and the request reference. The Administration page also lists the cases found, each a link to its panel, where its personal data is erased; the answer gives each case's `caseId` for that. It downloads one JSON file with every case holding that contact or an invitation to it, in any project (each as the one-case download gives it), the person's entries on the no-contact list (lifted ones too), the participation history and the e-mail suppressions (`POST /api/v1/privacy/subject-request`). It searches by the contacts' keyed hashes, so nothing sealed is opened to search; units of a sampling frame that never became a case and the rows kept of an import are not searched (their contacts are sealed whole, with no hash), so a request that must cover them still needs the project's frame. It is audited as `privacy.subject_request` (counts, the reference's fingerprint, never the value) and as one `case.subject_exported` per case. Asking for erasure: **Erase personal data…** with the request reference. Both are in the audit log (`case.subject_exported`, `case.anonymised`). The audit log cannot be erased, so it keeps only a fingerprint of the reference (`noteSha256`, the SHA-256 of the text as typed, and `noteLength`): keep the reference in your own register of requests, where it can be matched. Likewise, a hand-written rule for assigning cases is kept there as the fields it reads, its length and its fingerprint (`filter.fields`, `filter.length`, `filter.sha256`), since it may quote a person's data.
- Auditors: `GET /api/v1/audit-log/export?from=…&to=…[&action=…&actorUserId=…][&format=csv|jsonl]` downloads the activity log of a range (up to 366 days) as a stream. It needs the `audit.export` permission (owners by default; roles are configurable under Administration). Each export is recorded twice in the log (`audit.exported`, at the start and at the end with the row count).
- Exports already downloaded are outside the system; erasure applies to what WanSurvey holds.

## Incident response

When an account, a device, an API key or a secret may be in someone else's hands. Write down what is done and when, as it is done: the times count for the notifications below.

1. **Cut access.** For one person, an owner or administrator deactivates them on the Users page (their sessions end at once). For a whole organisation, or every organisation, end every session and revoke every API key from a shell of the API (App Service: SSH; Docker: `docker compose exec api`), in `apps/api`:

   ```sh
   node dist/auth/revoke-access.js --org <slug or id> --reason "INC-123: suspected key leak" --dry-run
   node dist/auth/revoke-access.js --org <slug or id> --reason "INC-123: suspected key leak"
   node dist/auth/revoke-access.js --all --reason "INC-123: …"
   ```

   It uses `DATABASE_URL` and prints, per organisation, the sessions and keys it ended (`--dry-run` only counts). Each organisation's audit log gets `auth.access_revoked` with the reason, the counts and the operator (`--operator`, else `$USER`). People sign in again, and Microsoft sign-in or a password with its code still works: reset the password of an account that may be known, or disable it in Entra. Integrations need new keys (`POST /api-keys`). Share links (`POST /projects/:id/share-links/:linkId/revoke`, or the project's Analysis page), open links and invitations to respondents are not touched: revoke those that leaked one by one. A person can end their own other sessions from the Account page.

2. **Rotate what may have leaked.**
   - `ENCRYPTION_KEY`: as in [Rotating the encryption key](#rotating-the-encryption-key) (the `crypto.rekey` job seals everything again under the new key); read its last paragraph about the index root.
   - The deployment's `ENTRA_CLIENT_SECRET`, and an organisation's own Microsoft secret (saved on the Organisation page, `PUT /tenant/sso`): create a new one in Entra, save it, then delete the old one in Entra.
   - Webhook secrets: `POST /webhooks/:id/rotate-secret` (the receiver gets the new one; the old one is honoured a short while).
   - `MAIL_WEBHOOK_SECRET`, `SMS_WEBHOOK_SECRET`, `SMS_CONNECTION_STRING`, `SMTP_URL`'s password, the database passwords, `VAPID_PRIVATE_KEY` (a new pair makes every browser subscribe again) and Redis' password: in the provider or Key Vault, then restart API and worker.

3. **Find out what happened.** The audit log (Administration → Audit, or as the database owner) holds sign-ins, failures, exports, downloads, role changes and revocations, with address and browser:

   ```sql
   -- Sign-ins and failures of one person, newest first
   SELECT at, action, ip, user_agent, details FROM audit_log
    WHERE tenant_id = @tenant AND actor_user_id = @user AND action LIKE 'auth.%' ORDER BY at DESC;
   -- Everything from one address
   SELECT at, tenant_id, actor_user_id, action, target_type, target_id FROM audit_log
    WHERE ip = @ip ORDER BY at DESC;
   -- Personal data that left or was seen: exports, downloads, data subject reports
   SELECT at, actor_user_id, action, details FROM audit_log
    WHERE tenant_id = @tenant AND action IN ('data.exported', 'data.downloaded', 'case.subject_exported', 'case.pii_viewed', 'audit.exported') AND at >= @since ORDER BY at;
   -- API keys and webhooks created or changed
   SELECT at, actor_user_id, action, target_id, details FROM audit_log
    WHERE tenant_id = @tenant AND (action LIKE 'apikey.%' OR action LIKE 'webhook.%') AND at >= @since;
   ```

   The API's logs (see «Logs and `LOG_LEVEL`» below) add each request's route and status with its request id. Keep copies of both before the retention removes them.

4. **Tell the people who must know.** The organisation's owners and its data protection officer at once: each organisation is the controller of its surveys' data, and the deployment's operator processes it on their behalf. Where personal data may have been read, changed or lost, the controller notifies the supervisory authority without undue delay and, where feasible, within 72 hours of becoming aware of it (GDPR art. 33, for data of people in the EU), and the people concerned when the risk to them is high (art. 34); Dominican law (Ley 172-13 on personal data) has the controller safeguard the data and answer for its security, so inform the people concerned and, where it applies, the regulator. The legal advice of the organisation decides; the operator gives them the facts: what, since when, whose data, what was done.

5. **Afterwards.** Remove the `ENCRYPTION_KEY_PREVIOUS` once the rotation is complete, check that the keys and secrets replaced no longer work, and write down what to change so that it does not happen again.

## Monitoring

- `/health` for liveness and database reachability; with `HEALTH_ALLOWED_IPS` set it answers only those addresses (`docs/appservice-zip.md`).
- Logs: see **Logs and `LOG_LEVEL`** below.
- Watch: API 5xx rate, p95 latency of `/interviews/sync` and `/public/s/*/submit`, Redis queue length (`bull:wansurvey:wait`), failed jobs, database sessions, blocked requests and replication lag. On Azure, `main.bicep` makes alerts for these symptoms (`docs/azure.md`, "Alerts").
- **Application Insights** (`APPLICATIONINSIGHTS_CONNECTION_STRING`): every failure (an exception nobody handled, a 5xx, a job that failed for good) and `APPLICATIONINSIGHTS_SAMPLE_PERCENT` (10) per cent of the other API requests, each with its method, route pattern (`POST /api/v1/interviews/sync`, never the address with its ids), status and duration; for those sampled requests, each SQL statement as a dependency (its kind and text, which holds placeholders, never values, and its duration). The sampling is decided once per request, so a sampled request comes with all its statements, and each item says its rate, so Application Insights counts the whole (Performance, Failures, the application map). Nothing else leaves: no body, header, query string, user name or address, and the texts are cleaned as the log is. `/health` and the live dashboard's streams are not sampled. The client is the application's own (no SDK): the OpenTelemetry distro would add a large dependency tree and patch every module for these few items.

### Service level objectives

What the field needs, measured at App Service's front end (`AppServiceHTTPLogs`, every request) over 28 days; `/health` is left out:

| Operation                                                     | Availability (answers that are not 5xx) | Latency        |
| ------------------------------------------------------------- | --------------------------------------- | -------------- |
| Interview sync (`POST /api/v1/interviews/sync`)               | 99.5 %                                  | p95 within 2 s |
| Web survey submission (`POST /api/v1/public/s/:token/submit`) | 99.9 %                                  | p95 within 1 s |

The sync carries a device's whole batch (answers, paradata, audio segments go apart) and is retried by the device, so it may be slower and fail now and then without losing anything; a respondent waits for the submission and may not try again, so it is held tighter. The alerts `sync-latency` and `submit-latency` fire when the p95 of the last 15 minutes is above the objective (with at least 10 requests), `http-5xx` when more than 5 % of all requests fail. To see where the error budget stands:

```kusto
AppServiceHTTPLogs
| where TimeGenerated > ago(28d) and CsMethod == "POST"
| extend op = case(CsUriStem == "/api/v1/interviews/sync", "sync",
                   CsUriStem matches regex @"^/api/v1/public/s/[^/]+/submit$", "submit", "")
| where op != ""
| summarize total = count(), good = countif(ScStatus < 500), p95_ms = percentile(TimeTaken, 95) by op
| extend availability = round(100.0 * good / total, 3)
```

## Logs and `LOG_LEVEL`

`LOG_LEVEL` says how much the application (API and worker) writes to the log stream. Each level
includes everything of the ones before it:

| `LOG_LEVEL`      | What it writes                                                                                                                                                                                                                                                                                                                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `error`          | Errors only.                                                                                                                                                                                                                                                                                                                                                                                            |
| `warn`           | Also warnings: settings ignored, retries, access refused (401, 403, 429).                                                                                                                                                                                                                                                                                                                               |
| `info` (default) | Also the start, migrations (each one applied), scheduled work and a copy of each activity log entry, security events marked (sign-in, failed sign-in, roles, keys, sign-in settings, personal data viewed: who, what and on what; no address or details).                                                                                                                                               |
| `debug`          | Also one line per HTTP request (method, route without its parameters, status, duration, request id, user id); each call to an outside service (Microsoft Entra, SMTP, SMS, webhooks, the geocoder, Key Vault, the managed identity, Blob Storage) with its result and time; and each SQL statement with its duration, without its values. For short diagnoses: in production the server warns at start. |

- **Format:** in production, one JSON object per line (`level`, `time`, `msg`, `context`, and
  `requestId`, `route`, `status`, `ms`, `userId`… where they apply), which the log stream shows as
  it is and Application Insights or Log Analytics can query; elsewhere, readable lines
  (`14:05:09 INFO  [Start] …`). Errors go to stderr and the rest to stdout.
- **Request id and trace:** each request has an id, from the `x-request-id` header the front sends
  (when it is a sound one) or new, which goes back in the response's `x-request-id`; and a W3C trace
  id, from a `traceparent` header the caller sends or new. Every line written while the request is
  under way carries both (`requestId`, `traceId`), whoever writes it (a service, the SQL log at
  `debug`, the activity log's copy), and Application Insights files the request's telemetry under
  the same trace id (its operation id): from a failed request in Application Insights,
  `AppServiceConsoleLogs | where ResultDescription has "<operation id>"` finds its lines.
- **Activity log copy:** every entry of the activity log (the audit log) is also written to the log
  at `info`, `context` `Audit` (`Security` for the security events), with its id (`auditId`), action,
  organisation, user, target and `detailsSha256`, the SHA-256 of its details as stored, which SQL
  Server computes as `LOWER(CONVERT(char(64), HASHBYTES('SHA2_256', details), 2))`; never the details
  themselves, the address or the browser. On Azure it lands in Log Analytics, outside the database
  it describes, kept `auditRetentionDays` (365); a row changed in the database no longer matches its
  copy. The copy is written before the change commits: one whose transaction failed has no row.
- **Never written, at any level:** request bodies, passwords, tokens, cookies, the CSRF header,
  query strings, the values of SQL statements. E-mail addresses are masked (`a***@agency.org`).
- **Any case** (`DEBUG` is `debug`). Any other value stops the start, like every other setting.
- **On App Service:** the log stream (portal → the app → **Log stream**, or `az webapp log tail`)
  shows the output live. To keep it, turn on **App Service logs** → _Application logging
  (Filesystem)_, with a quota and the days to keep (it is written under `/home/LogFiles`, which
  Kudu and SSH can read), and/or send it to Log Analytics with a **Diagnostic setting**
  (`AppServiceConsoleLogs`). Changing `LOG_LEVEL` in the app's settings **restarts the app**: go
  up to `debug` for a short diagnosis and back to `info`.

## Load testing

### SMS invitations

A web survey wave can go **by SMS** instead of by e-mail (ADR 0001, decision 4): choose _By SMS_ when creating the wave. It uses the same machinery as the e-mail waves (lawful basis declared first, the dispatcher, reminders, the funnel, the personal link) and differs in four things.

- **Who gets it.** Cases with a valid _phone_ contact in E.164 form (`+51987654321`; the import's default country code makes them so), whose consent does not say `sms: false`, and that is not on the do-not-contact list. The preview counts what is left out and why (no number, not E.164, opted out, on the list).
- **When.** Only inside the project's calling hours (**Settings → Telephone interviewing**) in the respondent's time zone (`timezone` of the sample, else the project's); outside them the message waits for the next run of the dispatcher.
- **What it costs.** _Send now_ first shows the recipients, the message segments (160 characters, 70 with an accent outside the GSM set; 153 and 67 when joined) and the estimated cost from `SMS_PRICE_PER_SEGMENT`. A wave to more than `SMS_CONFIRM_ABOVE` numbers (500 by default) is refused until it is confirmed a second time.
- **Opting out.** Every message ends with _Responda BAJA_ (_Reply STOP_). The provider hands replies to `POST /api/v1/webhooks/sms` (`{"from":"+51…","text":"BAJA"}`, header `x-webhook-secret: $SMS_WEBHOOK_SECRET`); a stop word (BAJA, STOP, CANCELAR, PARAR, UNSUBSCRIBE…) puts the number on the do-not-contact list, in every organisation that wrote to it, and the invitations still waiting for it are not sent.

Settings: `SMS_PROVIDER` (`console` logs, with the number masked to its last two digits; in production it sends nothing, so an SMS wave is refused with `SMS_NOT_CONFIGURED` until another provider is set; `file` writes JSON files to `SMS_OUTBOX_DIR`, `acs` sends through Azure Communication Services with `SMS_CONNECTION_STRING` and `SMS_FROM`, best as Key Vault references), `SMS_PRICE_PER_SEGMENT`, `SMS_CONFIRM_ABOVE`, `SMS_WEBHOOK_SECRET`.

Before the first real wave: confirm that Azure Communication Services can send to the countries of the fieldwork and which sender (number, short code or alphanumeric ID) each country accepts; register the sender where the operators require it; and read the telecom rules of those countries on consent and opt-out. The ACS adapter signs its REST call as the service documents and is tested against that description, but it has **not been run against a live resource**: send a few messages to your own numbers first. Delivery receipts are not read (ACS reports them through Event Grid): the invitation stays _sent_, and a number that does not exist shows up only as no answer.

### Interview recordings

Face-to-face (CAPI) interviews can be recorded for quality review (ADR 0001, decision 5). It is **off in every project** and nothing is recorded until a project turns it on in **Settings → Field work → Recording of interviews**.

**Before turning it on in a real project** the institution's legal area must agree the legal basis, the consent wording, the retention period and who may listen (the applicable personal-data law is for them to confirm). The application only makes it possible to do it carefully.

- **Consent first.** The server draws, by the interview's id, the share of interviews to record (`samplePercent`); for those, the device asks the respondent with the project's wording before anything is recorded. The answer is kept as paradata (`audio_consent`, with the version of the wording, which goes up whenever the text changes). A _no_, or stopping later with **Stop recording**, ends the recording; the server refuses segments unless the latest answer is a yes.
- **Capture.** Mono Opus in WebM (AAC in MP4 on Safari) at about 24 kbps, roughly 11 MB an hour, in files of 30 seconds that are each complete. They wait in the device's own IndexedDB (`ws-audio-u-<user id>`, one per person, sealed with the person's device key) until the server takes them, so interviews with no connection lose nothing. Interviews started offline are drawn on the device with the same rule; the server checks it again on every upload.
- **Storage.** A private container `interview-audio` in the export storage account (or `DATA_DIR/audio` locally), written through the API and read through the API; no signed links, no public access. The files are `tenant/project/interview/<segment>-<id of its row>` (`…/<segment>` for those uploaded by earlier versions; each row keeps its own name); the table `interview_audio` keeps size, duration and SHA-256 under row-level security. An upload is checked in one short transaction, the file written with no transaction open, and its row added in another, which checks again that the interview is not decided and its case not erased: an upload that does not end with a row removes its file. The same segment sent twice at once is kept once (both are told it is kept); other audio racing for a segment already taken is refused (`SEGMENT_EXISTS`). Once a case is erased, no more audio of its interviews is taken (404).
- **Listening.** Only with the permission `audio.listen` (owners, administrators, supervisors and reviewers by default), in the review screen. The API streams the file with range support; each listening is written to the activity log (`audio.listened`), once per segment played from its start.
- **Life of the files.** Deleted by the nightly job `audio.retention` once the interview was approved or rejected more than `retentionDays` ago (90 by default; recorded as `audio.deleted`), by the erasure of a person's data (the recordings of their interviews go with it), and, as a backstop, by a Blob lifecycle rule in `infra/azure/main.bicep` after 3660 days. On Azure a deleted file stays recoverable for `storageSoftDeleteDays` (7, blob soft delete) and then goes for good: an erasure of a recording is complete after those days.

Not done: recording only marked questions (short clips); sending flagged interviews to the audio queue first; recording web (CAWI) or telephone (CATI) interviews; reading what is said. The browser recorder was tested in its sending logic and against the server, not yet on a real tablet: try it on the devices of the fieldwork (microphone permission, battery, storage) before relying on it.

### Web notifications

People can ask to be told, in the browser, when something needs them (ADR 0001, decision 6): **account menu → Notifications on this device**. Nothing is asked of the browser until they tick a category.

- **Categories.** Callbacks about to be due (a look every minute at the next five; one notice per person and five-minute window), new cases assigned, one of their interviews returned, their export ready. The message is generic and ready-made on the server ("You have 2 callbacks due"); it holds no names or answers, and tapping it opens the app. A wave that has finished is not announced yet.
- **Setup.** `pnpm --filter @wansurvey/api vapid` prints a key pair; set `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` (a secret: a Key Vault reference in production) and `VAPID_SUBJECT` (`mailto:` or `https:` of whoever runs the service). All three or none; without them the menu entry does not appear and nothing is sent. Changing the keys invalidates the subscriptions made with the old public key: people subscribe again.
- **Delivery.** Notifications wait in the database (`push_outbox`, created in the transaction of the change that caused them, and only for people who subscribed to that category) and the dispatcher sends them within seconds, encrypted for the browser (RFC 8291) and signed with VAPID (RFC 8292), over `node:crypto` and `jose`: no push library. A push service that answers 5xx or 429 is tried again after 1, 5 and 30 minutes; a browser the service says is gone (404, 410) is forgotten. A person who is no longer an active member of the organisation is not sent anything. The endpoints are checked as webhook addresses are (https, no private network).
- **Overlapping runs.** A notification is claimed for 60 seconds by one run; right before it is sent the claim is checked to be still that run's, so a slow run and another one (a second process) do not both send it; only one already on its way when its claim ran out can arrive twice.
- **Limits.** There is no delivery guarantee: the browser or the device may be off, or the permission withdrawn. Where it works depends on the browser; on iOS only for the installed app (16.4 or later). Too many notifications make people turn them off, so the categories are few.

The k6 scripts that measured a CAWI burst of 50 completes per second and 300 interviewers syncing were removed with the PostgreSQL code (they are in the git history, before commit `3484e04`'s successor that removed `load/`). Measure again on a staging copy before large waves.
