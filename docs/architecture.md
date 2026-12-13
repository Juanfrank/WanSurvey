# Architecture

```
packages/schema    Zod contracts shared by every client and the API (questionnaire, answers,
                   interview, paradata, dispositions, RBAC matrix)
packages/logic     Pure TypeScript. No DOM or Node APIs (enforced by lint). Parser, evaluator,
                   type checker, piping, static analyzer, compiler and routing engine
packages/fixtures  Sample questionnaires shared by tests, the preview and seeds
packages/renderer  React: a control per question type, InterviewRunner (modes, keyboard,
                   announcements), PaperForm (PAPI print layout); English and Spanish
apps/api           NestJS API: auth (global accounts, several organisations each), tenants,
                   users and roles, projects, audit. Later: cases,
                   interviews, sync
apps/web           Vite SPA: sign-in (password, TOTP, Microsoft), organisation switcher,
                   waiting page, designer preview with path tracer and test scenarios.
                   Later: respondent (CAWI) bundle, CAPI PWA
apps/worker        (slice 9+) BullMQ jobs: e-mail, reminders, exports, stats aggregation
```

## One logic engine everywhere

`@wansurvey/logic` compiles a questionnaire into plain JSON (`CompiledQuestionnaire`). That JSON is:

- stored next to the published version, together with its SHA-256 `hash`;
- downloaded to offline tablets;
- loaded by the API.

`createInterview(compiled, { mode, context, now, seed, state })` returns an `InterviewSession`. It provides answering, routing, validation, navigation, piping and options, using the same code on the client and the server. On submit, the server calls `verifySubmission` and flags any path mismatch.

### Routing

Each change triggers a walk of the questionnaire in document order. The walk decides every node's status (`active`, `hidden`, `skipped`, `notInMode` or `ended`) and records why. Answers that fall off the path are moved to a stash during the walk itself, so later conditions never see stale answers. Values are restored if the path returns.

Expression results are cached per node and roster row. The compile-time **dependency graph** (variable → dependent nodes) invalidates only the nodes whose inputs changed. With 500 items, a change takes under 1 ms (median) in CI; the spec target is 20 ms on a mid-range tablet.

### Determinism

The following inputs are fixed per session, so a client and the server always agree:

- clock: `today()`;
- the randomisation seed;
- language and mode.

A fast-check property test drives random answer sequences and checks that the resulting state is a fixed point when replayed from a JSON round-trip of the compiled questionnaire.

## API request lifecycle

```
cookie ws_sid=<tenantId>.<token>          (__Host-ws_sid in production)
  → ThrottlerGuard (global; stricter limit on login and 2FA routes)
  → AuthGuard:  session lookup inside withTenant(tenantId)   [RLS]
                idle/absolute expiry, user still active
                MFA state (enroll / pending → 403 unless the route allows it)
                CSRF header on non-GET requests
                @RequirePermission(permission, { projectParam | anyProject })
  → controller → service → Database.withTenant(tenantId, tx => …)  [RLS]
                           AuditService.record(tx, …) in the same transaction
```

The database is split into two roles:

| Role                             | Owns tables | RLS                                                        | Used for                |
| -------------------------------- | ----------- | ---------------------------------------------------------- | ----------------------- |
| Owner (`DATABASE_ADMIN_URL`)     | yes         | not applied                                                | migrations and seeding  |
| `wansurvey_app` (`DATABASE_URL`) | no          | always applied (`NOBYPASSRLS`, `FORCE ROW LEVEL SECURITY`) | everything the API does |

## Extension points kept open

- `Invitation.channel` is an enum (`email | sms | whatsapp`) from day one, for Phase 2 WhatsApp and SMS.
- `Mailer` is a port. Provider adapters plug in without code changes elsewhere.
- Dispositions carry AAPOR codes, so response-rate metrics (slice 12) can be computed directly.
- `QuotaProvider` lets the server supply live quota-cell state.
- `TraceEntry.reason` feeds the designer's path tracer (slice 3).

## Renderer and test mode

The renderer draws from a live `InterviewSession`. Wording, options and validation come from the session, so what the preview shows is exactly what the engine decides.

