# Running on Azure App Service (zip on Node 24, one instance)

WanSurvey runs on **one** Azure App Service: a Linux plan (**Premium v3 P0v3** by default) with a
single Web App that runs the built app from a zip on App Service's own **Node 24** (no containers,
no Redis), next to **Azure SQL**, a **storage account** for export files and recordings, and a
**Key Vault** for the secrets. What runs inside the app, and how to do every step in the portal
instead, is in [`docs/appservice-zip.md`](appservice-zip.md). `infra/azure/main.bicep` creates all
of it.

## What `main.bicep` creates

| Resource                      | Settings                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User-assigned identity        | `<name>-id`: the app reaches Key Vault, Blob Storage and (with `databaseAuth=managed-identity`) the database with it (no keys, no passwords for Azure resources)                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| Key Vault                     | RBAC (no access policies), soft delete and purge protection; **Key Vault Secrets User** for the identity; its audit log to Log Analytics. Holds `database-url`, `encryption-key`, `entra-client-secret` and `smtp-url`                                                                                                                                                                                                                                                                                                                                                                                   |
| Azure SQL server and database | `wansurvey` (`sqlDatabaseSku`, `S1` by default), TLS 1.2 minimum. Backups: point-in-time restore 30 days, long-term retention 8 weekly and 12 monthly (a year at most), geo-redundant storage (below). SQL auditing and the database's diagnostics (errors, timeouts, blocking, deadlocks, Query Store) to Log Analytics. Optional Microsoft Entra administrator and Entra-only sign-in. `createSqlServer=false` uses an existing server instead (the DBA makes the database: `infra/sql/01-create-database.sql`; none of the server's settings is changed then). No firewall opening by default (below) |
| Storage account               | StorageV2, zone-redundant (`storageSku`, `Standard_ZRS`), TLS 1.2, no account keys, no public blobs; soft delete of blobs and containers for `storageSoftDeleteDays` (7); containers `exports` and `interview-audio`; **Storage Blob Data Contributor** for the identity; lifecycle rules deleting exports after 8 days and recordings after 3660                                                                                                                                                                                                                                                        |
| App Service plan              | Linux, `sku` (P0v3), **one instance**: background jobs and rate limits live in the one process (no autoscale)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| Web App                       | `NODE\|24-lts`, startup `npm start`, HTTPS only, TLS 1.2 (site and SCM), FTP off, HTTP 2.0, Always On, health check `/health`; `keyVaultReferenceIdentity` = the identity; **basic-auth publishing off** for SCM and FTP; optional access restrictions for the app and for the SCM site                                                                                                                                                                                                                                                                                                                  |
| Staging slot                  | `staging` (`enableStagingSlot`, on): the same configuration and settings, for releases without interruption (`docs/appservice-zip.md`, "Releasing through the staging slot"); a swap waits for `/health` to answer 200 (`WEBSITE_SWAP_WARMUP_PING_PATH`, `WEBSITE_SWAP_WARMUP_PING_STATUSES`)                                                                                                                                                                                                                                                                                                            |
| Log Analytics workspace       | `<name>-logs` (or `logAnalyticsWorkspaceId`): the app's `AppServiceConsoleLogs` (its JSON log lines, the activity log's copy among them) and `AppServiceHTTPLogs`, the SQL audit and diagnostics, Key Vault's audit. The audit tables (`AzureDiagnostics`, `AppServiceConsoleLogs`) are kept `auditRetentionDays` (365) in a workspace made here                                                                                                                                                                                                                                                         |
| Application Insights          | Only with `enableAppInsights=true`, on the workspace; its connection string goes in `APPLICATIONINSIGHTS_CONNECTION_STRING`, with `APPLICATIONINSIGHTS_SAMPLE_PERCENT` (`telemetrySamplePercent`, 10); an availability test (below)                                                                                                                                                                                                                                                                                                                                                                      |
| Alerts                        | With `enableAlerts` (on): an action group e-mailing `alertEmails`, and the alerts of "Alerts" below                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |

## Deploy the infrastructure

```
az deployment group create -g <group> -f infra/azure/main.bicep \
  -p name=wansurvey publicUrl=https://encuestas.example.org \
     entraTenantId=<directory id> entraClientId=<client id> entraAllowedDomains=agency.org \
     mailFrom='WanSurvey <encuestas@example.org>' \
     sqlAdminPassword=<owner password> alertEmails='["ops@example.org"]' \
     databaseUrl='mssql://wansurvey_app:<app password>@<server>.database.windows.net:1433/wansurvey' \
     encryptionKey=<32 random bytes, base64> entraClientSecret=<client secret> smtpUrl=<smtps://…>
```

