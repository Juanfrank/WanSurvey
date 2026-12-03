# Security

How WanSurvey meets spec §12, checked against the [OWASP ASVS 4.0.3](https://owasp.org/www-project-application-security-verification-standard/) level 2. Each chapter lists what is in place, with the code or test that shows it, and what is left to the deployment or a later phase. Status: ✅ in place, ◐ partly (or left to the deployment), — not applicable.

## Summary

| Area                    | Status | Where                                                                                                                                                |
| ----------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Transport security      | ◐      | TLS terminates at the load balancer; HSTS from the API (production) and nginx                                                                        |
| Encryption at rest      | ◐      | Database and backups: the hosting provider's disk encryption. Secrets, personal sample fields and contacts: AES-256-GCM in the application (H1, M11) |
| Sessions and CSRF       | ✅     | httpOnly session cookie, hashed session ids, CSRF header on writes                                                                                   |
| Rate limits             | ✅     | Login, CAWI links and open links, webhooks (`test/security.test.ts`, `test/rbac.test.ts`)                                                            |
| Content-Security-Policy | ✅     | `apps/web/security-headers.ts`, `infra/nginx/templates/default.conf.template`; no violations on any page (`e2e/hardening.spec.ts`)                   |
| Dependency scanning     | ✅     | `pnpm audit --prod` in CI                                                                                                                            |
| Tenant isolation        | ✅     | SQL Server row-level security (security policy on `SESSION_CONTEXT`) on every tenant table (`test/mssql/isolation.test.ts`)                          |
| Access control          | ✅     | Role matrix enforced on every endpoint (`test/rbac.test.ts`, 470+ cases)                                                                             |
| Audit                   | ✅     | Logins, role changes, publishes, reassignments, answer changes, exports, downloads, personal data views and erasures                                 |
| Privacy                 | ✅     | Retention with anonymisation, data subject export and erasure (`test/privacy.test.ts`)                                                               |

## V1 Architecture

| Item                             | Status | Notes                                                                                                                                                |
| -------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1.1 Secure development lifecycle | ✅     | Every change is linted, type-checked, unit and E2E tested in CI; decisions in `docs/decisions.md`                                                    |
| 1.2 Authentication architecture  | ✅     | One auth module (`apps/api/src/auth`); every route is protected unless marked `@Public()`                                                            |
| 1.4 Access control architecture  | ✅     | Permissions checked server-side by a global guard; the web app only hides what the server forbids                                                    |
| 1.5 Input/output architecture    | ✅     | Every body and query is parsed by a Zod schema (`ZodPipe`); outputs are JSON                                                                         |
| 1.6 Cryptographic architecture   | ✅     | `ENCRYPTION_KEY` seals fields (rotatable, see [Field encryption](#field-encryption)); keyed hashes come from a separate, stable index root with HKDF |
| 1.8 Data classification          | ✅     | Sample fields and questions are marked personal; masking, encryption, exports and erasure follow the mark                                            |
| 1.14 Configuration               | ✅     | Configuration validated at start (`config.ts`); the application connects as a restricted role                                                        |

## V2 Authentication

| Item                      | Status | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2.1 Password security     | ✅     | At least 10 characters, up to 512, any characters; no composition rules or rotation                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| 2.1.7 Breached passwords  | ◐      | Not checked against breach lists (needs an outbound service); planned with phase 5                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| 2.2 General authenticator | ✅     | Sign-in limited per client address (`LOGIN_RATE_LIMIT` a minute; the address comes from `X-Forwarded-For` only through `TRUST_PROXY_HOPS` proxies, and an IPv6 address counts by its /64, so picking another address of one's own network gives no new allowance); reset links at most 3 an hour per account (`password/forgot` counts a keyed hash of the address, never the address; the ones past it are dropped and answered the same 204; whoever asks three times for someone else's address makes its owner wait up to an hour for a link, the price of not filling the mailbox); session cookies that open no session and refused API keys count against their address (`AUTH_FAILURES_PER_IP`, 60 a minute; past it 429 `TOO_MANY_REQUESTS` before the database is asked), and an unknown cookie gets no rate-limit allowance of its own; an account locks for `LOGIN_LOCK_MINUTES` (15) after `LOGIN_LOCK_AFTER` (10) failed passwords or codes in a row from any address, the right password included; during the lock sign-in answers 401 `INVALID_CREDENTIALS`, as for an unknown address, and the owner is told by e-mail (see below); uniform errors; failures audited |
| 2.4 Credential storage    | ✅     | Argon2id                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| 2.5 Credential recovery   | ✅     | Single-use, expiring reset tokens stored hashed; a new link voids the older ones and using one voids the rest; reset revokes every session; the request answers at once and the same for any address (the lookup and e-mail run in a background job)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| 2.7/2.8 Second factor     | ✅     | TOTP (RFC 6238) required of every account that signs in with a password (Microsoft sign-in relies on the directory's MFA; `PASSWORD_2FA_REQUIRED=false` narrows it to owners and admins in development and tests only, refused in production); secrets encrypted; each code accepted once (the last step is kept); wrong codes count towards the lock, each counted before it is checked (codes sent together cannot all be tried before the lock), and codes are limited per account as well as per session; switching organisation carries over only a factor actually verified (a code, or Microsoft's MFA in its own directory), kept per session as `mfa_method`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| 2.x Federation            | ✅     | Microsoft Entra ID with PKCE, nonce and state in an encrypted cookie (`docs/sso-entra.md`); Microsoft is the only route in production (local accounts need `LOCAL_LOGIN_ENABLED=true` and `NODE_ENV=development`; `true` in production stops the start) (password, reset and invitation routes answer 403) and binds each session to the directory that issued it                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |

### The lock does not reveal accounts

An address without an account can never lock, so answering a locked account differently (a 429 `ACCOUNT_LOCKED`) would tell anyone who tries eleven wrong passwords whether an address has an account. Counting failures for unknown addresses too would hide that, but needs a store keyed by every address anyone types and still differs once the real owner signs in. Instead, while an account is locked `POST /auth/login` does not check the password (so guesses tell nothing), does the same Argon2 work as for an unknown address, and answers the same 401 `INVALID_CREDENTIALS`. The lock stays as strong as before; the owner, who now gets no hint on the sign-in page, receives one e-mail when the lock starts, at most one a day (anyone who knows the address can lock it again every `LOGIN_LOCK_MINUTES`; the notice is counted with the rate limits, in Redis when it is configured). The code step (`2fa/verify`) still answers 429 `ACCOUNT_LOCKED`: whoever reaches it already proved the password.

### Password-mode details (development and tests)

Production signs in with Microsoft only; these hold where passwords are on:

- **Invitations.** Whoever invites sees the invitation link only for an account that the invitation creates (or, when resending, one still pending and invited by that organisation alone). An existing account gets its link by e-mail only, marked `existing=1` so the page asks for the current password. That password counts as a sign-in attempt (the lock applies, a locked account answers 429 `ACCOUNT_LOCKED` without checking), and a wrong one uses the link up. An account still pending that another organisation invited too does not choose its password from an invitation link (409 `PASSWORD_BY_EMAIL`): the person uses «Forgot your password?», whose link reaches only their mailbox, then accepts with that password. Resending an invitation ends that organisation's earlier links only.
- **Login CSRF.** `POST /auth/login`, `/auth/invitations/accept`, `/auth/password/forgot` and `/auth/password/reset` take `application/json` only (415 `JSON_REQUIRED` otherwise): a page on another site can make the browser post an HTML form, not a JSON request.
- **Before the second factor** a session's `GET /auth/me` answers only `mfaState`, `authMethod` and `csrfToken` (no person, organisations, roles or permissions), and `GET /auth/tenants` answers 403 `MFA_REQUIRED`.
- **Linking a Microsoft identity while signed in with a password** counts only a session the guard would accept (idle limit, account and membership active).

## V3 Session management

| Item                      | Status | Notes                                                                                  |
| ------------------------- | ------ | -------------------------------------------------------------------------------------- |
| 3.2 Session binding       | ✅     | 256-bit random token; only its SHA-256 is stored                                       |
| 3.3 Session termination   | ✅     | Idle (60 min) and absolute (12 h) limits; logout and password reset revoke             |
| 3.4 Cookie-based sessions | ✅     | `httpOnly`, `SameSite=Lax`, `Secure` in production, path `/`                           |
| 3.5 Token-based sessions  | —      | Not used                                                                               |
| 3.7 Re-authentication     | ◐      | Sensitive changes need an active, second-factor session; no re-prompt for the password |

## V4 Access control

| Item                | Status | Notes                                                                                                       |
| ------------------- | ------ | ----------------------------------------------------------------------------------------------------------- |
| 4.1 General         | ✅     | Deny by default; permissions per role and project                                                           |
| 4.2 Operation level | ✅     | Every endpoint × role tested (`test/rbac.test.ts`); tenant data isolated by RLS even if a check were missed |
| 4.3 Other           | ✅     | Admin functions need TOTP; personal data views are audited                                                  |

## V5 Validation, sanitisation and encoding

| Item                 | Status | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 5.1 Input validation | ✅     | Zod on every input; JSON bodies limited by route before they are read (100 kB; 512 kB on public routes; 2 MB for case lists, code lists and submissions; 5 MB for questionnaire drafts, interview syncs and coding; 413 `PAYLOAD_TOO_LARGE`) and to 64 levels of nesting (400 `JSON_TOO_DEEP`), `apps/api/src/common/body-limits.ts`; uploads (20 MB, 200,000 rows); compressed request bodies refused (415); a ceiling per address over all routes (`RATE_LIMIT_PER_IP_TOTAL`, 429) and load shedding run before any body is read. Respondents (the public survey routes): at most 200 changes per sync, a snapshot of 256 kB, paradata details of 4 kB, text answers of 10,000 characters (the engine and the form stop longer ones), path keys of 200; about 2 MB kept per interview (413 `RESPONDENT_QUOTA`) and `OPEN_LINK_DAILY_STARTS` starts per open link and day (429 `OPEN_LINK_LIMIT`) |
| 5.2 Sanitisation     | ✅     | Rich text in questionnaires is a restricted subset rendered as React elements, never as raw HTML; e-mails are plain text                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| 5.3 Output encoding  | ✅     | React escapes output; the only raw markup is the QR code SVG the browser generates itself                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| 5.3.4 SQL injection  | ✅     | Parameterised queries (Kysely, tedious); identifiers never come from input                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| 5.5 Deserialisation  | ✅     | JSON only; questionnaire logic is parsed by our own parser, never evaluated as code                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |

## V6 Stored cryptography

| Item                  | Status | Notes                                                                                                                                                             |
| --------------------- | ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 6.2 Algorithms        | ✅     | AES-256-GCM with random 96-bit IVs, a fixed 128-bit tag and the value's place as additional data; HMAC-SHA-256; Argon2id; SHA-256 for token lookups               |
| 6.3 Random values     | ✅     | `crypto.randomBytes` for every token                                                                                                                              |
| 6.4 Secret management | ✅     | The key comes from the environment (Key Vault in production); it rotates without downtime (`ENCRYPTION_KEY_PREVIOUS`, the `crypto.rekey` job, docs/operations.md) |

### Field encryption

Secrets (TOTP seeds, SSO client secrets, webhook secrets, respondent and share tokens), personal sample fields and direct contacts are sealed by the application before they reach the database (`apps/api/src/common/crypto.ts`):

- **Format** `v2.<key id>.<iv>.<tag>.<ciphertext>` (base64url): AES-256-GCM, a random 12-byte IV per value, a 16-byte tag (fixed on both sides: a shorter tag is refused), and as additional authenticated data the format, the key id and the value's context: its column and organisation (`contacts.value@<tenant>`), or the person for a second factor. A value copied to another column, another organisation or another person's account does not open. Personal sample fields share one context (`sample_pii`) across the case, its frame unit and a web interview's copy, which the database copies from one to the other.
- **Key rotation.** The key id (a keyed hash of a fixed text, eight characters) says which key sealed a value: `ENCRYPTION_KEY` seals, the keys in `ENCRYPTION_KEY_PREVIOUS` only open, and the hourly `crypto.rekey` job seals again under the current key whatever is left. Values in the former format (`v1.<iv>.<tag>.<ciphertext>`, no key id or context) still open, with the current or a previous key, and the same job moves them to `v2`.
- **Keyed hashes stay put.** The search index of personal names, the lookup hashes of contacts, PAPI page codes and the signed ids in e-mail open and unsubscribe links are HMACs under keys derived with HKDF from the index root, `ENCRYPTION_INDEX_KEY` (or `ENCRYPTION_KEY` when it is not set, which is what earlier versions did, so nothing changes on upgrade). The root is not rotated with the encryption key: printed forms and links already sent keep working, and the indexes need no rebuild. Its cost is that whoever holds the root can test a guessed phone or e-mail against the hashes; it is kept as the key is (Key Vault), and it opens nothing.
- **Direct contacts (M11).** `contacts.value`, `frame_units.contacts`, `invitations.email`, `suppressions.email`, `no_contact.value`, `participations.value` and `sample_import_rows.data` are sealed. The columns compared for equality have a keyed hash (`value_hash`, `email_hash`: HMAC-SHA-256 of the trimmed, lower-case value) and the indexes are on it: suppression checks, the no-contact list and the call queue's check of it, recent participations, duplicates across projects, an SMS opt-out finding the organisations that wrote to a number. Once sealed, a contact is never compared or searched in clear by the database; searching the no-contact list by part of a number opens the organisation's list in the application. Rows written before migration `0041` are plain until the `pii.encrypt` job seals them (at the worker's start, then hourly); meanwhile reads accept both, and lookups also compare the plain value of rows without a hash. Until then a no-contact entry added after the upgrade does not yet keep a case whose phone is still plain off the call queue (the queue compares hashes in SQL): the job closes that gap minutes after the worker starts. The analysis user reads none of these tables.

## V7 Errors and logging

| Item               | Status | Notes                                                                                                    |
| ------------------ | ------ | -------------------------------------------------------------------------------------------------------- |
| 7.1 Log content    | ✅     | Structured logs (pino); cookies, CSRF tokens and set-cookie redacted; no answers or personal data logged |
| 7.2 Log processing | ✅     | Security events in the audit log, which the application role can only append to                          |
| 7.4 Error handling | ✅     | Errors return a code and message, never stack traces                                                     |

## V8 Data protection

| Item                       | Status | Notes                                                                                                                                                                 |
| -------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 8.1 General                | ✅     | Exports and downloads audited; files kept with the request and protected by RLS                                                                                       |
| 8.2 Client-side            | ✅     | Offline CAPI data: one IndexedDB per person, sealed with AES-GCM, remote wipe, offline limit (see [Offline devices](#offline-devices))                                |
| 8.3 Sensitive private data | ✅     | Personal fields masked without `pii.view`; encrypted at rest (H1); personal answers left out of exports for people without `pii.view`; retention and erasure (H2, H3) |

## V9 Communications

| Item                      | Status | Notes                                                                                         |
| ------------------------- | ------ | --------------------------------------------------------------------------------------------- |
| 9.1 Client communications | ◐      | TLS 1.2+ at the load balancer (deployment); HSTS sent                                         |
| 9.2 Server communications | ◐      | SMTP over TLS (`smtps://`), Microsoft over HTTPS; database and Redis inside a private network |

## V10 Malicious code

| Item                       | Status | Notes                                                                                                                                                                       |
| -------------------------- | ------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 10.3 Application integrity | ✅     | Dependencies pinned through the lockfile, `--frozen-lockfile` in CI; `pnpm audit --prod --audit-level high` fails the build, with dated exceptions in `pnpm-workspace.yaml` |

## V11 Business logic

| Item | Status | Notes                                                                                                                                    |
| ---- | ------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 11.1 | ✅     | Interviews are re-run by the server's engine on submit; corrections must leave a complete interview; status changes follow a fixed table |

## V12 Files and resources

| Item          | Status | Notes                                                                                                               |
| ------------- | ------ | ------------------------------------------------------------------------------------------------------------------- |
| 12.1 Upload   | ✅     | Size, row, column (500) and cell (2,000,000) limits for CSV and XLSX alike; parsed in memory, never stored as files |
| 12.5 Download | ✅     | `Content-Disposition: attachment`, fixed content types, `nosniff`                                                   |
| 12.6 SSRF     | ✅     | Only configured hosts are called (geocoder, Microsoft, SMTP)                                                        |

## V13 API

| Item         | Status | Notes                                                                                                         |
| ------------ | ------ | ------------------------------------------------------------------------------------------------------------- |
| 13.1 Generic | ✅     | OpenAPI at `/docs` outside production only; JSON content types only; `Cache-Control: no-store` on API answers |
| 13.2 RESTful | ✅     | CSRF header on every state change; CORS not enabled (same origin)                                             |

## V14 Configuration

| Item                       | Status | Notes                                                                                                                                      |
| -------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| 14.2 Dependencies          | ✅     | `pnpm audit` in CI; new dependencies pinned to versions at least two weeks old                                                             |
| 14.4 HTTP security headers | ✅     | CSP, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `X-Frame-Options`, `Cross-Origin-Opener-Policy`, HSTS (production) |
| 14.5 Request headers       | ✅     | `trust proxy` set to one hop for client addresses behind the load balancer                                                                 |

## Offline devices

Interviewers' devices keep cases and answers for work with no connection (CAPI). What they keep,
and what protects it (security audit M10):

- **One store per person.** Each person signed in on a browser has their own IndexedDB databases
  (`wansurvey-u-<user id>` for cases, answers and the outbox; `ws-audio-u-<user id>` for
  recordings). Another interviewer signing in on the same browser shares nothing; when the first
  person chose "keep" on signing out, their unsent work stays in their own store and is sent when
  they sign in again. The web survey keeps a respondent's own answers in `wansurvey-respondent`.
- **Encrypted at rest.** Case data (personal fields, addresses), interview copies (answers), the
  outbox (answers and paradata, GPS included) and recordings are sealed with AES-256-GCM under a
  key made on the device for that person by WebCrypto, **non-extractable**, and kept in the same
  database as a `CryptoKey` object (the browser keeps it non-extractable there). Ids, project
  ids, change numbers, compiled questionnaires and bookkeeping (sync times, the device id) stay
  in clear: IndexedDB needs them, or they are not personal.
  - _What it protects against:_ reading values straight from the database (DevTools'
    IndexedDB view, an extension or tool that lists the values, the database files copied and
    read with ordinary tools) shows ciphertext; another site cannot use the key.
  - _What it does not protect against:_ anyone who can run the app as the signed-in person (the
    device unlocked with a session open, or the browser profile copied whole and opened in a
    browser) reads the data as the app does. The browser writes the key's bytes into its own
    profile files, so a forensic copy of those files can recover it. Against a lost device, the
    remote wipe, the offline limit, and the operating system's disk encryption and screen lock
    (require them on field devices) do the rest.
- **Remote wipe.** Someone who assigns the project's cases (supervisors, project managers,
  administrators) can mark a person's device as lost from the live dashboard ("Cases on devices",
  _Device_, _Mark as lost_). The server then refuses everything that device sends
  (`DEVICE_REVOKED`), frees the cases it held at once, and records `device.revoked` in the
  activity log. The device asks at each start and when its connection comes back, and every sync
  is refused: it then tells the person, deletes that person's stores (and the old shared ones)
  — **work it had not sent is lost, by design** — tells the server (`device.wiped` in the log) and
  ends the session. Marking a device lost does not end the person's other sessions: deactivate
  the account as well if the account itself is at risk.
- **Offline limit.** The app opens with no connection from a copy of the signed-in person kept on
  the device, for at most `OFFLINE_SIGNIN_DAYS` days (default 14) since the person last opened it
  with the server reachable; after that it asks to connect and sign in again (what the device
  keeps waits, encrypted). The device learns the setting from the server at start. A copy kept by
  a version before this limit counts from the update. The limit follows the device's clock.
- **Upgrade.** On the first start after the update, the first person who signs in takes
  over the shared, unencrypted `wansurvey` and `ws-audio` databases of earlier versions: their
  content (unsent work included) is sealed into that person's store and the old databases are
  emptied and deleted. Have each device's own interviewer sign in first after the update.

## Personal data (GDPR-ready)

- **Consent** per contact (e-mail and phone) is recorded and respected by waves and the call queue.
- **Masking**: personal sample fields and contacts are masked for people without `pii.view`; every reveal is audited.
- **Exports** leave personal answers out unless asked for (`personalData: "include"`), which needs `pii.view` (otherwise 403); no API key can ask for personal data.
- **Interviews are minimised**: the interviewer's screen, the telephone console and the device's offline copy get a personal sample field only where the questionnaire version uses it (texts, scripts, prefills, conditions; worked out from its references by `caseFieldsUsed` in `packages/logic`), or, face to face, when the project marks it (or the addresses) as needed to reach the household; contacts never travel with an interview, and the calls screen shows numbers by their last digits: the whole number still reaches the browser, in the `tel:` link that hands it to the phone (masking is on screen, against a glance, not against the caller).
- **Encryption** (H1, M11): personal sample fields are sealed with AES-256-GCM per case; a keyed hash of each word lets authorised people search by name. Direct contacts (phones, e-mails, addresses) are sealed wherever they are kept, with a keyed hash where they are looked up (see [Field encryption](#field-encryption)).
- **Retention** (H2): per project, finished cases lose their personal data after a set number of days, every night.
- **Data subject requests** (H3): export everything held about a case as JSON, or erase its personal data, from the case; both audited.
- **Data residency**: one region in the MVP; a tenant setting later.
