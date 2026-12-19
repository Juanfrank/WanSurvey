# WanSurvey

WanSurvey is a multi-tenant platform for survey data collection. A questionnaire is designed once and fielded by phone (CATI), face to face on a tablet (CAPI), on the web (CAWI) or on paper (PAPI).

## Status

The MVP is built in 13 vertical slices; all thirteen are done.

| Slice | Scope                                                                                                                                                                                                                                                                                                                                                                                                                 | State |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| 1     | **Foundations**: monorepo, CI, Docker, SQL Server with row-level security, auth (Argon2id, cookie sessions, TOTP 2FA, CSRF, rate limiting, Microsoft Entra ID sign-in), tenants, users and roles, projects, audit log                                                                                                                                                                                                 | ✅    |
| 2     | **Schema and logic engine**: Zod questionnaire schema, expression parser and evaluator, routing, validation, piping, static analysis                                                                                                                                                                                                                                                                                  | ✅    |
| 3     | **Renderer and test mode**: every question type in all four modes (PAPI as a print-style paper form), keyboard operation, English/Spanish, web app with sign-in (password and Microsoft), organisation switcher, waiting-for-access page, and the designer preview with path tracer and saved test scenarios                                                                                                          | ✅    |
| 4     | **Questionnaire designer**: projects and questionnaires, keyboard-driven outline, editors for every item type, mode variants, scripts, quotas, visual condition builder, autosaved drafts with conflict detection, publish checks (errors, saved scenarios, breaking-change mapping) and immutable versions                                                                                                           | ✅    |
| 5     | **Cases and assignments**: CSV/XLSX sample import with column mapping and a validation report, the case list with filters, bulk assignment, assignment rules with quotas, case history, and personal data masked with audited reveal                                                                                                                                                                                  | ✅    |
| +     | **Review round additions**: drag-and-drop outline, translation export/import (CSV, XLIFF 2.0), version comparison, comments on items, question library, light co-editing (presence and three-way merge), per-project settings (automatic personal data for interviewers, open pool of cases), geocoding with OpenStreetMap and a case map, duplicate detection across projects, translated engine and server messages | ✅    |
| 6     | **Interview runtime and autosave**: interviewer screen (case details, section navigator, notes, pause, keyboard shortcuts), answers kept on the device in IndexedDB and synced in numbered batches, "Saved" only when the server has them, timing and navigation paradata, server-checked submission, and the full answer history per case                                                                            | ✅    |
| 7     | **CATI**: call queue with callbacks first, locks so no case is served twice, calling hours in the respondent's time zone, outcomes mapped to AAPOR dispositions with retries, callbacks and appointments, scripts, and a keyboard-first Phone calls workspace with timers and the case's call history                                                                                                                 | ✅    |
| 8     | **CAPI offline**: installable app with a service worker, cases downloaded to one device, interviews started, continued and submitted with no connection and sent automatically when back online, optional location at start and end, and supervisor release of a lost device                                                                                                                                          | ✅    |
| 9     | **CAWI and e-mail**: invitation and reminder wording with preview, waves with reminders and a send funnel, tracking of opens and clicks, bounce webhook and do-not-e-mail list, unsubscribe, lawful-basis check, and the respondent survey (phone-friendly, resumable on any device) plus open links                                                                                                                  | ✅    |
| 10    | **PAPI**: printable forms per case with a QR code and the paper form, keying by clerks (typed or scanned case id, numeric codes, the date and duration written on the form), and double entry with a supervisor's list of differences to resolve                                                                                                                                                                      | ✅    |
| 11    | **Review**: statuses (in review, approved, returned with comments, rejected), a queue with quality flags and a random sample, a review screen with timings, notes, history and comment threads per question, corrections that re-run the logic, and coding of “other” answers                                                                                                                                         | ✅    |
| 12    | **Metrics, dashboards and exports**: a background worker (BullMQ, Redis), a live dashboard (Server-Sent Events), interviewer metrics with AAPOR rates and outliers, topline and crosstabs, a printable summary and read-only links for clients, and exports to CSV, Excel, SPSS, Stata and a codebook                                                                                                                 | ✅    |
| 13    | **Hardening**: accessibility audit (keyboard-only web survey, 44 px targets, 200% zoom, reduced motion, shortcut map per project), strict Content-Security-Policy and security headers, encrypted personal fields, retention with anonymisation, data subject export and erasure, a bundle budget, k6 load scripts, and the operations, security (ASVS L2) and accessibility guides                                   | ✅    |