**Secrets.** `databaseUrl`, `encryptionKey`, `entraClientSecret` and `smtpUrl` are secure
parameters: when given, Bicep writes them to the Key Vault, and the app's settings hold only Key
Vault references (`@Microsoft.KeyVault(VaultName=…;SecretName=…)`), resolved by App Service with the
identity. Leave them empty on later deployments (the vault keeps what it holds), or set them in the
vault yourself (`az keyvault secret set --vault-name <vault> -n database-url --value …`; you need
**Key Vault Secrets Officer** on the vault for that). `extraSettings` (any other setting, e.g.
`ORG_NAME`, `PRIVACY_CONTACT`, `SINGLE_TENANT`) is secure too, so its values stay out of the
deployment history; a secret in it is still better as a Key Vault reference.

**Database owner.** `sqlAdminLogin` / `sqlAdminPassword` make the new server's administrator: the
owner that runs the migrations. Its password is never in the app's settings: there is no
`DATABASE_ADMIN_URL` in them (see Migrations).

**Network.**

- **Azure SQL** opens nothing by default. Best: VNet integration of the app and a private endpoint
  for the server (no public access). Otherwise list the app's outbound addresses (deployment output
  `outboundIpAddresses`) in `sqlFirewallRules` (`[{ name, start, end }]`) and deploy again, or set
  `sqlAllowAzureServices=true` (any Azure customer's service can then reach the sign-in prompt; it
  still needs the password).
- **The app** is open to everyone by default (respondents answer from anywhere).
  `ipSecurityRestrictions` limits who reaches it (`[{ name, ipAddress: '203.0.113.0/24', action:
'Allow', priority: 100 }]`; given, everything else is denied).
- **The deployment site (Kudu/SCM)** takes only Entra sign-in (basic auth is off);
  `scmIpSecurityRestrictions` also limits it to your addresses.

**Backups.** Azure SQL takes the backups by itself; `main.bicep` says how long they are kept and
where: point-in-time restore for `sqlBackupRetentionDays` (30, the most is 35; a Basic database
keeps 7), long-term retention of full backups for `sqlLtrWeeks` (8), `sqlLtrMonths` (12) and
`sqlLtrYears` (0, off: nothing is kept longer than a year, so erased data leaves the
backups within a year) — 0 turns one off — and backup storage `sqlBackupRedundancy` (`Geo`: restorable in
the paired region; `GeoZone`, `Zone` or `Local` where the data must stay in the region). A change of
redundancy applies to the backups taken afterwards. How to restore: `docs/operations.md`, "Backups
and restore". Backups keep erased personal data until they expire: the periods are for the
organisation's legal area to confirm (`docs/legal-risk-review.md`, section 9).

**Storage.** Zone-redundant by default (`storageSku=Standard_ZRS`: three copies in three zones of
the region; `Standard_LRS` in a region without zones). An account made by an earlier deployment
with LRS is not converted by changing the parameter: keep `storageSku=Standard_LRS`, or convert it
first (portal → the account → **Redundancy**, or `az storage account migration start --sku
Standard_ZRS`), then deploy with ZRS. Soft delete keeps a deleted blob or container
`storageSoftDeleteDays` (7) days, so a recording erased by the app is gone for good only then. No
blob versioning: the app never overwrites a file, and versions would only keep erased recordings
longer.

**Auditing.** The SQL server's audit (every sign-in, failed ones too, and every batch run) and the
database's diagnostics go to the workspace; the app's activity log is copied there too, through its
log lines (`docs/operations.md`, "Logs and `LOG_LEVEL`"), so a record of who did what lives outside
the database it describes. In a workspace made here, `auditRetentionDays` (365) keeps the two
tables that hold them (`AzureDiagnostics`, `AppServiceConsoleLogs`) that long at the long-term
rate, beyond `logRetentionDays`; with your own workspace, set its tables' retention there. Example:
`AzureDiagnostics | where Category == "SQLSecurityAuditEvents" and action_name_s == "DATABASE AUTHENTICATION FAILED"`.

The settings the app receives are those of `appconfig/app-settings.production.template.json`
(`NODE_ENV=production`, `TRUST_PROXY_HOPS=1`, `WEB_DIST`, `WEBSITE_RUN_FROM_PACKAGE=1`,
`SCM_DO_BUILD_DURING_DEPLOYMENT=false`, the pools and limits, Blob Storage with `AZURE_CLIENT_ID`)
with the secrets as references.

## Migrations: a separate step

