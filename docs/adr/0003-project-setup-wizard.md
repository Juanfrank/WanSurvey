# ADR 0003: A project setup wizard in the order of the survey's mode

- **Status:** proposed
- **Date:** 2026-12-04
- **Deciders:** product owner
- **Scope:** the roadmap item "Creating a project: a wizard in the order of the mode": a new project is ready for fieldwork by following one guided path, in the order the work happens and with only the steps its modes need.

## Context

Today the "New project" drawer asks for the name, the code and the modes (the time zone and language come from the organisation) and then opens the project page. Everything else is found on the project's tabs, and nothing says what is still missing:

- **Most settings always have a value.** `GET /projects/:id` fills every setting with its default (`projectSettings()`), so the calling hours, the assignment mode or the attempts cannot be told apart from a choice someone made.
- **The project's status opens nothing.** A project starts as `draft`, and "activate" moves it to `active`, but only `closed` and `archived` stop work (`isClosedStatus`): a draft project can already run fieldwork.
- **Some things cannot be changed after creation.** No screen edits the time zone, the languages or the modes once the project exists, although the API accepts them.
- **The work is per questionnaire.** Cases, sampling, web waves and paper forms belong to a questionnaire, so the questionnaire has to exist before the sample.
- **There is a closing checklist, not an opening one.** `GET /projects/:id/closeout` lists what is left when a project closes; there is nothing like it for opening.

## Decisions

### 1. A setup page with a list of steps, opened after creating a project

A new route `/projects/$projectId/setup`. After "Create project", the drawer opens it instead of the project page. Its layout follows `SamplingTab`'s step index:

- a list of steps on the side, with each step's state;
- one step at a time in the main area;
- "Step n of m" on a phone;
- a "Back" and a "Continue" button at the bottom of each step.

Each step **embeds the editor that already does that work** (the settings topics, `ProjectPeople`, `QuestionnairesSection`, `SamplingTab`, `AssignmentsTab`, `CawiTab`, `PaperTab`), so the wizard adds an order and a state, not a second copy of each screen.

While the project is a draft and a required step is not done, the project page shows a banner, "Setup: n steps left", with a link back to the wizard. Leaving the wizard is always possible, and it opens again at the first step that is not done.

### 2. The order: settings, members, then the steps of each mode

The project's settings come first, then its members, so that later steps can already assign work to people. Then come the steps of each mode, starting with the questionnaire and the sample, which every mode shares:

| #   | Step                                                                                                                                                                                                 | Shown for                                | Done when                                                                                                        |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| 1   | **Settings**: time zone and languages (editable here while the project is a draft), fieldwork dates and target, the legal basis for each mode in use, retention, exclusion period and cleaning rules | all                                      | dates set, and a legal basis for each mode that needs one                                                        |
| 2   | **Members**: people and their roles in the project                                                                                                                                                   | all                                      | at least one member with a field role for each mode (interviewer for CATI/CAPI, clerk for PAPI); CAWI needs none |
| 3   | **Questionnaire**: create or import, then publish (with approval when the project asks for it)                                                                                                       | all                                      | a published, active version that covers the project's modes                                                      |
| 4   | **Sample**: frame and selection, or an import                                                                                                                                                        | all; optional with a CAWI open link only | cases exist for the questionnaire                                                                                |
| 5   | **Calling rules**: hours, attempts, early-exit reasons                                                                                                                                               | CATI                                     | confirmed                                                                                                        |
| 6   | **Assignment**: assigned or pool, and the rules                                                                                                                                                      | CATI, CAPI                               | pool, or every open case has someone; or confirmed                                                               |
| 7   | **Devices**: what an interviewer downloads, GPS and audio                                                                                                                                            | CAPI                                     | confirmed                                                                                                        |
| 8   | **Web**: contacts or open link, invitation and reminder waves, quotas                                                                                                                                | CAWI                                     | a wave or an enabled open link                                                                                   |
| 9   | **Paper**: the printed form, double keying or scanning                                                                                                                                               | PAPI                                     | confirmed                                                                                                        |
| 10  | **Test**: a test interview in the preview, in each mode                                                                                                                                              | all                                      | confirmed                                                                                                        |
| 11  | **Open fieldwork**: draft → active                                                                                                                                                                   | all                                      | the project is active                                                                                            |

**More than one mode:**

- The shared steps (1 to 4, 10 and 11) appear once.
- The steps of each mode follow in the order web, phone, face-to-face, paper. This is the usual sequential mixed-mode design, cheapest first; it is to be confirmed with the area.
- The wizard sets up the project's **first** questionnaire. More questionnaires are added from the project's tabs, as today.

### 3. "Done" is computed where the data can say it, and confirmed where it cannot

A new endpoint, `GET /projects/:id/setup`, returns each step with one of these states: `done`, `todo`, `skipped` or `not_needed`. It also returns `ready`: true when every required step is done.

- **Computed steps:** the server works out the state of steps 1 to 4, 6, 8 and 11 from the data, using the stored settings rather than the defaults, the members, the questionnaire's versions, the case counts, the waves and the open link.
- **Confirmed steps:** steps whose values all have defaults (5, 7 and 9), and the test (10), are done when someone presses "Confirm" on them. Step 6 can also be confirmed.
- **Where confirmations live:** in the project's settings, under `setup: { confirmed: { [step]: { at, by } }, skipped: [...] }`, saved through the existing `PATCH /projects/:id`. There is no new table and no migration.
- **Optional steps:** these are step 4 with an open link only, and step 6 in pool mode. They can be skipped. A skipped step stays listed as skipped.

### 4. Opening fieldwork waits for the required steps; the draft status does not yet stop work

Step 11 moves the project from draft to active only when `ready` is true. Before that, its button says what is missing.

The project's status page keeps its "activate" button, which still works as before, but it now shows the same list of what is missing first.

Making a draft project **refuse** fieldwork (sync, calls, invitations) would change the behaviour of projects that already run as drafts. It is left for a later decision, once the wizard is in use. This ADR does not change what `draft` allows.

### 5. Who sees the wizard

- **Seeing it:** the wizard is for people who can edit the project (`projects.update`).
- **Steps a person cannot do:** each step keeps the permission of the screen it embeds. A step the person cannot do shows its state and which role can do it, such as "a person who can publish questionnaires", instead of an empty editor.
- **Single-tenant mode:** nothing changes.
- **Organisation defaults:** the time zone and language, as today, fill step 1.

### 6. Name, code and modes stay in the drawer

The drawer keeps its three fields, because the modes decide which steps exist. While the project is a draft, step 1 can change the modes, the time zone and the languages; the list of steps follows the change. Once the project is active, they stay as they are today.

## Consequences

- **What it builds on:** one new page and one read endpoint. The editors and the data stay as they are; only `setup` is added to the settings.
- **End-to-end tests:** `journey.spec.ts`, which creates a project and then goes to the questionnaire, now goes through the wizard. A new e2e test takes a CATI project and a mixed CAWI + CATI project from creation to active.
- **What a project can still do:** a project can still be set up from its tabs without the wizard; the banner is only a reminder.
- **What stays open:**
  - whether `draft` should block fieldwork (decision 4);
  - the order of the modes in a mixed project, to confirm with the area;
  - a wizard for later questionnaires of the same project.