Releases follow [Semantic Versioning](https://semver.org/); the current version is in `package.json`, what changed in each release is in [`CHANGELOG.md`](CHANGELOG.md), and what comes next is in [`docs/roadmap.md`](docs/roadmap.md).

Background reading:

- [`docs/architecture.md`](docs/architecture.md): how the pieces fit together
- [`docs/dev-database.md`](docs/dev-database.md): a development database on a SQL Server you run yourself, without Docker (`db:dev`)
- [`docs/logic-language.md`](docs/logic-language.md): the expression language
- [`docs/decisions.md`](docs/decisions.md): assumptions taken where the spec was ambiguous
- [`docs/adr/0001-quality-integration-and-channels.md`](docs/adr/0001-quality-integration-and-channels.md): what to build next and in which order (audit export, fraud risk score, integration API and webhooks, SMS, interview audio, web notifications, organisation theme)
- [`docs/adr/0002-people-registry-and-no-contact.md`](docs/adr/0002-people-registry-and-no-contact.md): the people registry by contact value, the no-contact list, exclusion by channel and the "do not contact" outcome
- [`docs/sso-entra.md`](docs/sso-entra.md): connecting an organisation's Microsoft Entra ID (Azure AD) for sign-in
- [`docs/integration-api.md`](docs/integration-api.md): the read-only API for other systems, with keys per organisation
- [`docs/operations.md`](docs/operations.md): running it in production (processes, configuration, jobs, backups, retention)
- [`docs/bi.md`](docs/bi.md): the analysis model (the `bi_` tables and views) for BI tools and SQL: snowflake and flat table, refreshed by the worker
- [`docs/azure.md`](docs/azure.md): running on one Azure App Service (the zip on Node 24, one instance, `infra/azure/main.bicep`) with Azure SQL, Blob Storage, Key Vault and Log Analytics
- [`docs/security.md`](docs/security.md): the OWASP ASVS level 2 checklist and personal data handling
- [`docs/accessibility.md`](docs/accessibility.md): WCAG 2.2 AA audit results and the keyboard map
- [`docs/releasing.md`](docs/releasing.md): versions, the changelog, commit messages and how a release is made
- [`docs/acceptance.md`](docs/acceptance.md): the MVP acceptance criteria and the tests that prove them

Questionnaires are written and conducted in Spanish; other languages can be added and are edited one at a time. The interface is in Spanish by default, with English available.

## Requirements

- Node 24.22.1 or newer (LTS; `.nvmrc`, CI and the Dockerfiles use 24.23.0; 24.22.1 was a security release)
- pnpm 10
- SQL Server 2022 (or Azure SQL Database)
- Redis 7 (unused until the background worker; e-mail runs in-process for now, W5)

## Getting started

1. Install dependencies and start the database and Redis (or use your own SQL Server):

   ```bash
   pnpm install
   docker compose up -d mssql mssql-init redis   # SQL Server with an empty `wansurvey` database
   ```

2. Configure the API:

   ```bash
   cp apps/api/.env.example apps/api/.env
   # set ENCRYPTION_KEY to the output of: openssl rand -base64 32
   ```

   Deploying to Azure App Service without containers: [`docs/appservice-zip.md`](docs/appservice-zip.md)
   (what each setting is: [its settings section](docs/appservice-zip.md#what-each-setting-is)).
   Planned work: [`docs/roadmap.md`](docs/roadmap.md).

   Other confidential files (production environment files, keys, certificates) go in
   `appconfig/`: git ignores everything in it but the folder itself and the App Service settings
   templates (development and production; see `docs/azure.md`).

3. Build, migrate and seed. Migrations create and update the restricted `wansurvey_app` user.

   ```bash
   pnpm build
   cd apps/api
   set -a; . ./.env; set +a
   pnpm db:migrate
   pnpm db:seed      # organisations "demo" and "demo2", one user per role, password = SEED_PASSWORD
   pnpm db:seed-demo # optional: a team and 60 completed interviews for dashboards and exports
   pnpm dev          # http://localhost:3000/health, OpenAPI at /docs (not in production)
   pnpm dev:worker   # background jobs, when REDIS_URL is set (otherwise they run in the API)
   ```

4. In another terminal, start the web app (it proxies `/api` to port 3000):

   ```bash
   pnpm --filter @wansurvey/web dev   # http://localhost:5173
   ```

   Sign in, then open **Projects → Household Survey 2026**. Its tabs hold the questionnaires, the 50 seeded cases, **Import sample** (CSV or Excel with one row per case) and **Assignments**. Open a questionnaire to edit the seeded questionnaire in the designer, or **Questionnaire preview** to run the samples (or your own JSON) in any mode.

Seeded accounts log in with their e-mail only, for example `project.manager@demo.wansurvey.test`. That account belongs to two organisations, `demo` and `demo2`, and can switch between them. Every account that signs in with a password must set up two-step verification (TOTP, an authenticator app) at its first sign-in. For a local demo, `PASSWORD_2FA_REQUIRED=false` in `apps/api/.env` asks it only of the owner and admin accounts; the setting is refused in production (`NODE_ENV=production`), and the end-to-end tests run with it.

An installation for **one organisation** sets `SINGLE_TENANT=true`: choosing and switching
organisations, and the "whole installation" settings, are hidden and refused, and the seed makes
`demo` alone. On a database with several organisations it serves one (`SINGLE_TENANT_ORG`, or the
oldest) and closes every door of the others until the setting is removed. See
[`docs/single-tenant.md`](docs/single-tenant.md).

## Checks

```bash
pnpm lint && pnpm format:check
pnpm typecheck
pnpm test
```

`pnpm test` runs the unit suites:

| Package             | What it covers                                                                                                                                                                                 |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/schema`   | Schema validation                                                                                                                                                                              |
| `packages/logic`    | Unit tests, fast-check properties, and a performance test on a 500-item questionnaire                                                                                                          |
| `packages/renderer` | Every control and layout in each mode, keyboard behaviour, Spanish, the paper form; axe-core accessibility checks                                                                              |
| `apps/web`          | API client, sign-in redirects and the waiting page                                                                                                                                             |
| `apps/api`          | `pnpm test` needs no database; `pnpm test:mssql` runs the rest against a SQL Server. Covers isolation by organisation, auth and 2FA, the full role × endpoint denial matrix, and the audit log |

`pnpm test:coverage` runs the same suites of `apps/api` and `packages/*` measuring coverage (V8): each has thresholds a little under its numbers when they were set (`coverage.thresholds` in its `vitest.config.ts`), so coverage cannot drop unnoticed; CI runs it in the `coverage` job. Raise a threshold when the number goes up. `apps/api` measures only the tests that need no database (about a quarter of its code), as most of it is covered on SQL Server. Mutation testing (Stryker on `packages/logic`, weekly) is a next step, not done: it needs `@stryker-mutator/core` and its Vitest runner as new development dependencies.

The tests that need a database run with `pnpm --filter @wansurvey/api test:mssql`, against the SQL Server of `MSSQL_ADMIN_URL` (the owner) and `MSSQL_URL` (`wansurvey_app`); they create the `wansurvey_test` database themselves. CI starts a SQL Server container for them.

End-to-end tests (Playwright, Chromium) run the built API and web app against a fresh `wansurvey_e2e` database:

```bash
pnpm build && pnpm e2e
```

They cover:

- a CATI interview completed with the keyboard only;
- path changes and the tracer;
- CAWI at phone width and the PAPI form;
- saved scenarios;
- sign-in, organisation switching and the waiting page;
- Microsoft sign-in redirects;
- browser accessibility checks, including colour contrast.
