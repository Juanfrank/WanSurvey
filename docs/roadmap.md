# Roadmap

What is planned and why. It is a statement of intent, not a promise of dates: items are ordered
by how soon we expect to take them (**Now, Next, Later**), and each says the outcome it is for.
What has shipped is in [`CHANGELOG.md`](../CHANGELOG.md); how versions are numbered is in
[`releasing.md`](releasing.md).

**Where we are:** `0.1.0-alpha.19`; every version so far is an alpha. Everything described in the
README is built and tested; what is left is proving it in the field, closing open decisions and
keeping the dependencies current. Leaving alpha (beta, then `0.1.0`) is the first goal below.

## Now: 0.1.0, leaving alpha: ready for real fieldwork

Outcome: the features are complete (`beta`) and, once the items below are closed, `0.1.0`: an
organisation can run its first survey wave on the production deployment and we know, by
measurement, that it holds.

| Item                                  | Why, and what it takes                                                                                                                                                                                                                                                                                                                                                                                                | State |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| Load measured on Azure SQL            | The k6 scenarios exist (`load/`); the targets (300 interviewers, 50 web completes a second, p95 under 800 ms) are not yet measured on the real tier. Run them, size `DB_POOL_MAX` and `DB_WORKER_POOL_MAX` ([`concurrency.md`](concurrency.md)), record the numbers in [`acceptance.md`](acceptance.md)                                                                                                               | open  |
| Interview audio: legal sign-off       | Legal basis, consent wording, retention and who may listen are for the institution's legal area ([`operations.md`](operations.md)); it stays off until agreed. Then a test on real tablets (battery, storage, long interviews)                                                                                                                                                                                        | open  |
| SMS: run the adapter on a real number | The Azure Communication Services adapter is covered by tests against a stand-in, not against the service                                                                                                                                                                                                                                                                                                              | open  |
| Webhooks: tell administrators         | An endpoint disabled after repeated failures only shows in the screen; an e-mail to the organisation's administrators is not built                                                                                                                                                                                                                                                                                    | open  |
| Web notifications: "wave finished"    | The category was left out of the first version                                                                                                                                                                                                                                                                                                                                                                        | open  |
| Browser tests of the newest screens   | The API is covered; Playwright scenarios for the organisation's appearance, notifications, API keys and webhooks are missing                                                                                                                                                                                                                                                                                          | open  |
| Manual accessibility pass             | NVDA and VoiceOver on the interviewer and respondent screens ([`accessibility.md`](accessibility.md))                                                                                                                                                                                                                                                                                                                 | open  |
| Legal and compliance review           | [`legal-risk-review.md`](legal-risk-review.md) lists what can bring civil, penal or administrative liability: a required retention period, an information notice before the first question, a lawful basis for phone and visits, sensitive data and minors, e-mail open tracking, audit-log retention, terms for staff. The institution's legal area decides the rest (incident procedure, contracts, registrations). |
| Backup and restore rehearsal          | Restore an Azure SQL backup into a new database and start the application on it; write the steps in [`operations.md`](operations.md)                                                                                                                                                                                                                                                                                  | open  |

## Next: 0.2.0 and after, from the user stories

Source: the first round of user stories with the area (twelve stories, November 2026), contrasted
with `0.1.0-alpha.19`; what each story already had is in the CHANGELOG and the docs, and what is
listed here is what was missing, with the area's own decisions. The order is set with the area; an
item that needs a real design gets an ADR first. Story references (HU-nn) are the area's.

### People registry, history and no contact (HU-02, HU-03, HU-08)

Outcome: nobody is contacted who should not be, by channel, and a person is recognised across
studies and channels. **Built in the first round** (design in [ADR 0002](adr/0002-people-registry-and-no-contact.md)):
the registry by contact value, the no-contact list with channels and permanence, the "do not
contact" outcome, the exclusion period per channel as a project setting, and the CSV loads of the
list and of the history. What is left:

- **The real column layout** of the history since 2020, still the area's to give (the loads read
  Excel and CSV by column name).