- **Interviewer modes (CATI, CAPI):** one question per screen.
- **CAWI:** pages split at page breaks and sections on wide screens, one question per page on phones.
- **PAPI:** `PaperForm` lays the compiled questionnaire out as a paper form, and `describeCondition` turns routing into instructions such as "If Q4 is not “Married” (1) → go to Q6".

The preview (`apps/web/src/preview`) validates, analyses and compiles questionnaires in the browser, so no server round trip is needed.

Changing the mode, date, case data or quotas rebuilds the session from its current state, so a single run can be checked in every mode.

Each run is recorded as a **scenario**: the answers in order plus the resulting path, outcome and answers. `runScenario` (in `@wansurvey/logic`) replays it; in the designer, scenarios are stored on the server and every one runs on publish.

## Designer, drafts and versions

```
questionnaires (one per questionnaire)       questionnaire_versions (immutable)
  draft (jsonb, may be invalid)                version 1, 2, … · definition · compiled · hash
  draft_revision  ──optimistic lock──▶         mapping from the previous version (breaking changes)
questionnaire_scenarios (saved test runs) ──run on every publish──┘
```

- **Draft.** The designer (`apps/web/src/designer`) edits the questionnaire JSON in memory: pure tree edits (`tree.ts`), undo/redo, and an autosave 1.5 s after the last change. Each save sends the revision it started from; if someone else saved in between, the API answers `409 DRAFT_CONFLICT` and the designer merges (below). Diagnostics run in the browser on every change (the same `analyze` as the server).
- **Removing an answer.** Removing an option of a question (`useOptionRemovalCheck`, `optionRemoval.ts`) runs the analyzer on the draft without it and, through the cached version queries, reads up to the 20 newest published or retired versions: when a version's question of the same name has the code, or a rule would get a new `unknown_code` problem, it asks first, naming the versions and each rule (item and place, such as "A, skip 1"). An analyzer problem in a rule names the rule (`rulePlace`, from the diagnostic's `field`), and in the item's problems has a button that opens the tab holding it and focuses it (`RuleTargetContext`; rules carry `data-rule` with the analyzer's field).
- **Condition builder.** Conditions are stored as expression text. `toTree` turns an expression into a tree of all/any groups and conditions (variable, `case.*` or function compared with a value, variable or function) when it fits; `fromTree` prints it back through the precedence-aware `printExpr`. `describeCondition` gives the plain-language summary, and "Try it" evaluates the condition against sample answers with the engine's own evaluator.
- **Routing map.** `routingMap()` derives, per item, its show-if, skips (resolved targets), end rules, checks, roster loop and which items read its variable. The Routing tab draws it as a spine with skip arrows; the outline shows the same as badges and arcs.
- **Publish.** `POST …/publish-check` (dry run) and `POST …/publish` run the same checks: Zod format, analyzer errors, every saved scenario, and — against the last published version — `breakingChanges` (removed variables, type changes, removed codes, roster moves, removed grid rows), which must each have a `rename`, `recode` or `drop` mapping. Publishing locks the questionnaire row, compiles, and stores the definition, compiled form, hash and mapping. A trigger keeps versions immutable; only `published → retired` is allowed.
- **Working together.** Every open designer sends a heartbeat (`PUT …/presence`, every 5 s) with the item it is on, and gets back the other editors and the draft's head revision. When the head is newer, `useDraft.sync()` fetches it: with no local edits it is loaded; otherwise `mergeDrafts(base, mine, theirs)` (`merge.ts`) merges three ways against the draft both started from. Items merge by id — content, parent and order separately — and questionnaire-level parts (title, languages, settings, answer sets, scripts, quotas) as whole values, so edits to different items combine and are autosaved. Only the same thing changed differently on both sides opens the conflict dialog, listing what clashed. An item both sides added under the same new id is renamed on the local side first. Being on the same item as someone else shows a notice but never locks.
- **Comments** (`questionnaire_comments`) are threads on an item or the whole questionnaire; replies sit one level deep, and only threads are resolved (a new reply reopens one). Anyone with `questionnaires.comment` or `.edit` writes; clients and reviewers have `comment`.
- **Translations** (`translations.ts` in logic) key every text by item id and field, option code, check id or mode, export CSV or XLIFF 2.0, and apply imports with a preview as one undoable change.
- **Copies and restoring.** A new questionnaire starts blank in the project's languages, from a sample, from a file, or as a copy (`POST …/questionnaires` with `source.kind` `version`, a published version, or `draft`, another questionnaire's draft as it stands; both within the project): the list's "Duplicate…" and a version's "Duplicate as a new questionnaire…". A version's "Restore the draft from this version…" puts its definition in the draft as one change, so Undo takes it back until the page is reloaded.
- **Version comparison** (`compareVersions` in logic) matches items by id and reports added, removed, edited and minimally moved items, field by field.
- **Question library** (`library_items`, per organisation) stores an item, block or roster with the answer sets it uses. `insertFromLibrary` gives clashing ids and names fresh ones (updating references inside the entry) and reuses or renames answer sets.
- Interviews bind to a version (see _Interview runtime_); exports (slice 12) apply the stored mappings to line up data across versions. `GET …/versions` gives each version's `openInterviews` (started on it, in progress or returned): the designer's Versions tab names the current version as the one new interviews get and each older one by the interviews still to end on it, the publish dialog says, when fieldwork is open, that new interviews take the new version and those under way keep theirs, and the designer shows "In the field" while the project is active, the questionnaire takes interviews and a version is out.