The app applies pending migrations at start only when it has `DATABASE_ADMIN_URL`; `main.bicep`
does not give it one, so the owner's password is never in the app's settings or its process (the
app forgets that connection after the start-up migrations anyway, but it would still be readable in
the settings). Run them before each release, as the owner, with the release's own zip:

```bash
unzip wansurvey-appservice.zip -d wansurvey && cd wansurvey
DATABASE_ADMIN_URL='mssql://wansurvey_owner:<owner password>@<server>.database.windows.net:1433/wansurvey' \
DATABASE_URL='mssql://wansurvey_app:<app password>@<server>.database.windows.net:1433/wansurvey' \
DATABASE_SCHEMA=dbo \
  node dist/db/mssql/migrate.js
```

From a machine (or CI job) that can reach the database, with Node 24 on Linux x64 (the zip's
native modules are built for it), or from the app's **SSH console** (`cd /home/site/wwwroot`). The
two URLs are plain values here (this command does not read Key Vault references); `DATABASE_ADMIN_URL`
exists only in that shell. The migration also creates `wansurvey_app` with the password of
`DATABASE_URL` (a contained user on Azure SQL Database). How the DBA can do it from SQL files
instead, and with other user names: `infra/sql/02-migrate.md`.

Without the migrations the app does not fail: it shows the installation wizard, which says what is
missing and starts the app by itself once the database is ready.

## Database sign-in with Microsoft Entra

By default the app signs in to Azure SQL as the SQL user of `databaseUrl`, with its password in the
Key Vault. With `databaseAuth=managed-identity` it signs in with its managed identity instead, and
no password exists at all:

1. Give the server a Microsoft Entra administrator: `sqlEntraAdminLogin` (the display name of a
   group of your DBAs, best) and `sqlEntraAdminObjectId` (its object id). Deploy.
2. Signed in as that administrator (SSMS or `sqlcmd -G`, or Azure Data Studio), in the database, run
   `infra/sql/08-entra-app-user.sql` with the identity's client id (deployment output
   `identityClientId`): it makes the database user `wansurvey_app` (`databaseEntraUser`) tied to the
   identity (`CREATE USER … WITH SID = <client id>, TYPE = E`), with the schema as default. It gets
   no permission there: the migrations grant it what the restricted application user may do,
   exactly as with a password (no role, table by table, under row-level security).
3. Migrate with `DATABASE_MANAGE_USERS=false` and the identity's URL (the migrations do not make
   Entra users, and say so if asked to):
   ```bash
   DATABASE_ADMIN_URL='mssql://wansurvey_owner:<owner password>@<server>.database.windows.net:1433/wansurvey' \
   DATABASE_URL='mssql://wansurvey_app@<server>.database.windows.net:1433/wansurvey?authentication=managed-identity' \
   DATABASE_MANAGE_USERS=false DATABASE_SCHEMA=dbo node dist/db/mssql/migrate.js
   ```
4. Deploy again with `databaseAuth=managed-identity`: the app's `DATABASE_URL` becomes
   `mssql://wansurvey_app@<server>.database.windows.net:1433/wansurvey?authentication=managed-identity`
   (a plain setting, no secret; the client id is `AZURE_CLIENT_ID`) and `DATABASE_MANAGE_USERS=false`.
   The `database-url` secret is no longer read; delete it from the vault.