- **Linking contacts into one person** when the area has an identifier to link on (a person with
  two numbers is two keys; the case-level outcomes write every contact of the case).
- **Exclusion by result** (a refusal excluding for longer than a completed interview): needs the
  area's table of results and periods.
- **Face-to-face (CAPI)**: a case is refused at download to a tablet when it is on the no-contact
  list for that channel; one already on a device is not stopped offline, and the list is read
  again at the next sync only for new downloads.

### Cleaning at load (HU-02)

- **Repeats against what is already loaded**: inside one file, and against the registry (the
  no-contact list and the participations) since the people registry. Repeats against the cases of
  earlier loads of the same project are found by the cross-case checks.
- **Calendar for the exclusion criteria**: the area wants them to carry dates of validity (to be
  made precise).

### Where the lists come from (HU-01)

Outcome: populations arrive without anyone loading a file. Pending the area's definition:

- **Zoho**: whether it offers an interface or only files is still to be investigated.
- **The SGC for face-to-face work**: its data are in SQL Server; how the application reads them is
  to be defined.

### Questionnaires (HU-06)

- **Approval in more steps**: today one person approves; who approves and in how many steps is the
  area's to define later.
- **Linking similar questions** to one another (finding them is done), so that a change in the
  wording of one can be offered to the others.

### Calls and follow-up (HU-08, HU-09, HU-11)

- **Early-exit reasons beyond the telephone**: the list exists for telephone interviews (and the
  reason is in the analysis model and the exports); the same for web respondents and face-to-face
  interviews. The area gives its own list later; generic reasons are used meanwhile.
- **Reports by difusión, channel and analyst** reuse what exists ("Campañas" became "Difusión").

### The analysis model (HU-12)

The area wants the model readable from SQL by any tool, without anything specific to Power BI.

- **Done**: `docs/bi.md` describes SQL Server and how to create a read-only user; the dimensions of
  the hierarchy are tables a read-only user can read (migration `0022`); the refresh frequency is
  set in Administration → Organization (migration `0025`).

### Creating a project: a wizard in the order of the mode

Outcome: a new project is ready for fieldwork by following one guided path, with the steps in the
order the work happens and only the steps its mode needs. Asked for directly (December 2026), not
from the user stories. Today the "New project" dialog asks only for the name, the code and the
modes; everything else is found afterwards on the project's tabs.

- **A wizard after the name, code and modes**, with one step per screen and each step reusing the
  page that already does it (settings, members, questionnaire, sample, rules, waves). A step can be left and
  taken up again; what is still missing is listed on the project's status until it is done, so a
  skipped step is never forgotten. Nothing opens fieldwork until the steps it depends on are done.
- **First the project's settings, then its members**, for every mode: the settings (dates,
  languages, time zone, rules the project keeps, such as the exclusion period and personal data)
  and then the people and their roles in the project, so the steps after them can assign work.
- **Then the order by mode** (to be confirmed with the area):
  - **Telephone (CATI)**: questionnaire, sample (with the no-contact cleaning), calling rules
    (hours, attempts, early-exit reasons), assignment (assigned or pool), a test call, open
    fieldwork.
  - **Face-to-face (CAPI)**: questionnaire, sample with addresses (and geocoding), assignment by
    interviewer and area, download to devices, a test interview, open fieldwork.
  - **Web (CAWI)**: questionnaire, contacts or an open link, invitation and reminder waves (e-mail
    or SMS text, dates, expiry), quotas, a test of the link, send.
  - **Paper (PAPI)**: questionnaire, sample, the printed form (QR codes), printing, data entry
    (double keying or scanning), open data entry.
  - **Several modes**: the steps every mode shares once, then each mode's own, in the order the
    project moves from one mode to the next.
- **Design:** [ADR 0003](adr/0003-project-setup-wizard.md) (accepted): what each step needs before
  the next, how "done" is known, who sees each step, and that opening fieldwork waits for the
  required steps.

### Waiting for the area