## Cases, sample import and assignments

```
upload (CSV/XLSX) ─▶ sample_imports + staged rows ─▶ mapping ─▶ validation report ─▶ commit
                                                                                       │
             sample_fields (case.* dictionary, PII flags) ◀── created/updated ─────────┤
             cases + contacts + case_events ◀── inserted / updated in one transaction ─┤
             assignments (rules) ──── applied to the new unassigned cases ─────────────┘
```

- **Import** (`apps/api/src/cases`): `parseSampleFile` reads CSV (UTF-8 or Windows-1252, delimiter sniffed) or the first XLSX sheet, with the same bounds for both (`MAX_COLUMNS` 500 columns, `MAX_CELLS` 2,000,000 cells of rows × columns, CSV records of at most 64 KB, reading stopped at the first row past the limit); a file it cannot read answers 422 `UNREADABLE_FILE` with a `reason` (`quote_not_closed`, `bad_quote` or `line_too_long` with the CSV `line`, plus the `delimiter` and `encoding` it read with; `too_large`, `too_wide`, `too_long`, `unreadable_xlsx`, `no_sheet`, `not_a_table`, `empty`), which the web turns into the cause in words. Rows are staged in `sample_import_rows`. `suggestMapping` guesses the id (by name: `id`, `id_hogar`, `codigo`, `folio`, `nro_vivienda`…, but never a personal one such as `national_id`; failing that, the first non-personal column whose values are all present and distinct), contact, priority and mode columns and the type and PII flag of other columns; `validateRows` checks ids (missing, repeated, already existing), e-mails, phones (normalised to E.164 with an optional default country code), numbers, dates, priorities and modes. Commit re-validates, creates or updates cases and contacts in batches, records `case_events`, applies the assignment rules and deletes the staged rows.
- **Cases API:** `GET /projects/:id/cases` pages, sorts, searches and filters (including rule expressions evaluated by the logic engine). People with `cases.read_assigned` only see cases assigned to them. Lists always mask personal sample fields; `GET …/cases/:caseId?reveal=pii` returns clear values to `pii.view` holders and writes `case.pii_viewed` to the audit log.
- **Correcting a case's sample:** `PATCH …/cases/:caseId` with `sample` (the case panel's "Correct…") writes only the fields that change. A personal field needs `pii.view` (403 `FORBIDDEN` with `fields`) and is refused on a case whose personal data was erased (409 `CASE_ERASED`); the panel asks to show personal data first and never sends a masked value. The case's `edited` event keeps `{ from, to }` for each field that is not personal and only `{ personal: true }` for a personal one; the audit entry names the fields.
- **Assignment:** bulk assignment by list or filter to active members whose role can conduct interviews or key data; rules (`case.region == 1` → a person, with an optional quota) run oldest first on import and on demand.
- The designer offers the project's sample fields as `case.*` in conditions.
- **Project settings** (`projects.settings`, typed by `ProjectSettings`): whether interviewers see their own cases' personal data automatically (first view audited per case), and whether cases are assigned or taken from an open pool (`POST …/cases/:id/claim` with a conditional update, so concurrent claims cannot both win). Assignment rules run through `AssignmentStrategy` (`strategies.ts`), selected by `assignments.kind`.
- **Duplicates across projects:** validation looks up the file's normalised phones and e-mails in the organisation's other projects (index on `contacts(tenant_id, type, value)`) and adds a non-blocking `duplicate_elsewhere` issue with project names and row counts; the case drawer lists the other projects for people with `cases.read_all`. A project is named, and its count given, only where the person also has `cases.read_all`; a match in any other project only says so (`duplicate_elsewhere_hidden` with row numbers, `elsewhereHidden` in the drawer), so a confidential study is neither named nor sized. The report kept with the import has no project names (whoever opens it later may see fewer projects). No matching value is ever returned.
- **Geocoding:** a `Geocoder` port (`apps/api/src/geo`) with a Nominatim adapter (identifying User-Agent, one request a second, cache by normalised address), chosen by `GEOCODER`. `POST …/geocode` geocodes the project's address contacts in the background, one run per project at a time, kept in `geocode_jobs` so any API process reports it and refuses a second start (a run not heard from for 5 minutes counts as stopped) and records `cases.geocoded`; `GET …/geocode/status` reports progress. Coordinates sit on the contact and are masked with it. `GET …/cases-map` returns points (case id, status, coordinates) for the cases the caller may see; the web map uses Leaflet (bundled, loaded on demand) with OpenStreetMap tiles, plus the same points as a table.

