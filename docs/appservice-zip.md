# App Service from a zip (no containers, one instance)

The way to deploy where there is no Azure CLI and no containers: App Service on Linux runs a zip of
the built app on its own Node runtime. Everything runs in one Node process on one instance:

| What                | How                                                                                                                                                                                                                                     |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| API and web app     | The API serves the built web app itself (`WEB_DIST`): caching, security headers and gzip as nginx did                                                                                                                                   |
| Background jobs     | In the same process, no Redis: light jobs `JOB_CONCURRENCY` at a time, heavy ones (exports, scans) one at a time, 3 tries each; every schedule (sweeper, nightly and hourly jobs) runs on timers, one process at a time per job (below) |
| Scanned paper forms | Drawn with pdf.js on a native canvas inside the zip (no Poppler to install)                                                                                                                                                             |
| Migrations          | A separate step before each release (recommended), or applied when the app starts if it has `DATABASE_ADMIN_URL`                                                                                                                        |
| Export files        | Azure Blob Storage, through the app's managed identity                                                                                                                                                                                  |

`infra/azure/main.bicep` creates this deployment (the app, Azure SQL, storage, Key Vault, the
identity and the logs): see [`docs/azure.md`](azure.md). What follows is the same by hand in the
portal.

## 1. The zip

Every push to `main` and every tag builds it in CI (job **package**, on Linux x64 like App
Service; pull requests do not): download the artifact `wansurvey-appservice-<commit>` from the run.
The run's summary gives the zip's SHA-256, and the job attests its build provenance, so you can
check that a zip is the one CI built from that commit:
`gh attestation verify wansurvey-appservice.zip -R <owner>/<repo>`. Next to it,
`wansurvey-appservice.cdx.json` is its software bill of materials (CycloneDX: every package in
the zip, with its version and licence), read from the zip itself and attested too
(`gh attestation verify wansurvey-appservice.zip -R <owner>/<repo> --predicate-type https://cyclonedx.org/bom`).
Or build it on a Linux x64 machine:

```bash
scripts/package-appservice.sh out        # → out/wansurvey-appservice.zip (~70 MB)
DATABASE_ADMIN_URL='mssql://sa:Wansurvey_Test1%21@localhost:1433/master?trustServerCertificate=true' \
  scripts/smoke-appservice.sh out/wansurvey-appservice.zip   # starts it as App Service would
```

For trying it out on a laptop, with its own SQL Server in Docker, build the development zip with
`scripts/package-appservice.sh out --dev` (`docs/dev-database.md`); it is not for deploying.

It holds `dist/` (the API), `mssql/` (migrations), `public/` (the web app), `package.json`
(`npm start`) and `node_modules/` with production dependencies only, as plain folders. The
development tools (the demo seeds, `dev-db.js`, the load-test setup and simulator) and the server's
source maps are left out of it; only the `--dev` zip has them. Native
modules (Argon2, the canvas) are built for Linux x64 glibc: build it on Linux, not on Windows or a
Mac.

## 2. Azure resources (portal)

1. **Azure SQL Database** (a small tier for testing, larger for fieldwork): database `wansurvey`;
   connections only through the app's network (VNet integration and private endpoint) or its
   outbound addresses. The owner login goes in `DATABASE_ADMIN_URL`; the app's own user
   (`wansurvey_app`, made by the migrations) in `DATABASE_URL`. On Azure SQL Database it is a
   contained user (no setting needed there); on SQL Server or Managed Instance it is a server login
   and its user, which the owner can make only with `ALTER ANY LOGIN`, otherwise the DBA makes them
   and `DATABASE_MANAGE_USERS=false` (`infra/sql/02-migrate.md`). Nothing turns containment on.
2. **User-assigned managed identity** (`wansurvey-id`).
3. **Storage account** (StorageV2, LRS, minimum TLS 1.2, no public blob access, account key
   access off): container `exports`; on the account, role **Storage Blob Data Contributor** for
   the identity; lifecycle rule deleting blobs in `exports/` after 8 days.
