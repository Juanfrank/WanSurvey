# Running on Azure App Service (zip on Node 24, one instance)

WanSurvey runs on **one** Azure App Service: a Linux plan (**Premium v3 P0v3** by default) with a
single Web App that runs the built app from a zip on App Service's own **Node 24** (no containers,
no Redis), next to **Azure SQL**, a **storage account** for export files and recordings, and a
**Key Vault** for the secrets. What runs inside the app, and how to do every step in the portal
instead, is in [`docs/appservice-zip.md`](appservice-zip.md). `infra/azure/main.bicep` creates all
of it.

## What `main.bicep` creates

| Resource                      | Settings                                                                                                                                                                                                                                                                                |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User-assigned identity        | `<name>-id`: the app reaches Key Vault and Blob Storage with it (no keys, no passwords for Azure resources)                                                                                                                                                                             |
| Key Vault                     | RBAC (no access policies), soft delete and purge protection; **Key Vault Secrets User** for the identity; its audit log to Log Analytics. Holds `database-url`, `encryption-key`, `entra-client-secret` and `smtp-url`                                                                  |
| Azure SQL server and database | `wansurvey` (`sqlDatabaseSku`, `S1` by default), TLS 1.2 minimum. `createSqlServer=false` uses an existing server instead (the DBA makes the database: `infra/sql/01-create-database.sql`). No firewall opening by default (below)                                                      |
| Storage account               | StorageV2, LRS, TLS 1.2, no account keys, no public blobs; containers `exports` and `interview-audio`; **Storage Blob Data Contributor** for the identity; lifecycle rules deleting exports after 8 days and recordings after 3660                                                      |
| App Service plan              | Linux, `sku` (P0v3), **one instance**: background jobs and rate limits live in the one process (no autoscale)                                                                                                                                                                           |
| Web App                       | `NODE\|24-lts`, startup `npm start`, HTTPS only, TLS 1.2 (site and SCM), FTP off, HTTP 2.0, Always On, health check `/health`; `keyVaultReferenceIdentity` = the identity; **basic-auth publishing off** for SCM and FTP; optional access restrictions for the app and for the SCM site |
| Log Analytics workspace       | `<name>-logs` (or `logAnalyticsWorkspaceId`): the app's diagnostic settings send `AppServiceConsoleLogs` (its JSON log lines) and `AppServiceHTTPLogs` there                                                                                                                            |
| Application Insights          | Only with `enableAppInsights=true`, on the workspace; its connection string goes in `APPLICATIONINSIGHTS_CONNECTION_STRING`                                                                                                                                                             |

## Deploy the infrastructure

```
az deployment group create -g <group> -f infra/azure/main.bicep \
  -p name=wansurvey publicUrl=https://encuestas.example.org \
     entraTenantId=<directory id> entraClientId=<client id> entraAllowedDomains=agency.org \
     mailFrom='WanSurvey <encuestas@example.org>' \
     sqlAdminPassword=<owner password> \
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
   mounted read-only and the app restarts on it.
7. Check `https://<app>/health` from the platform (it answers only `HEALTH_ALLOWED_IPS`), sign in
   with Microsoft, and look at the logs (Log stream, or `AppServiceConsoleLogs` in Log Analytics).

Each later release: migrations with the new zip (step 4), then the upload (step 6).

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