5. Optionally, `sqlEntraOnly=true` (`azureADOnlyAuthentication`): SQL logins stop working on the
   server, the owner's password included. The migrations then run as an Entra principal too:
   `DATABASE_ADMIN_URL='mssql://dbo@<server>.database.windows.net:1433/wansurvey?authentication=azure-active-directory-default'`
   signs in as whoever is signed in where it runs (`az login`, a CI job's federated identity), who
   must be the Entra administrator or a member of its group. A read-only user for BI with a password
   (`DATABASE_READONLY_URL`) cannot sign in then either: make it an Entra user or group the same way.

`authentication=` in a database URL takes `sql` (the default: user and password), `managed-identity`
(the app's identity; `clientId=` or `AZURE_CLIENT_ID` for a user-assigned one) or
`azure-active-directory-default` (whoever is signed in: Azure CLI, environment, workload identity).
A URL with Entra holds no password; its user part is only the name of the database user, for the
migrations' grants.

## Alerts

With `enableAlerts=true` (the default), `main.bicep` makes these alerts, sent to `alertEmails` (an
action group; with none, they show in the portal only). They watch symptoms, not causes:

| Alert                        | Fires when                                                                                 | Severity |
| ---------------------------- | ------------------------------------------------------------------------------------------ | -------- |
| `<name>-health-check`        | The health check (`/health`, database included) fails on the instance (5 minutes)          | 1        |
| `<name>-http-5xx`            | More than 5 % of requests answer 5xx over 15 minutes (at least 20 requests; not `/health`) | 1        |
| `<name>-sync-latency`        | Interview sync p95 above 2 s over 15 minutes (the SLO, `docs/operations.md`)               | 2        |
| `<name>-submit-latency`      | Web survey submission p95 above 1 s over 15 minutes (the SLO)                              | 2        |
| `<name>-failed-jobs`         | A background job failed for good, after its retries (`failed for good` in the app's log)   | 2        |
| `<name>-sql-cpu`, `-sql-dtu` | Database CPU (and DTU, on the DTU tiers) above 80 % for 15 minutes                         | 2        |
| `<name>-sql-storage`         | Database storage above 85 % of its maximum size                                            | 2        |
| `<name>-availability`        | The availability test fails from 2 of its 3 locations (only with `enableAppInsights`)      | 1        |

The availability test asks `https://<publicUrl>/api/v1/public/about` every 5 minutes from three
regions, expecting 200 and a certificate valid for at least 14 more days. It does not ask
`/health`, which answers only the platform (`HEALTH_ALLOWED_IPS`); the health check alert covers
the database. The request and job alerts query the workspace (`AppServiceHTTPLogs`,
`AppServiceConsoleLogs`), so they need the app's diagnostic setting, which `main.bicep` makes. The
SQL alerts exist only for a server made here (`createSqlServer=true`). Adjust a threshold in the
portal, or in `main.bicep` and deploy again.

## Checking a change before deploying it

CI builds `infra/azure/main.bicep` and lints it with the rules of `infra/azure/bicepconfig.json`
(job **bicep**; an error-level finding fails it). To see what a deployment would change in your
resource group, before running it:

```
az deployment group what-if -g <group> -f infra/azure/main.bicep -p <the same parameters>
```

It needs your Azure sign-in, so it is not in CI.

## First deployment

1. Deploy `main.bicep` (above). With an existing server (`createSqlServer=false`) the DBA first makes
   the database (`infra/sql/01-create-database.sql`).
2. Open the database to the app (private endpoint or `sqlFirewallRules`) and to wherever the
   migrations run.
3. Build the zip (CI job **package**, on pushes to `main` and tags: artifact
   `wansurvey-appservice-<commit>`, with its SHA-256 in the run summary and a build provenance
   attestation; check it with `gh attestation verify wansurvey-appservice.zip -R <owner>/<repo>`).
4. Run the migrations (above).
5. The first administrator: as the owner, run `infra/sql/06-initial-admin.sql` with their UPN
   (`INITIAL_ADMIN_USER` needs `DATABASE_ADMIN_URL` in the app, which this layout leaves out).
6. Upload the zip with your Entra sign-in:
   `az webapp deploy -g <group> -n <name> --src-path wansurvey-appservice.zip --type zip`
   (or Kudu → Zip Push Deploy, `docs/appservice-zip.md`). With `WEBSITE_RUN_FROM_PACKAGE=1` it is
   mounted read-only and the app restarts on it. Then stop the staging slot, which has no code yet
   (`az webapp stop -g <group> -n <name> --slot staging`).
7. Check `https://<app>/health` from the platform (it answers only `HEALTH_ALLOWED_IPS`), sign in
   with Microsoft, and look at the logs (Log stream, or `AppServiceConsoleLogs` in Log Analytics).

Each later release: migrations with the new zip (step 4), then the upload to the staging slot and
the swap (`docs/appservice-zip.md`, "Releasing through the staging slot"), which keeps the app
answering throughout; the migrations must therefore work with the version still running.

### Settings by hand (no Bicep)

`appconfig/` has the settings ready for App Service's **Environment variables → Advanced edit**, which takes JSON:

| Template                                           | For                                                                                    |
| -------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `appconfig/app-settings.development.template.json` | A development app: passwords and Microsoft, e-mail to the log, smaller pools and heaps |
| `appconfig/app-settings.production.template.json`  | Production: the same settings `main.bicep` sets (Microsoft only, SMTP, Blob Storage)   |

1. Copy the template without `.template` (`app-settings.production.json`): git ignores everything in `appconfig/` but the templates, so the filled copy never reaches the repository.
2. Replace every `<…>` value; the text of each says `REQUIRED`, `OPTIONAL` or `CONDITIONAL` (and when): fill in the required ones, the conditional ones that apply, and delete the entries you do not need (an `OPTIONAL` or `CONDITIONAL` placeholder left as it is counts as not set; a `REQUIRED` one stops the app, naming it). Secrets are best as Key Vault references (`@Microsoft.KeyVault(SecretUri=…)`). Leave `DATABASE_ADMIN_URL` out when the migrations run as a separate step (above).
3. Paste the whole array into Advanced edit and save (the app restarts).

Microsoft sign-in takes all of `ENTRA_TENANT_ID`, `ENTRA_CLIENT_ID`, `ENTRA_CLIENT_SECRET` and `ENTRA_REDIRECT_URI` or none (the API refuses to start otherwise); in development, delete those entries to go without. A test (`apps/api/test/appservice-settings.test.ts`) checks that each template, filled in, starts the app, and that it holds the zip's settings and none of the containers'.

### Restarts and the graceful shutdown

App Service stops the app with SIGTERM on every restart, deploy and slot swap, and kills it after
`WEBSITES_CONTAINER_STOP_TIME_LIMIT` seconds. `main.bicep` sets it to 60 (the templates in
`appconfig/` too), longer than the app's own `SHUTDOWN_TIMEOUT_MS` (25 s): the app stops taking
requests, lets those under way and the jobs in memory finish, then closes its database pool and
exits ([`docs/appservice-zip.md`](appservice-zip.md#what-each-setting-is)). Set it by hand on an
app created without Bicep; keep it between 30 and 60 s and above `SHUTDOWN_TIMEOUT_MS`.

## Capacity

One process on one instance: the limits (CPU, restarts, rate limits in memory, slots) are in
[`docs/appservice-zip.md`](appservice-zip.md#limits-of-one-process-on-one-instance), and pool sizes
and timeouts against the database's limits in [`docs/concurrency.md`](concurrency.md). For large
waves, move to `sku=P1v3` (2 vCPU, 8 GB) with `WEB_CONCURRENCY=auto` (one HTTP process per vCPU;
lower `DB_POOL_MAX` so that their connections together fit the database) and a larger
`sqlDatabaseSku` before adding instances:
more than one instance needs Redis and the separate worker again (the container images in
`apps/*/Dockerfile`, used today only by `docker-compose.yml` for development).

### Sources

- Microsoft, [run your app from a ZIP package](https://learn.microsoft.com/azure/app-service/deploy-run-package) (`WEBSITE_RUN_FROM_PACKAGE`).
- Microsoft, [Key Vault references in App Service](https://learn.microsoft.com/azure/app-service/app-service-key-vault-references) (`keyVaultReferenceIdentity`, Key Vault Secrets User).
- Microsoft, [environment variables and app settings reference](https://learn.microsoft.com/azure/app-service/reference-app-settings) (`WEBSITES_CONTAINER_STOP_TIME_LIMIT`).
- Microsoft, [disable basic authentication in App Service deployments](https://learn.microsoft.com/azure/app-service/configure-basic-auth-disable).
- Microsoft, [access restrictions](https://learn.microsoft.com/azure/app-service/app-service-ip-restrictions), including the SCM site.
- Microsoft, [health check](https://learn.microsoft.com/azure/app-service/monitor-instances-health-check): a ping a minute, `WEBSITE_HEALTHCHECK_MAXPINGFAILURES` 2–10.
- Microsoft, [staging environments](https://learn.microsoft.com/azure/app-service/deploy-staging-slots) (swap, `WEBSITE_SWAP_WARMUP_PING_PATH`, `WEBSITE_SWAP_WARMUP_PING_STATUSES`).
- Microsoft, [long-term retention](https://learn.microsoft.com/azure/azure-sql/database/long-term-retention-overview) and [automated backups](https://learn.microsoft.com/azure/azure-sql/database/automated-backups-overview) of Azure SQL Database.
- Microsoft, [data protection for Blob Storage](https://learn.microsoft.com/azure/storage/blobs/data-protection-overview) (soft delete).
- Microsoft, [Microsoft Entra authentication for Azure SQL](https://learn.microsoft.com/azure/azure-sql/database/authentication-aad-overview) and [CREATE USER](https://learn.microsoft.com/sql/t-sql/statements/create-user-transact-sql) (`WITH SID … TYPE = E`).
- Microsoft, [auditing for Azure SQL Database](https://learn.microsoft.com/azure/azure-sql/database/auditing-overview) to Log Analytics.
- Microsoft, [Bicep linter](https://learn.microsoft.com/azure/azure-resource-manager/bicep/linter) and [what-if](https://learn.microsoft.com/azure/azure-resource-manager/bicep/deploy-what-if).