## Interview runtime (slice 6)

```
InterviewRunner ─ change ─▶ useInterview ─▶ IndexedDB (snapshot + numbered outbox) ─▶ POST /interviews/sync
      ▲                          │                                                     │ acks per device
      └── session (logic) ◀──────┘ resume: server state, or the device copy if newer ◀──┘
```

- **Start** (`POST /projects/:id/interviews`): the device sends an id it made; the server binds the latest published version, stores the case data given to the engine, moves the case to _in progress_ (taking it in pool mode) and returns the compiled version and the server time.
- **Every change** in the runner is drained from the session (`drainEvents`), stamped with the interview clock and written to IndexedDB together with the engine snapshot, in one transaction, before the screen reports it. Navigation adds paradata (enter/leave question with time spent, back moves, pauses, focus, notes, language).
- **Sync** (`apps/web/src/interview/sync.ts`): every 3 s, when back online, and on hide/leave with `keepalive`; failures back off up to a minute. `api()` asks for `keepalive` only while the page's keepalive bodies in flight stay under 60 KB (`KEEPALIVE_MAX_BYTES`; browsers refuse a keepalive request past 64 KiB for the page): a larger send goes as a plain request, and what a closing page cuts short stays in the outbox. A web respondent's page sends the same way when it is hidden or closed (`/public/s/:token/sync`). The server applies the run of changes that follows the last acknowledged number, stores answer events and paradata (append-only), and keeps the snapshot only when nothing was missed.
- **Submit**: once everything is acknowledged, the server replays the answers with the engine and finalises the case. The case drawer shows every answer change with who, when and why (path changes included).

## Telephone interviewing (slice 7)

```
Phone calls tab ─ N ─▶ POST /projects/:id/cati/next ─▶ queue (K1) ─▶ lock + open call ─▶ case, numbers, scripts
      │ 1–9, Ctrl+Enter
      ▼
POST /cati/attempts/:id/outcome ─┬─ answered ─▶ start CATI interview ─▶ interviewer screen ─▶ submit ─▶ hook closes the call
                                 ├─ final ─────▶ case finalised
                                 ├─ retry ─────▶ next_contact_at = now + delay
                                 └─ callback ──▶ next_contact_at = booked time (inside calling hours, respondent's zone)
```