4. **Key Vault** with the secrets (database URLs, encryption key, SMTP, Entra client secret);
   role **Key Vault Secrets User** for the identity.
5. **App Service plan** Linux **P0v3**, **1 instance** (no autoscale).
6. **Web App**: publish **Code**, runtime **Node 24 LTS**, Linux, on that plan (App Service updates the patch version itself; check from time to time that it is 24.22.1 or newer, the version `engines` asks for). Then:
   - Identity → User assigned → add `wansurvey-id`; Key Vault reference identity: the same.
   - Configuration → General: **Always On** on, HTTP 2.0, minimum TLS 1.2, FTP off, startup
     command `npm start` (or empty: App Service runs `npm start` itself).
   - Health check: path `/health`, with `HEALTH_ALLOWED_IPS` set (see below).
   - Environment variables → **Advanced edit**: paste `appconfig/app-settings.production.template.json`
     filled in (see [`docs/azure.md`](azure.md#settings-by-hand-no-bicep)).

## What each setting is

The templates in `appconfig/` hold these (copy one without `.template`, fill in the `<…>`).

**Two database connections, on purpose:**

| Setting              | Connects as                                                     | Used for                                                                                                                                            |
| -------------------- | --------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`       | `wansurvey_app`, a restricted role                              | Every request and job. Row-level security applies: it sees one organisation at a time, cannot change the schema, and cannot switch the security off |
| `DATABASE_ADMIN_URL` | The database's owner (on Azure, the admin made with the server) | Only the migrations (a separate step, or at start). It also creates `wansurvey_app`, with the password written in `DATABASE_URL`                    |

Least privilege: if the app's connection leaked, it could still not read other organisations'
data or alter tables. Keep both in Key Vault.

**Migrations as a separate step (recommended).** The app forgets `DATABASE_ADMIN_URL` once its
start-up migrations ran, but while it is in the app's settings anyone who can read them (or the
SSH console) has the owner's password. Leave it out of the settings and, before each release, run
the migrations with the new zip, the owner's URL only in that one command:

```bash
cd /home/site/wwwroot     # the app's SSH console; or the zip unpacked on a Linux x64 machine with Node 24
DATABASE_ADMIN_URL='mssql://<owner>:<password>@<server>.database.windows.net:1433/wansurvey' \
DATABASE_URL='mssql://wansurvey_app:<password>@<server>.database.windows.net:1433/wansurvey' \
  node dist/db/mssql/migrate.js
```

(Plain URLs here: this command does not read Key Vault references. Add `DATABASE_SCHEMA`,
`DATABASE_READONLY_URL` and `DATABASE_MANAGE_USERS` if the app's settings have them.) Then deploy
the zip. Without `DATABASE_ADMIN_URL` the first administrator is made with
`infra/sql/06-initial-admin.sql` instead of `INITIAL_ADMIN_USER`, and a database that is not
migrated yet shows the installation wizard until it is.

**One public address:** `PUBLIC_URL` is every link a person opens (invitations, password
reset, survey links, shared summaries) and the Microsoft redirect URI registered in Entra
(`ENTRA_REDIRECT_URI`, normally `{PUBLIC_URL}/api/auth/entra/callback`). The API answers `/api` on that same address: from
the zip it serves the web app itself; in development Vite passes `/api` on to it.

**`/health` only for the platform:** `HEALTH_ALLOWED_IPS` lists the addresses that may call it,
single IPs and CIDR ranges separated by commas (`169.254.0.0/16,127.0.0.1,::1`). Anyone else gets
the 404 of a route that does not exist; empty lets everyone in. The address is the one the proxy
saw: App Service's front end adds the caller to `X-Forwarded-For` (with its port, which is
removed), so a client cannot pass as another by sending that header. A refused call is logged
(`health: address not in HEALTH_ALLOWED_IPS`, with the address).

- **Can the range include Azure's own check?** Not as a published range. Microsoft documents no
  source address for App Service's health check, and no service tag covers it; the check runs from
  inside the platform. What is seen in practice, not documented, is internal link-local
  addresses (`169.254.x.x`, the range that also shows as the caller in other platform requests),
  so `169.254.0.0/16` is the starting value; the platform could change it. Check it on your
  instance: set the list, look in **Log stream** for the refused address within a minute, and
  narrow the range to what appears. A wrong list takes the instance out of rotation (after
  `WEBSITE_HEALTHCHECK_MAXPINGFAILURES` failed pings) and, if it lasts an hour, App Service
  replaces it: set the list in a staging slot or while watching the log.
- Monitoring from outside (Application Insights availability, a load balancer) goes in the list by
  its own addresses, or uses another route.

**The rest:**

- `ENCRYPTION_KEY`: seals personal data and secrets in the database; 32 random bytes in base64,
  one per environment. It is never simply changed once data exists: it is rotated with
  `ENCRYPTION_KEY_PREVIOUS` and `ENCRYPTION_INDEX_KEY` (`docs/operations.md`, «Rotating the
  encryption key»).
- `NODE_ENV`: required (the API and the worker refuse to start without it, the installation wizard
  too); `production` turns on the production checks (Blob Storage required, HSTS, Secure cookies,
  no example secrets, Redis over TLS, the application's database user not the owner) and hides the
  API map (`/docs`).
- `INITIAL_ADMIN_USER`: the UPN of the first administrator, for a new installation (`docs/sso-entra.md`).
- `ENTRA_*` (tenant, client, secret and `ENTRA_REDIRECT_URI`): Microsoft sign-in, always required in production (e-mail and password exist only with `LOCAL_LOGIN_ENABLED=true` and `NODE_ENV=development`) (`docs/sso-entra.md`).
- `SINGLE_TENANT`: `true` for an installation of one organisation; with several in the database it
  serves one and closes the others, and `SINGLE_TENANT_ORG` (slug or id) chooses which, else the
  oldest (`docs/single-tenant.md`).
- `MAILER`, `SMTP_URL`, `MAIL_FROM`: e-mail; `console` writes it to the log instead. SMTP keeps a
  pool of up to 3 connections (10 s to connect and greet, 30 s of silence); parameters in the
  URL, such as `?pool=false` or `?socketTimeout=60000`, take precedence.
- `EXPORT_STORAGE`, `AZURE_STORAGE_ACCOUNT_NAME`, `AZURE_STORAGE_CONTAINER`, `AZURE_CLIENT_ID`: export
  files in Blob Storage (account and container come together), reached with the managed identity
  whose client id this is. Without Blob Storage, `DATA_DIR` is a local directory.
- `NODE_OPTIONS`, `DB_POOL_MAX`, `JOB_CONCURRENCY`, `HEAVY_JOB_CONCURRENCY`,
  `MAX_CONCURRENT_REQUESTS`: memory and concurrency of each process (`WEB_CONCURRENCY`, 1 by
  default: the HTTP processes of the instance, below). The jobs have a database
  pool of their own (2 × (`JOB_CONCURRENCY` + `HEAVY_JOB_CONCURRENCY`) connections, statements up
  to `DB_WORKER_STATEMENT_TIMEOUT_MS`), so `DB_POOL_MAX` is all for requests.
- `SHUTDOWN_TIMEOUT_MS` (25 000) and `WEBSITES_CONTAINER_STOP_TIME_LIMIT` (60, in seconds): on a
  restart, deploy or slot swap App Service sends SIGTERM, and kills the process if it is still
  running after `WEBSITES_CONTAINER_STOP_TIME_LIMIT` (a short default when unset). In that time the
  app stops taking requests, lets those under way finish (about 10 s), ends live dashboard streams,
  lets jobs in memory finish (about 10 s), closes the database pool and exits; at
  `SHUTDOWN_TIMEOUT_MS` it exits whatever is left. Keep the stop limit 30-60 s, and longer than
  `SHUTDOWN_TIMEOUT_MS`. The log shows each step (`"context":"Shutdown"`).
- `HTTP_KEEPALIVE_MS` (245 000) and `HTTP_REQUEST_TIMEOUT_MS` (200 000): App Service's front end
  gives up on a request after 230 s and keeps idle connections to the app for about 240 s. The API
  keeps them a little longer, so the front end never reuses one the API has just closed (a
  sporadic 502), and lets go of a request that is still arriving before the front end does (Node
  checks every 30 s, hence 200 s and not 229).
- `LIVE_STREAMS_PER_USER` (5) and `LIVE_STREAMS_MAX` (500): live dashboard streams per person and
  in all, per instance; past them 429 `TOO_MANY_STREAMS` and the dashboard tries again
  30 s later, then less often.
- `WEB_DIST`, `TRUST_PROXY_HOPS=1`, `WEBSITE_RUN_FROM_PACKAGE=1`,
  `SCM_DO_BUILD_DURING_DEPLOYMENT=false`: how the zip runs (the web app's folder, App Service's
  front end as the one proxy, the zip mounted read-only, no rebuild by Oryx).

### Basic-auth publishing off

In the portal, **Configuration → General settings**: turn **SCM Basic Auth Publishing
Credentials** and **FTP Basic Auth Publishing Credentials** off. A leaked publish profile (a fixed
user and password) could otherwise push code to the app without Entra or MFA; deploying the zip
through the portal or `az webapp deploy` uses your Entra sign-in. (The Bicep template does it.)
With both off, **Download publish profile** gives nothing usable, and
a CI pipeline that deploys signs in to Azure with OpenID Connect (a federated credential), not with
a profile secret.

## 3. Deploy a version

1. Web App → **Advanced Tools (Kudu)** → Go → **Tools → Zip Push Deploy**; drop the zip on the
   file area. (Or Deployment Center, if it is connected to the repository's artifacts.)
2. With `WEBSITE_RUN_FROM_PACKAGE=1` the zip is mounted read-only as `/home/site/wwwroot` and the
   app restarts on it; `SCM_DO_BUILD_DURING_DEPLOYMENT=false` keeps App Service from rebuilding it.
3. On start the app checks the database and listens on `PORT` (with `DATABASE_ADMIN_URL` it first
   applies pending migrations; run them as a separate step before the upload otherwise, above). A
   database that is not ready shows the installation wizard: the health check keeps the instance out
   of rotation and the log stream says why.
4. Check `https://<app>/health`, sign in, and look at **Log stream** for errors (`LOG_LEVEL` and
   keeping the logs: `docs/operations.md`, "Logs and `LOG_LEVEL`").

Uploading to the production app restarts it: for the half minute or so the new version takes to
start, requests fail or wait. The staging slot avoids that.

### Releasing through the staging slot

`infra/azure/main.bicep` makes a slot `staging` (`enableStagingSlot`, on by default): a second copy
of the app on the same plan, with the same identity and the same settings (none is a slot setting:
both are production, on the same database). A release goes to the slot, warms up there and is
swapped in; the address never stops answering.

1. Migrations first, with the new zip, as always (`docs/azure.md`, "Migrations"). **They must be
   backward compatible**: until the swap, and for the moment of it, the running version uses the
   new schema. Add tables, columns (nullable or with a default), indexes and procedures; rename or
   drop only in a later release, once no running version reads the old name
   ([`docs/releasing.md`](releasing.md#upgrades-and-the-database)).
2. Start the slot and deploy to it:
   `az webapp start -g <group> -n <name> --slot staging`, then
   `az webapp deploy -g <group> -n <name> --slot staging --src-path wansurvey-appservice.zip --type zip`.
3. Swap: `az webapp deployment slot swap -g <group> -n <name> --slot staging --target-slot production`.
   App Service first starts the slot's instance with production's settings and waits until it
   answers `WEBSITE_SWAP_WARMUP_PING_PATH` (`/health`, database included) with one of
   `WEBSITE_SWAP_WARMUP_PING_STATUSES` (`200`); a version that cannot start is never swapped in
   (the swap fails and production is untouched). Then the front end routes to it, and the previous
   version gets SIGTERM in the slot (the graceful shutdown above).
4. Check production (`/health`, sign in, the log), then **stop the slot**:
   `az webapp stop -g <group> -n <name> --slot staging`. It now holds the previous version, which
   would otherwise keep running its scheduled jobs against the new schema. Going back is the same
   swap again (start the slot first), as long as the migrations of the new release are backward
   compatible with it too.

During the swap two processes run on the same database. Each scheduled job takes the application
lock `wansurvey-job:<job>` first (`docs/operations.md`, "Background jobs"), so a job never runs in
both at once; e-mail sends are fenced by their lease, and each process keeps its own rate limits in
memory for that moment. Both processes share the plan's memory (two `NODE_OPTIONS` heaps on a P0v3's
4 GB): swap outside the busiest hours, and the pools of both count against the database's sessions
(`docs/operations.md`, "Pool size and concurrency"). If the warm-up fails with 404 although the app
started, the platform pinged from an address outside `HEALTH_ALLOWED_IPS`: the log has
`health: address not in HEALTH_ALLOWED_IPS` with the address to add.

## Limits of one process on one instance

- **CPU**: one process uses one vCPU for requests and jobs. Heavy jobs run one at a time and yield
  between pages, but a large export or a batch of scanned forms still takes CPU from requests while
  it runs. On a plan with more vCPUs (P1v3: 2), `WEB_CONCURRENCY=auto` (or a number) runs one HTTP
  process per vCPU on the same port: the first process migrates and watches the others, the
  schedules run in worker 1 only, and live notices pass between the processes. Each process has
  its own pools (the log says the total at start: keep it within the database's limit), its own
  `MAX_CONCURRENT_REQUESTS` and its own memory (`NODE_OPTIONS` applies to each), and without Redis
  its own rate limits, so they are up to that many times looser (`docs/concurrency.md`, "Several
  processes on one instance").
- **Schedules** run in this process on timers, the same as on the worker (the table in
  `docs/operations.md`, "Background jobs"; cron patterns in UTC): the sweeper, the nightly recompute,
  retention, sealing and re-sealing of personal data, case expiry and the analysis model.
  `pii.encrypt` and `cases.expiry` also run 5 seconds after the start, and `crypto.rekey` a minute
  after it. Each run first takes the SQL Server application lock `wansurvey-job:<job>`
  (`sp_getapplock`, without waiting, owned by a transaction held open for the run on one pooled
  connection): a staging slot or a second process on the same database skips that run instead of
  doing it twice, and the lock goes with the transaction if the process or its connection dies.
  Scheduled runs share the job concurrency above (the connection holding the lock counts within
  it) and are tried three times. They run with the API's statement limit
  (`DB_STATEMENT_TIMEOUT_MS`, 30 s), not the worker's 10 minutes: with a large database, watch the
  log for a nightly job that fails on a timeout.
- **A restart** (deploy, platform maintenance) first lets requests and jobs under way finish (the
  graceful shutdown above, within `SHUTDOWN_TIMEOUT_MS`), then drops jobs still waiting in memory: the sweeper requeues
  exports and scanned batches every 5 minutes and the nightly recompute rebuilds the figures; e-mail
  dispatch picks up where it was.
- **Rate limits** are counted in memory: correct with one process, and reset on restart; with
  `WEB_CONCURRENCY` above 1, counted by each process.
- **Slots**: a staging slot is a second process on the same database; it may run (the application
  lock keeps its scheduled jobs from running twice), and is stopped between releases ("Releasing
  through the staging slot" above), but do not start two production instances (scale-out needs
  Redis and the worker again).

## Setting names

The names are the same in every app of the family. A former name (`PUBLIC_WEB_URL`,
`APP_ENCRYPTION_KEY`, `EXPORT_DIR`, `EXPORT_BLOB_URL`, `EXPORT_BLOB_CONTAINER`) in the environment
stops the app at start and the error says which name replaces it (`SSO_DEFAULT_ORG` and `ENTRA_ENFORCE` no longer exist). The values do not change
(`ENCRYPTION_KEY` keeps the key's value). Paste the whole list (`appconfig/README.md`): Advanced
edit replaces it.