Things the items above need from the area: the exclusion criteria (spreadsheet), the mapping of the
2020 history, the mechanism for Zoho and the SGC, the approval steps, and the list of early-exit
reasons. The other questions of the survey were answered and are recorded above.

## Alongside: upkeep

Outcome: the code base stays cheap to change.

- **Maintenance steps, prepared and not yet run**: comments that still describe PostgreSQL, the 16
  `react-hooks/exhaustive-deps` warnings (effects that run on purpose when one value changes; each
  needs a look before dependencies are added) and dead code, in
  [`maintenance-plan.md`](maintenance-plan.md).
- **Dependencies.** Updates wait until they are two weeks old (security fixes excepted); pnpm
  itself refuses a younger version (`minimumReleaseAge` in `pnpm-workspace.yaml`). The
  major versions of TypeScript and of any package that has one pending are taken one at a time,
  each with its own commit and the full test run. Dependabot (`.github/dependabot.yml`) follows
  both rules: it proposes a version only once it is two weeks old, and each major version in a
  pull request of its own. `follow-redirects` 1.16.2 (an advisory in
  Azurite, a development tool) becomes eligible on 8 November.
- **Deprecation headers** (`Deprecation`, `Sunset`) on the integration API, in place before the
  first deprecation ([`releasing.md`](releasing.md)).

## 1.0.0: what has to be true

Not a date. 1.0.0 is the release after which [the versioning rules](releasing.md) apply as
written, so these must hold first:

- [ ] Every row of [`acceptance.md`](acceptance.md) is proven by a test or a measurement, the load
      rows on the production tier.
- [ ] One organisation has run a real wave on 0.x and its problems are closed or listed.
- [ ] An independent security test (penetration test) of the deployed application, with its findings fixed; the ASVS
      level 2 checklist ([`security.md`](security.md)) reviewed against the final code.
- [ ] The restore of a backup rehearsed and written down.
- [ ] The findings of [`legal-risk-review.md`](legal-risk-review.md) closed or accepted in writing by the
      institution's legal area.
- [ ] The integration API, the webhooks, the settings and the export layouts described in full in
      the docs, with nothing marked provisional.
- [ ] The WCAG 2.2 AA audit repeated, with the manual screen-reader pass.
- [ ] Each decision still open in an ADR is either built or struck out.

## Later: under consideration

No decision has been taken; each needs an ADR before work starts
([`adr/`](adr/0001-quality-integration-and-channels.md) shows the form). They were left out of
ADR 0001 on purpose.

- **A second round of user stories**, for what the first did not cover (quality review, face to
  face, paper, audit, privacy), after this iteration (the area's decision).
- **Weighting and calibration** of results (design weights, post-stratification, raking).
- **SCIM** provisioning of users from the organisation's directory.
- **XLSForm import and DDI export** of questionnaires and metadata.

## Decided against

Written down so they are not reopened without new facts.

- **SQLite, or a second SQL dialect, for tests and demos.** The application is T-SQL end to end
  (22 migrations, 36 files with SQL, `OPENJSON`, row-level security with `SESSION_CONTEXT`,
  owner procedures); a second dialect means a second set of migrations and tests that pass where
  production would fail. Development uses a SQL Server in a container or `db:dev`
  ([`dev-database.md`](dev-database.md)); staging and production use Azure SQL.
- **PostgreSQL, also through Babelfish.** Removed on purpose (see the CHANGELOG, 0.1.0); Babelfish
  does not cover the security policies and procedures the isolation depends on.
- **GraphQL for the integration API**, a message-queue service for webhook delivery, signed
  links for audio playback, and recording every interview: the alternatives considered in
  [ADR 0001](adr/0001-quality-integration-and-channels.md) with their reasons.

## How this page is kept

- It is reviewed at every minor release: what shipped leaves (the CHANGELOG has it), the order of
  _Now, Next, Later_ is looked at again, and new items come from the field's problems and from
  the open points above.
- A change to it is a normal commit. An item that needs a real choice gets an ADR first
  ([`adr/`](adr/0001-quality-integration-and-channels.md)); the roadmap links to it.
- An item without a clear outcome does not go in _Now_.