- The shared interview runtime moved into `InterviewsService` (`apps/api/src/interviews/interviews.service.ts`): start, numbered sync, submit and case finalisation. Modes build on it; `onSubmitted` hooks let CATI close the call (and, later, CAWI mark the invitation and PAPI compare entries).
- An outcome that closes the case (wrong number, not in service, refused, do not contact) has no undo, so the console saves it on a second press: the first press (the button or Ctrl+Enter) says that it closes the case and turns the button into "Confirm: close the case"; choosing another outcome takes that back. Two presses chosen over an undo, which would have to reopen a finished case and its disposition.
- Calls are stored in `call_attempts` (`mode = 'CATI'`; face-to-face visits without an interview share the table with `mode = 'CAPI'`, see below); cases carry `attempts`, `last_attempt_at`, `next_contact_at`, `callback_user_id` and the call lock. Settings (`projects.settings.cati`): calling hours, attempts per case and retry delays, edited in the Settings tab.
- Supervisors read the phone work in the case list and the case: when a callback is due, in the respondent's time zone (each row with a callback carries `timezone`), whom it is promised to (`callbackUserId`, `callbackName`; none: whoever calls first), the attempts and the latest outcome. `PATCH /projects/:id/cati/callbacks/:caseId` (`cases.assign`, while fieldwork is open) moves a waiting callback (`at`, inside calling hours and not past) and/or gives it to someone else (`userId`, null for anyone); a case held by someone else goes with it, and the case's history records `callback_moved`. `NO_CALLBACK` (409) when the case has none waiting.
- An empty queue out of calling hours says when calling can start: `POST /projects/:id/cati/next` answers 204 with `x-queue-reason: outside_hours`, `x-calling-hours: 09:00-20:00` and `x-calling-opens` (the earliest moment the hours open for a case in the queue, each in its respondent's zone); `GET /projects/:id/cati/peek` sends the same as `hours` and `opensAt`.
- Scripts: `session.scriptsFor(anchor)` returns the questionnaire's scripts for the mode at an anchor (start, end, section, item, call outcome), piped with the case, respondent and interviewer. The calls tab shows the introduction and outcome scripts; the runner shows start, section and item scripts above the question in interviewer modes; the closing script appears before submitting.

## Offline face-to-face interviewing (slice 8)

```
My device page ─ download ─▶ POST /projects/:id/capi/checkout ─▶ IndexedDB: versions, cases, interviews
     │ offline: start / continue / submit (queued)                         │
     ▼                                                                     ▼
interviewer screen (device copy) ─▶ numbered outbox ─ online ─▶ POST /interviews/sync (start creates the interview)
                                                             └▶ POST /interviews/:id/submit ─▶ POST …/capi/checkin
```

- IndexedDB (`apps/web/src/interview/store.ts`, version 3: one database per person, `wansurvey-u-<user id>`, case data, answers and the outbox sealed with a non-extractable AES-GCM key kept in its `keys` store, `vault.ts`; see docs/security.md, "Offline devices") adds `versions` (compiled questionnaires by version id) and `cases` (downloaded cases with their state: ready, started, queued, done). A local interview can carry `meta` (what is needed to open it offline), `start` (sent until the server has created it) and `submit` (a queued submission).
- `apps/web/src/interview/device.ts`: download, start on the device, sync everything (changes, then queued submissions, then visits without an interview, then check-in of finished cases), give back.
- **Visits without an interview** (`apps/web/src/interview/visits.ts`, decision D6): recorded on a downloaded case with no connection needed, kept in the case's copy (`DeviceCase.visits`, sealed like the rest of it) until a sync sends them to `POST /projects/:id/capi/visits`, which stores each as a `call_attempts` row of mode `CAPI` with the device's id (a resend is recorded once), applies the contact rules (`decideVisit`, `apps/api/src/capi/visits.ts`: closing outcomes, `capi.maxVisits`, appointments) and answers the case's disposition. A case a visit closed is checked in with the finished ones. The checkout carries the case's earlier visits; the case details (`visits`, `maxVisits`) and history (`visit` events) show them to supervisors. The telephone's queue, call windows, shift counts and dial counts read only `mode = 'CATI'` rows; the final disposition and the outcome rates read both.
- The My device page (`/projects/$projectId/device`) syncs on arrival, every 30 seconds and when the connection returns, and shows the connection, the last sync and what is waiting. Each downloaded case says, from the device's copy, how to reach the household: its addresses and the personal fields the project marks as needed in the field (H12), as this interviewer may see them (masked values are left out), then the place (district, city, region…, named in English or Spanish). It also says whether the browser promised to keep the site's data (`navigator.storage.persisted()`), with the space used and available (`estimate()`): data not promised may be evicted under storage pressure or, in Safari, after seven days without a visit. Downloading cases first asks for that promise (`persist()`), and when the browser still does not give it, asks the person to confirm in the app's dialog.
- An interviewer's own case list (My cases) on a project with face-to-face work marks each open case "On this device" or "Online only" (`useDeviceCases`, from the device's storage) and says how many are downloaded, with a link to My device. Without a connection the list cannot load: it says so and leads to My device, where the downloaded cases are, instead of «…» and «0 cases».
- The service worker is generated at build time by a small Vite plugin and registered in production builds only, and never on a respondent's page (`/s/`, `/o/`, `/f/`, `/u/`: a web survey answers online and needs no offline copy of the app on someone else's device).
- **A new version waits for the person** (`apps/web/src/sw-update.ts`). The new service worker installs and caches the new shell, then waits: the open pages keep the version they started with, so an interview never changes code half-way. A banner offers "Update now" (the worker takes over and the page reloads) or "Later"; it is not shown on an interview's screen. Leaving every tab of the app also lets the new version in. The app checks for a new version when it comes back to the foreground and every hour. Taking over keeps the previous version's cache (a page still open on it finds its files) and deletes older ones. A page that cannot load one of its files after a deploy (`vite:preloadError`) reloads once, at most every 10 seconds.
- **A page load waits 3 seconds for the network** (`NAVIGATION_TIMEOUT_MS`), then opens the cached app: on a weak connection (lie-fi) the app opens instead of spinning until the browser gives up.
- **Writes to IndexedDB are durable** (`apps/web/src/interview/durable.ts`): every `readwrite` transaction of the interview store, the audio store and the key vault asks for `durability: 'strict'`, so a transaction reported complete is on disk. Chrome's default since version 121 (`relaxed`) reports it once the operating system has it, which a power cut or a tablet's battery running out can lose.
- A closed project leaves the device: the last call of a sync (`POST /interviews/sync` with `projectId` and `projectIds`, the other projects the device holds data of) answers `closedProjects`. Only then, with the changes and queued submissions of that sync already sent, `settleClosedProject` gives the project's cases back and `InterviewStore.purgeProject` removes its cases (personal data included), interview copies, unused questionnaires and sync time, in one transaction that refuses while anything of the project is unsent. What the server no longer takes stays on the device, and My device says so (meta `closed:<projectId>`). Someone who no longer sees the project never opens its device page, so the app also asks on opening (and when the connection returns) which projects the device holds are closed (`sweepClosedProjects`), and syncs those the same way.

## Closing a project

The project's status (`draft → active → closed → archived`, `projects.status`) decides fieldwork and access. `closed` and `archived` count the same: there is no separate "fieldwork closed" status, closing stops fieldwork and withdraws the field roles' access together. `projects.closed_at` keeps when it was first closed (migration `0034`); reopening clears it.

- **Fieldwork stops** for everyone, administrators included: routes marked `@FieldWork()` (start an interview, CAPI checkout, the next call and callback pins, paper scans and claims, assigning, sharing out, claiming, reopening attempts, sending a wave) answer 409 `PROJECT_CLOSED`, and `InterviewsService.start`, `CasesService.assign` and `claim` refuse too. Web links answer 410 `PROJECT_CLOSED` (the respondent page says the survey has closed) and the dispatcher sends no invitation or reminder.
- **Access**: `withoutClosedProjects` (`packages/schema/src/rbac.ts`) filters the session's grants; no role is deleted. A grant stays when its role manages the project (`projects.update`: owners, administrators, project managers) or holds no fieldwork permission (`FIELD_PERMISSIONS`: client viewers); interviewers, supervisors, reviewers and customised roles with a fieldwork permission lose it. A project-scoped grant of a closed project is left out; an organisation-wide one carries `exceptProjects`. The guard answers 403 `PROJECT_CLOSED` to someone who would have had access, the project list leaves the project out, and reopening gives everything back with the cases and assignments as they were.
- **Work done before the close** is not lost: `@AfterClose()` routes (sync, submit, check-in) are checked with the grants held before the close (`heldGrants`), and `lateUploadAllowed` takes an interview of a closed project only from its interviewer and only when it started before `closed_at` (for one started offline, the device's start time, capped at the server clock). Anything newer gets `PROJECT_CLOSED` and stays on the device until the project is reopened. The device's start time is trusted (capped at the server's clock and at the moment the case was downloaded to the device). Moving such an interview to another device, or recording the outcome of a call left open, is refused; the call can still be given back. Reopening an approved interview is refused while the project is closed.
- **Open cases close with it**: closing (or archiving) an open project closes its pending cases (new or assigned, not on a device and not being interviewed) with the final disposition of their history, as completing a questionnaire does (`cases/fieldwork-closure.ts`; `FIELDWORK_CLOSED`, 3.90, only when nothing was recorded; CAPI visits count, as call attempts), with `closure` `project_closed` and a `closed` case event that keeps the disposition and next contact the case had. The outcome rates and the live "final results" then count them as final; cases on a device or being interviewed stay open until that interview is sent. Reopening the project reopens the cases still `project_closed`, to whoever held them, with what they had before and a new deadline period. `GET /projects/:id/closeout` says beforehand how many close (`casesToClose`) and stay open (`casesKeptOpen`), and afterwards how many the closing closed (`casesClosedByClosing`); it also gives until when the latest export's file can be downloaded (`lastExportAvailableUntil`, from `EXPORT_RETENTION_DAYS`).
- **Pending reviews stay as they are**: closing does not approve, reject or block on submitted interviews. Reviewers and supervisors lose the project, so only administrators (who hold every permission and keep it) can still review them, or the project is reopened; the status page lists them before closing, with a link to the queue for whoever reviews, and the close confirmation repeats it. Approving them in bulk or refusing to close was left out: both would decide about data nobody has looked at.
- **Reopening** a project, an exhausted case (new attempts), an expired case or an approved interview is for whoever manages the project (`MANAGE_PROJECT`, `projects.update`); the API refuses it to others and the interface does not offer it.

## Web surveys and e-mail (slice 9)

```
Web survey tab ─ create wave ─▶ POST …/waves ─ send ─▶ invitations (queued, token hashed + encrypted)
                                                          │ dispatcher (every 15 s, 200 per organisation)
                                                          ▼
                                           Mailer (console | file | SMTP) ─▶ respondent's inbox
                                                          │ click /t/c/:token ─▶ /s/:token (respondent page)
                                                          ▼
              GET /public/s/:token ─▶ CAWI interview ─▶ POST …/sync ─▶ POST …/submit ─▶ invitation completed
mail provider ─▶ POST /webhooks/mail (secret) ─▶ delivered / bounced ─▶ do-not-e-mail list (+ to CATI)
```

- Tables: `email_templates`, `waves`, `invitations`, `suppressions`, `open_links` (all under row-level security). Respondent links and webhooks find their organisation through security-definer functions that return only an id and a tenant.
- The respondent page (`apps/web/src/respondent/`) is outside the staff application: no sign-in, the questionnaire's language, pages on wide screens and one question per page on phones. Changes are kept in IndexedDB and sent after each page through the same numbered sync as interviewers'; navigation is recorded so the position reaches the server, and the server re-checks the path on submit.
- Every wave sent lists its personal links under "Links" (`GET …/waves/:id/links`, a page at a time, each listing logged), whatever its channel: a links-only wave's to hand out, an e-mail or SMS wave's to revoke one (it stops opening the survey and getting reminders, and is not sent if still queued) or change its expiry (`PATCH …/links/:linkId`). Before, only links-only waves showed them.
- The funnel per wave counts sent, delivered, opened (approximate), clicked, started, completed and bounced, plus reminders.
- Sending cannot be called back, so the web asks first: `GET …/waves/:id/preview` gives, from the same plan the send uses, how many people the wave reaches, how many it leaves out and why (no address or number, opted out, on the do-not-contact list) and its reminders; for SMS also the segments and the cost. A links-only wave sends nothing and has no preview (400 `NOT_SENT`).

## Paper forms (slice 10)

```
Paper forms tab ─ print ─▶ GET …/papi/forms ─▶ print page: cover (case id + QR) + PaperForm ─▶ browser print / PDF
                ─ key ───▶ GET …/papi/lookup?externalId= ─▶ POST …/interviews (mode PAPI, pass 1 or 2) ─▶ interviewer screen
submit (pass 2) ─▶ compare with pass 1 ─▶ entry_mismatches ─▶ supervisor resolves ─▶ reviewer answer event, case finished
```

- `interviews.entry_pass` tells the first and second entries apart; the start endpoint picks the pass (`PapiService.nextPass`) and refuses a second entry by the same clerk.
- The comparison runs in a submit hook; until every difference is resolved the case stays _in progress_.
- The lookup tells a clerk why a form cannot be keyed without giving the case away: `NOT_FOUND` (404) only for an id that is not in the project, `CASE_NOT_YOURS` (403) for a case someone else holds or is keying, and `CASE_WITHDRAWN` (409) for a withdrawn one (it used to be `CASE_CLOSED`, and 404 to anyone but its holder). None of them sends the case's internal id or its holder; the client says who can assign or reinstate it (a supervisor or the project manager).

## Answer review (slice 11)

```
submit ─▶ hooks: flags + sample (R2, R3) ─▶ review queue ─▶ review screen (engine rebuilt from state)
                                                   │ in review / approve / reject / return (comment)
                                                   ▼
                     returned ─▶ "Returned to me" ─▶ takeover on this device ─▶ fix ─▶ resubmit
correction ─▶ engine setAnswer + validate + walk the path ─▶ reviewer answer events (+ cleared)
```

- Interview columns: `flags`, `sampled`, `submitted_at`, `submissions`, `reviewed_by`, `reviewed_at`; tables `review_comments`, `open_codes`, `coded_texts`.
- The runtime accepts changes and submissions for interviews that are in progress or returned.

## Worker, metrics, dashboards and exports (slice 12)

```
API ── enqueue ──▶ Redis (BullMQ "wansurvey") ──▶ worker: mail.dispatch · stats.refresh · exports.build · stats.nightly
 ▲                                                   │
 └── SSE /projects/:id/live ◀── pub/sub project:<id> ◀┘ (after each stats refresh or export)
```

- `apps/api/src/jobs`: `JobsService` (BullMQ, or inline without `REDIS_URL`) and the bus (`RedisBus`, `LocalBus`). `src/worker.ts` starts the worker.
- `stats_daily` is refreshed per project and day; `MetricsService` reads it with grouped queries over interviews, calls and cases, then applies `metrics.ts`.
- `DatasetService` reads a questionnaire's submitted interviews (any filter) against its latest version; `packages/exporters` turns them into tables (`buildTables`), toplines and crosstabs, and CSV, SPSS, Stata and zip files; Excel and the codebook are written with hucre (`writeXlsxStreamSheets`, one sheet at a time, flat memory; a data sheet past Excel's row limit continues in `name_2`) and sample files in Excel are read with hucre.
- Exports are rows in `exports` with the file (bytea); share links resolve their organisation through a security-definer function, like respondent tokens.
- Web: project tabs Dashboard (EventSource), Metrics, Results (topline, crosstab, client links) and Exports; `/projects/:id/summary` prints; `/share/:token` is public.

## Hardening (slice 13)

- Personal sample fields: `CasesService.pii` (`PiiCipher`) seals on write and opens on read; `PrivacyService` seals leftovers (`pii.encrypt`), applies retention (`privacy.retention`) and answers data subject requests (`PrivacyController`). Erasing answer history goes through `erase_interview_history()`, the only exception to append-only history.
- Headers: the API sets its own; the web app's are in `apps/web/security-headers.ts` (vite preview) and `infra/nginx/templates/default.conf.template` (production).
- Project settings `shortcuts` reach the interviewer screen in the interview payload and in downloaded CAPI cases.
- Docs: [`operations.md`](operations.md), [`security.md`](security.md) (ASVS L2), [`accessibility.md`](accessibility.md), [`acceptance.md`](acceptance.md).
