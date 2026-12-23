# Changelog

All notable changes to WanSurvey are written here, for the people who run it and the people who
use it. The format follows [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/) and the
versions follow [Semantic Versioning 2.0.0](https://semver.org/spec/v2.0.0.html); what counts as
the public interface, and how a release is made, is in [`docs/releasing.md`](docs/releasing.md).
Planned work is in [`docs/roadmap.md`](docs/roadmap.md).

Entries are written by hand, grouped by what changed for the reader, and say what to do when an
upgrade needs action (**Upgrade** notes). They are not a list of commits.

**Every version so far is an alpha** (`0.1.0-alpha.N`): features are still arriving and the
interface may change between any two of them. Alphas up to `0.1.0-alpha.18` were **reconstructed
on 2026-11-05 from the git history**: nothing was numbered or deployed as a release at the time,
and each tag marks the commit that closes a stage of the work, with that commit's date. From
`0.1.0-alpha.19` on, versions are made as described in `docs/releasing.md`.

## [Unreleased]

- **No button fails in silence.** Ten actions did nothing visible when the server refused them or could not be reached; now each says why beside the button: changing organisation (account menu and waiting page), a case's priority or its return to «Nuevo», the open web link, removing a goal, revoking a client's link, resolving a review comment, lifting a no-contact entry, sending a webhook again, keying a paper face, and the browser notifications. A test (`mutation-errors.test.ts`) fails when a new one is added without its error.
- **The designer says why it refuses a value.** «Agregar» did nothing with a language already there or an answer set whose name is taken or not valid, a questionnaire id that is not valid was dropped without a word, and a test scenario that could not be saved, deleted or read lost the name typed. Each now has its message. The last mode of a script and the last result of a cross-check, which cannot be unticked, show as fixed.
- **The (i) buttons keep their name everywhere.** Outside a project's pages a screen reader read `cases.sampling.tip.label` instead of «Ayuda: Usuarios».
- **Answer options fit on a phone.** On a touch screen the code, label and buttons of each option (designer, answer sets) ran past the edge of their card.
- **The dashboard follows the project's settings at once.** Saving the planned fieldwork dates or the target did not tell the dashboards that were open, and one opened within a second of another could start without the pace panel; either took up to a minute to show it.
- **Two high advisories closed.** es-toolkit 1.53.1 (through the API's OpenAPI document; the affected function is not used) and parse5 8.1.1 (tests only). **Upgrade:** nothing to do.
- **Dependencies brought up to date.** The API and web images run Node 24.23.0 (as do `.nvmrc` and CI); the web image stays on nginx 1.30, the stable line. Vite moves to 8.4.1, past a critical advisory of 8.3.4 that only concerned the development server; minor and patch updates of the API and web packages; pdfjs-dist 6.5 with `@napi-rs/canvas` 1.2.1, which it needs to read paper (OMR) forms. The SPSS/Stata round-trip tests use pandas 3.1, numpy 2.5, pyreadstat 1.3 and python-dateutil 4.0. **Upgrade:** nothing to do; rebuild the images to take the new Node.
- **Twenty deployment settings can be changed in the app.** _Administración › Ajustes de la instalación_ edits the organisation and privacy contact (`ORG_NAME`, `PRIVACY_CONTACT`, `APP_HOLDER`), the e-mail and SMS senders and SMS cost and confirmation (`MAIL_FROM`, `SMS_FROM`, `SMS_PRICE_PER_SEGMENT`, `SMS_CONFIRM_ABOVE`), how long export files are kept (`EXPORT_RETENTION_DAYS`), sessions and sign-in security (`SESSION_IDLE_MINUTES`, `SESSION_ABSOLUTE_HOURS`, `REAUTH_MAX_AGE_MINUTES`, `LOGIN_LOCK_AFTER`, `LOGIN_LOCK_MINUTES`, `OFFLINE_SIGNIN_DAYS`), limits (`OPEN_LINK_DAILY_STARTS`, `IMPORT_MAX_ROWS`, `IMPORT_MAX_MB`, `GEOCODE_MAX`) and technical contacts (`GEOCODER_EMAIL`, `VAPID_SUBJECT`). Each variable stays as the default, and for the limits as the most the app may set; a saved value reaches the API and the worker within a minute without a restart, «Restablecer» brings the variable back, and every change is in the activity log (`app.installation_settings_changed`). With several organisations only `INSTALLATION_OPERATORS` change them; it asks for a recent sign-in. The Organisation page's data protection card links there. API: `GET`/`POST /app-settings/installation`. **Upgrade:** nothing to migrate (the values live in `app_settings`, key `installation`); the export retention job is now always scheduled and does nothing while no retention is set.
- **"Don't know" and "Refused" no longer read as answers.** An inserted answer (`{{A5_NAME}}`) that is a special code now counts as missing: it shows the `| default:"…"` text or nothing, instead of "¿Qué edad tiene No sabe?". The designer warns when a skip compares a question that offers Don't know or Refused with a value and does not say what those answers do (`skip_ignores_special`), since they never match a comparison.
- **The sample questionnaire, corrected.** Don't know and Refused now skip the follow-ups (spouse's name, insurer, last visit, recontact phone); the work and income questions start at 15; the rent warning is above 100,000; clearer wording for the name and the clinic questions; inserted names have a fallback; no digits-only pattern on the phone.
- **Phone answers with an example.** A phone may have spaces, dashes, dots, slashes and brackets (6 to 15 digits), and the error shows an example (8095551234 or +1 809 555 1234).
- **Results and Exports open on the questionnaire with the latest interview**, not the one published last, and the count names the questionnaire when there are several: a newly published questionnaire made Results read "0 complete interviews" while the home page counted the project's.
- **A wave that reaches nobody is refused** (`NO_RECIPIENTS`) and stays a draft, instead of being marked sent with 0 of 0. The wave card shows only what its channel records: links made, started and completed for personal links; no deliveries, opens or bounces for SMS.
- **Open tracking is off by default.** A project that never saved its e-mail settings no longer counts opens until someone turns it on; projects that saved them keep their choice.
- **The questionnaire preview keeps the interview in progress** (per questionnaire version and mode, in the browser) and «Reiniciar entrevista» clears it. Its Answers tab is a table of question, answer and code, with the JSON behind «Ver como JSON».
- **«Última entrevista» on the home page** instead of «Última actividad»: it is the last change to a real interview; the preview does not count. Time questions take hours and minutes only.
- **`06-initial-admin.sql` works in any schema.** It had `dbo` written in: with `DATABASE_SCHEMA` set it stopped with "No tables yet". The schema is now a `DECLARE @schema` line at its top.
- **A clean slate for the database.** `db:script --reset` writes one T-SQL file that, in a single transaction, drops every table, view, procedure, function and security policy WanSurvey makes in the schema (with their data; the old `bi` and `rls` schemas too) and makes the structure, users and permissions again. It asks for the name of the database first and never drops tables of a schema without WanSurvey's record of migrations (`infra/sql/02-migrate.md`).
- **Less text across the interface.** Explanations that were always on screen are cut to one line, with the rest behind ⓘ; sentences that repeated a label, a counter or a button are gone (the "In fieldwork" bar, the interviewer's home, the open-fieldwork step); notices say what happens and what to do in one or two lines (offline storage, after a sync, metrics alerts, unapproved interviews in results); confirmations for irreversible actions (mark a device lost, close a project, retire a version) keep every consequence as short lines. Privacy, Terms and About are unchanged.
- **A guide for tablets on My device.** At the foot of My device, folded, "How to install and look after WanSurvey on the tablet": installing it on an Android tablet with Chrome, the permissions it may ask for, what not to do so no interview is lost, and how updates arrive.
- **Tablets keep up with new questionnaire versions.** A case downloaded to a tablet kept the version it came with: interviews started there after a new version was published still used the old one, and nothing said so. Now, when the tablet syncs, the cases it has not started move to the version in use, and My device says "1 case not started moved to version 3 of the questionnaire". An interview started offline on a version retired in the meantime is still received (it used to be refused with "no published version"), as long as the tablet had not synced since. Retiring a version now says what follows: which version new interviews get (the previous one, when it is the current version, or none when it is the only one), how many interviews started on it are still open, and how many cases on tablets have it and when they move. **Upgrade:** migration `0055_case_device_version.sql` adds `cases.device_version_id`; tablets that do not have the new app version keep their cases' versions until they update.
- **A case's calls and visits are counted apart.** The case drawer said "1 attempt of 8 allowed" for a case whose only attempt was a face-to-face visit, beside "1 visit without an interview of 3 allowed": it now counts only the phone calls against the calls allowed ("2 calls of 8 allowed"), and the visits keep their own line and limit. The list of questionnaires names their modes in words (Phone · Face to face · Web · Paper) instead of CATI · CAPI · CAWI · PAPI. On a phone, the ✕ of the "Picking up where you stopped" card sits at the end of the title's line instead of falling alone onto a third line.
- **Messages that read like failures now say what happened.** After an interview sent online, syncing My device said "Synced: 0 interviews sent, 1 cases returned"; it now says "Synced: nothing was waiting to be sent. 1 finished case was removed from this device: it is saved on the server and needs nothing more here" (and "1 interview sent", "3 interviews sent" when there were). Keying a paper form whose case is assigned to someone else used to say it was not found; it now says the case is assigned to someone else and that a supervisor or the project manager can assign it, a withdrawn case says it was withdrawn, and an id that is not in the project is named ("There is no case with the id P0110 in this project"). "Withdraw 1 cases" and "1 repeated rows" are now in the singular. **Upgrade:** integrations that read `GET /projects/:id/papi/lookup` get `CASE_NOT_YOURS` (403) instead of `NOT_FOUND` for a case held by someone else, and `CASE_WITHDRAWN` (409) instead of `CASE_CLOSED` or `NOT_FOUND` for a withdrawn one.
- **Supervisors see where each case's phone work stands, and can move a callback.** The case list and the case say when a callback is due, in the respondent's time (naming the zone when it is not the viewer's), whom it is for (or "whoever calls first"), the attempts made and the latest outcome ("2 attempts · last: Callback"); it used to say only "next contact" with the time in the viewer's zone, and nothing on a free case. Whoever assigns cases can now move a waiting callback or give it to someone else from the case ("Move or reassign the callback"); the case goes with it. Out of calling hours the Calls tab no longer says only that "the remaining cases are outside calling hours": it gives the hours and when calling can start.
- **My cases says which cases are on this device, and what to do without a connection.** On a project with face-to-face work each open case of an interviewer carries "On this device" (downloaded, it can be worked offline) or "Online only", and a line above the list says how many are downloaded, with a link to My device. Without a connection the list used to stay at «…» and «0 cases»; it now says that the list needs a connection and leads to My device, where the downloaded cases are. The Calls tab no longer appears on a project without telephone work while the project is not loaded (as happened offline).
- **Questionnaire versions say which one new interviews get.** After publishing v2, v1 and v2 both read "In use". The Versions tab now names the current one ("Current version: new interviews get it") and each earlier one by what it is still used for ("Earlier: 2 interviews in progress still on it"); a closed or disabled questionnaire's last version takes no new interviews, and its list row no longer says "In use" beside "Fieldwork closed" (a published questionnaire reads "In the field" once the project is, "Published" before). Publishing while fieldwork is open says that new interviews will use the new version and the ones in progress end on the version they started on; in a draft project, that the version reaches nobody until fieldwork opens. The designer shows an "In the field" badge, with the version new interviews get, while its fieldwork is open.
- **Every tab of a project says its state, and a ready draft says fieldwork still has to be opened.** Under the project's title a badge reads Draft, In the field, Closed or Archived, with what it means in one line ("Closed on 13/12/26: no more interviews are done; the data stay available…") and, for whoever runs the project, a link to reopen, archive or restore it. A draft with every setup step done keeps its banner, now "All set: fieldwork still has to be opened", with a link to the Open step (it used to vanish and leave the project in draft without a word). The dashboard reads "Live fieldwork" with its "Live" badge only while fieldwork is open, "Dashboard preview: fieldwork is not open yet" in a draft and "Fieldwork ended" after it; a draft, closed or archived project no longer shows quota cells "behind" or pace and expiry risks as if fieldwork were running.
- **Closing a project closes its pending cases, and reopening it opens them again.** Closing (or archiving) an active project left its open cases open for good: the outcome rates stayed "provisional" and the overview's "Final results" counted the provisional result of open cases. Its pending cases now close as when a questionnaire's fieldwork is closed, with the result they already have (a refusal, a visit with nobody home) or, with none, as "Fieldwork closed"; those on a device or with an interview in progress stay open until it is sent. The project status page and the close confirmation say how many close and how many stay open; reopening the project gives them back to whoever held them, as they were. "Final results" now counts finalised cases only. **Upgrade:** projects already closed keep their open cases; reopen and close such a project again to close them.
- **Interviews waiting for review are named before closing a project, with what becomes of them.** The "Before closing" list said only "does not stop the change". It now says to finish them first, links to the review queue for whoever reviews, and explains that once closed they stay waiting, not approved, and only an administrator can review them (or the project is reopened); the close confirmation repeats it. A reviewer or supervisor who opens a link to a closed project sees that it was closed and a way back to Projects, instead of an empty page.
- **Reopening a questionnaire's fieldwork can reopen the cases its closing closed.** "Close fieldwork…" now says how many pending cases close and how many stay open, and that reopening does not bring them back by itself. "Reopen" asks, with the number, whether to reopen those cases too (`POST …/questionnaires/:id/state` takes `reopenCases`; `GET …/questionnaires/:id/closing` gives the figures); they go back to whoever held them. A case closed with its questionnaire or project is offered "Reopen the case", not "Reopen the expired case", which is now kept for cases that did expire.
- **Exports say when their file is deleted, and the final dispositions are a link away.** The exports list said only "until 20/12/2026". It now says the file is deleted on that date and, above the list, that files are deleted a few days after they are made and should be downloaded and kept. The "Before closing" list no longer ticks exports off while the latest file is due to be deleted, and archiving reminds to download it. Exports also link to the final disposition of each case (CSV), which was only in Metrics.
- **A corrected answer always shows its original value, and the audit keeps both.** After a supervisor corrected an answer, the original value disappeared unless the question had changed more than once. The review screen now shows "Answer corrected: was 77, now 67 · who, when" under every corrected answer, and the activity log's entry keeps the value before and after (not for questions marked personal, whose values stay out of the log).
- **Settings, warnings and figures only for the modes the project runs.** A project without phone no longer shows in red that "the interviewers cannot start" for want of a legal basis for calls (nor one without face to face for visits) while its setup says Ready: Privacy lists the bases of the project's modes only, now warns when the web invitations' basis is missing (no e-mail or SMS goes out without it), and a paper-only project is told it needs none. Project settings list only the topics of the project's modes and name the others in a note ("Modes this project does not use: Phone, Paper"). The early-exit reasons are asked in the project's languages, not always in Spanish and English. "Callbacks due" (overview, home, workload table) shows only where the project calls, the devices card only where it visits, "Unassigned" on the home page only where cases are assigned (phone or face to face), the new outreach offers "Move cases whose e-mail bounces to telephone interviewing" only with phone, and the metrics and results mode filters offer the project's modes.
- **Configuration advice only for who can act on it.** On the overview, a client (or anyone who cannot change the settings) no longer reads "set the fieldwork dates…" or "Set a period so finished cases lose their personal data": the retention period shows as plain information. Who configures the project reads "To see the pace, set the fieldwork dates in Project settings → Goals", with a link (it named a "Settings → Fieldwork" that does not exist).
- **No more English error text in a Spanish screen.** An answer from the server without a code (a crash, a route that does not exist) and a request that could not reach the server ("Failed to fetch") are now said in the interface language, and the duplicate check of the sample cleaning names "Teléfono" and "Correo" instead of `phone` and `email`.
- **The preview's path tracer reads as words.** Why an item is shown or hidden is the condition in words ("Shown because this holds: WORKS is “Yes” (1)") instead of the expression, answers carry their labels (grids by row, dates in the regional format) instead of JSON, and modes are named (Face to face, not CAPI), also in "Compare modes". The scenarios' help no longer mentions an internal "slice 4".
- **"Devolver" means one thing.** In Spanish it was used for an interview sent back by the reviewer, a case taken off a device, a case put back in the pool and a call to return. Now only the review returns an interview; a case leaves a device with "Quitar … de este dispositivo" (English "Remove … from this device"), a case goes back to the pool with "Liberar el caso" / "Liberar sin llamar" (English "Release the case" / "Release without calling"), and the notification is "Rellamadas próximas".
- **"Depuración" is now "Limpieza de la muestra", and modes are named in words there and in the setup.** The settings tab (English "Sample cleaning") says its rules apply to the sample file as it is loaded and do not change collected answers, which are corrected with «Corregir» in the review; "Ordenar las columnas de texto" is now "Limpiar el texto de las columnas". The channels of the contact rules and the fixed basics of an open project's setup show Teléfono, Presencial, Web and Papel (and language names) instead of CATI, CAPI, CAWI, PAPI and language codes.
- **The outcome rates say what each one is.** The AAPOR table listed sixteen acronyms (RR1…CON3) with the explanation hidden behind an "i". Each row now says what the rate divides by what ("Response: completes ÷ eligible"), the count of open cases agrees with itself in Spanish ("5 casos, 1 aún abierto", not "1 aún abiertos"), and a line says that answers through the open link have no case and are not in these rates.
- **The audit log says project status changes and their values in words.** Closing, archiving, reopening or taking a project back to draft all read "Changed a project", with details such as "Status: archived", "missing: settings, test" and "Outcome: COMPLETE". Each now reads as what it did ("Closed a project", "Archived a project"; in Spanish "Cerró un proyecto"…), statuses and setup steps in the interface language ("archivado", "Pasos pendientes: Ajustes, Prueba") and outcomes and modes by their names.
- **Review shows a grid answer as its rows, and dates as dates.** A grid answer appeared as `{"a":4,"b":5}` and a date as "1984-08-16"; the review now reads "Tiempo de espera: Bueno (4) · Personal: Muy bueno (5)" and the date in the regional format, and an answer's change history shows values the same way instead of JSON.
- **Comparing versions names the fields in words.** The comparison showed paths such as "options[3].label (en)" and "skips[1].when"; it now reads "Option 3 · label · English" and "Skip 1 · condition" (in Spanish "Opción 3 · etiqueta · inglés"), the language by its name.
- **Logic errors in plain words, a hint for "y" and "o", and a guide that opens.** Writing a condition as in Spanish (`A2 > 2 y A1 == 1`) gave "Unexpected 'y'"; the designer now says "Escriba «and» en lugar de «y»" and offers a button that changes it (`y`, `o` and `no` are not taken as aliases, because they can be variable names and older devices would not read them). Every syntax error is said in the interface language with the part of the expression where it is ("cerca de «>»") instead of "Unexpected end of expression (at character 5)", and type errors name the types in words ("No se puede comparar un número con un texto", not "number con string"). The "logic language guide" the help mentioned is now a link that opens a guide in the designer: comparing, combining, values and functions, with examples.
- **Web-survey e-mails no longer greet "Estimado(a) :" and say who runs the survey.** The default wording used `{{case.first_name}}` with no check, so a sample whose name column had another name produced "Estimado(a) :", from an empty sender name, for "our survey". A placeholder can now give the text used when a case has no value (`{{case.first_name|participante}}`), and the default wording does ("Estimado(a) participante"); it names the organisation and the survey (new `{{org.name}}` and `{{project.name}}`), and an e-mail without a sender name of the project's comes from the organisation's name. The wording's preview says when the example case lacks a field the text uses, and confirming an e-mail outreach says how many cases lack one ("3 cases have no “first_name”…"). Wording a project saved before keeps its text: check its preview.
- **The invitation e-mail is written in the organisation's language and says who invites.** It was in English for everyone and said only "You have been invited to WanSurvey". It now follows the organisation's default language (Spanish unless it is English) and names the organisation, the person who invites, each role given with its project ("Entrevistador en el proyecto «Encuesta de Hogares»"), how long the link lasts and what to do if the invitation was not expected. Resending an invitation writes the same.
- **The Assignment step of the setup shares out the cases.** The step had settings and rules but no way to hand out the cases already there: it now has "Share out the free cases…", the same share-out as the case list. Its two buttons no longer look alike: "Confirm and continue" beside "Continue without confirming". In the share-out every person shows their roles, people whose roles only key paper forms (in an organisation that set such a role) are left apart with owners and administrators, and choosing a team picks its members who go to the field.
- **Adding people to a project says who can invite someone new.** A project manager who cannot find a person no longer stops at "Nobody matches the search": the panel says that only an administrator of the organisation can invite someone new and names the administrators, each with a link to write to them. An invitation opened from a project now starts with its role in that project instead of "Whole organisation".
- **Loading a sample says what it does and why it failed.** In the sampling selector the import counts "New units in the frame", not "New cases", says that loading creates no cases yet and, once loaded, that the next step is to choose the design and select the sample; its steps are numbered 1 to 4. An empty case list offers whoever may load a sample an "Import sample" button that opens the sampling selector. A file that cannot be read now says why: an unclosed quote (with its line), a line too long, the delimiter and encoding it was read with, or that a sheet or table is missing. Id columns such as `id_hogar`, `codigo` or `folio` are recognised as the case id, and failing that the first column with distinct values for every row. Correcting the data of an anonymised case now explains that it was erased.
- **Privacy requests have a page in Administration.** A person's access request across the organisation (by phone or e-mail) was found only inside a case, under "Everything about this person in the organisation…". **Administration → Privacy requests** now does the same search and download, then lists the cases found, each a link that opens it in its project, where its personal data is erased. Whoever may not search the whole organisation is told what it needs and to ask an administrator. Each case in the answer of `POST /privacy/subject-request` now has its `caseId`.
- **A case's sample data is corrected from its panel.** A misspelt name or a wrong street used to need a new import with "Update". The case panel's "Correct…" (for whoever may edit cases) edits its sample fields and saves only what changed; the history keeps what each field said before ("City: «Lma» → «Lima»"), and of personal data only which field changed. Personal data is corrected under the rule it is seen by: shown first (logged), never by a role that does not see it (403 `FORBIDDEN`) and never on a case whose personal data was erased (409 `CASE_ERASED`). Contact phones, e-mails and addresses are still corrected by importing again, as the panel says.
- **The links of an e-mail or SMS outreach can be seen, revoked and given more time.** Only "links only" outreach had "Links"; once an e-mail or SMS outreach is sent it has it too, with the same list and actions: show or copy a person's link, change its expiry date, revoke it. A note says that a revoked link no longer opens the survey nor gets reminders (nor goes out, if not sent yet), for a link that was forwarded or a person who asks for more time.
- **Duplicate a questionnaire, and restore its draft from a published version.** The questionnaire list's ⋯ has "Duplicate…": a new draft with what the questionnaire holds now, unpublished edits included (`POST …/questionnaires` takes `source: { kind: 'draft', questionnaireId }`), opened in the designer. Each published version's ⋯ has "Duplicate as a new questionnaire…" and "Restore the draft from this version…", which asks first and puts that version in the draft as one change that Undo takes back; an edit gone wrong (an option removed, its translation lost) no longer has to be redone by hand once the page was reloaded.
- **A new questionnaire takes the project's languages, and every text is checked for its translation.** A blank questionnaire started in Spanish only, even in a project in Spanish and English; it now starts in the project's languages, the main one first. The checks used to look only at the wording and titles of items, so an untranslated option, check message or questionnaire title published as "No errors", and a text missing in the main language showed the other language in its place: every text the questionnaire shows is now checked the same way (a unit or a mode's own wording once it has one), and a draft with one missing cannot be published. The publish dialog and the item's checks say which text it is ("Missing translation: en (in option 2)"), and each problem in the publish dialog has "Go to A1" (or to the questionnaire settings for its title).
- **Fix: importing an incomplete questionnaire file no longer leaves a designer that cannot open.** A JSON file was accepted as it was, and opening it showed only "Something went wrong!" in English. The file is now checked when it is imported, and the "New questionnaire" dialog names its first problem: what is missing ("sections") or not as expected, and where ("sections[0].items[1].type"); nothing is created. And any page that fails now shows the application's own page, in Spanish or English, with "Try again" and the way back to its project (or home), instead of the router's screen with no way out.
- **My device says how to reach each downloaded case.** The card of a case on the device showed only a "Place", and only for columns named `city`, `district` or `region`. It now shows, with no connection too, the case's addresses and the personal fields the project marks as needed to reach the household (Settings, face to face), as the interviewer may see them, then the place, also from Spanish column names (`ciudad`, `sector`, `provincia`…). Nothing more travels to the device than before: a phone shows only if the project marks a phone column as needed in the field.
- **Fix: an interview open in another browser or device is no longer a dead end.** Opening it (from the calls, a paper form or a link) showed "open on another device… Open it again to continue here", reopening changed nothing and "Submit" did nothing. The interview now opens read-only with a notice that says it is held elsewhere and when that copy last reached the server, and offers "Continue on this device"; it asks first, saying that the other copy stops saving and that what was answered there offline should be sent first. The copy that lost it shows the same notice at its next send instead of taking answers it could not save. A case downloaded to the other device is not taken over: the notice says to give it back there or ask the supervisor to free it.
- **Fix: on a phone, answer options no longer fold letter by letter.** In an interview (and its preview) the tag that says where an answer leads ("→ next question", "→ skips to A5") took the width of the option, and its label ("Casa", "Departamento") was left one letter per line. The label now keeps the width and the tag goes under it when both do not fit on one line.
- **Face-to-face visits without an interview, recorded on the device even offline.** In "My device" a downloaded case now has "Visit without an interview" under ⋯: the interviewer picks what happened from a short list (nobody home, the respondent is away, an appointment, a refusal, a language barrier, the address was not found, not a dwelling), with an optional note and, for an appointment, the date and time agreed. The visit is kept on the device and sent at the next sync, like an interview; the device's sync card says how many visits are waiting, and the cases list shows each case's visits. A refusal, a language barrier, an address not found or not a dwelling close the case; the project's new "Visits without an interview per case" (Face to face settings, 3 by default) closes a case as a non-contact after that many visits without a contact (an appointment never closes it), and a manager can reopen it as for calls. The case's panel lists its visits and its history names each one; the final disposition, the outcome rates and the interviewer metrics count them as contact attempts. Three dispositions are new for this: "Nobody home" (AAPOR 2.24), "Address not found" (3.18) and "Not a dwelling" (4.50). **Upgrade:** run the database migrations (0054 adds the attempt's mode and updates the BI view of dispositions).
- **Removing an answer option that data or a rule uses asks first, and the problem it leaves points to the rule.** In the designer, removing an answer that a published version has (interviews may hold its code) or that a rule compares with asks first, in red, naming the versions and each rule ("A, skip 1", "B, “Show only if”"), and suggests hiding it with the options filter instead. A logic problem now says which rule it is in ("(in skip 1)", "(in check 2)"), in the item's checks and in "Check the logic", and the item's checks have a "Go to skip 1" button that opens the Logic tab on that rule.
- **Withdrawing a case, a wrong person and closing phone outcomes are asked or said first.** Withdrawing a case from its panel asks first, with an optional reason kept in its history (`PATCH …/cases/:id` takes `reason`), and warns when the case is on an interviewer's device (what is done there is no longer taken); the case history shows the reasons. "Wrong person" says that it cannot be undone. In the calls console, an outcome that closes the case (wrong number, out of service, refused, do not contact) is saved on a second press: the first one says that it closes the case for good and turns the button into "Confirm: close the case"; choosing another outcome takes it back. The bulk withdrawal's title says "Withdraw 1 case".
- **Opening fieldwork is confirmed with a summary, and says what comes next.** "Open fieldwork" in the setup no longer opens at once: it says what starts in each of the project's modes (calls, device downloads, web links and outreach, paper entry), that the time zone, languages and modes stay as they are, and what is still pending without stopping it: cases nobody holds, outreach not sent, a start date still to come. Once open, the step lists the next steps with links: send the outreach, assign the cases, follow fieldwork on the project's page. `GET /projects/:id/setup` gives those counts in `pending` (`unassigned`, `unsentWaves`).
- **"Back to draft" asks first and says what it stops.** On an active project it used to apply at once, beside "Close the project". It now asks, in red, naming what stops at once (calls, devices, web links and invitations, paper entry), how many interviews in progress cannot be saved or sent and how many cases are on devices, and that the interviews received are kept and opening again goes through the setup.
- **Review: rejecting says it is final, approving can be undone, and the next interview is one click away.** Rejecting needs a reason (the API answers 400 `COMMENT_REQUIRED` without one) and its dialog, "Reject for good" in red, says the interview leaves the data for good and whether the case goes back to the field. Rejected interviews still cannot be reopened, since the case they sent back may already have a new interview. Whoever approved an interview can undo it for two minutes ("Undo the approval"); after that, reopening stays with whoever runs the project. The keys are shown on the buttons and no longer clash in Spanish: A approves and D returns ("devolver"; R in English), and rejecting has no key. After a decision, "Next in the queue →" opens the next interview waiting.
- **Sending an e-mail outreach is confirmed first, with whom it reaches.** "Send now" no longer sends at once: it says how many people will get the e-mail, how many cases are left out and why (no address, opted out, on the do-not-e-mail list) and how many reminders follow, and sends only once confirmed, as SMS already did. `GET /projects/:id/waves/:waveId/preview` now answers for e-mail waves too (`channel`, `recipients`, `skipped`, `reminders`) instead of 400.
- **Fix: publishing could leave out the last edits of the designer.** An edit made just as an autosave was answered was taken for saved, and publishing then sent the older saved draft (a label typed last, a link parameter, were missing from the version). The draft now knows each edit at once, before the page draws again; saving before publishing compares the draft with the one last saved instead of the save status the dialog opened with; and an edit made during a save is autosaved afterwards (it used to wait for the next edit).
- **A better proposed project code.** The new project's code, proposed from its name, leaves out words such as "de" or "of" ("Encuesta Nacional de Hogares 2027" gives ENH2027), keeps a one-word name ("Ómnibus" gives OMNIBUS) and is never one the organisation already uses (HH2026-2 beside HH2026). A code changed by hand keeps the proposal one click away ("Use the proposed one: …"); a code the server finds taken is said at the field, and the proposal moves on. The help says the code is proposed and can be changed.
- **Polish of setup, users and the designer.** The project's time zone is picked from a list and its languages are added by name from a list (shown as "Spanish es", the main one first, with "Make main" and a remove button), instead of typed codes. The fieldwork settings call the single figure the "Project total" and say above the goals that they are partial goals besides it. Calling rules, assignment, devices, paper and test say in one sentence what "Confirm" keeps (for example the calling hours and attempts), and confirming saves changes still pending first. Folded help shows two lines and a "Show more" when cut. In Users, roles and the status wrap instead of being cut ("Waiting for a…"); a table column can opt out of the two-line clamp (`clamp: false`). The designer's Design / Settings tabs and the open one's topics are on two rows, so two selected tabs are no longer side by side. The answer options' column of toggles is called "Behaviour", with a key under the table naming each sign (⊘ Exclusive, ✎ Other, specify, ⇥ Fixed position).
- **Adding people to a project: one search, several at once; an empty questionnaire says how to start.** The "Add a user" panel has one search box over a list to tick (it was a search box and a separate list to pick from), so several people get the same role in one go ("Add 3"); a search that finds nobody says so, and whoever may invite people finds "Not in the list? Invite someone new in Users" in the panel itself. A questionnaire without a question yet shows "+ Add the first question" in its editor, and with no item chosen the editor's heading says so instead of reading "Questionnaire settings".
- **The setup says where each missing thing is fixed.** Each item of "Still missing" that has a place leads there: the fieldwork dates and each legal basis open their settings topic with the field focused, and a missing interviewer or clerk goes to "+ Add a user". The web invitations' legal basis, which the Settings step asked for without showing it, is now among the others under Privacy. A members step done only by people with a role in the whole organisation says so (the setup status gives `info: ['org_wide']`), instead of "Done" beside an empty list.
- **The setup's Settings step has one save button, and leaving a step never drops changes.** The time zone, languages and modes and the settings below them are saved together with "Save settings" (each form's own button is gone from this step). Leaving any setup step with changes not saved (Continue, Back, another step) asks first: save and go on, discard them, or keep editing; closing the page asks too.
- **Modes chosen, not assumed.** A new project starts with no mode ticked, and the form says that each one adds its own setup steps (a legal basis, calling rules, devices, paper): a web-only survey no longer starts with eleven steps and three legal bases to fill. A new questionnaire starts with the project's modes ticked (untick those it is not for), shows them by name (Phone, Face to face, Web, Paper, with the code beside), and its panel has a Cancel button.
- **Forms say what is wrong when it matters.** The new project form no longer greys out "Create project" without a reason: sent with something missing or wrong it names the problem beside the field (the name, a code with spaces or accents, no mode) and moves to it; the code's error also shows when the field is left. In the designer, a question just added keeps its problems to itself while it is being written (no red labels, no "1 error" in the outline); they show once it is left, and publishing checks everything as before. A text empty in the questionnaire's main language now reads "Missing text (es)" (`missing_text`) instead of "Missing translation: es".
- **Settings renamed to match WanKPI**, where both apps mean the same thing: `SHUTDOWN_TIMEOUT_MS` is now `SHUTDOWN_GRACE_MS`, `APP_BUILD` is `BUILD_ID`, `DB_STATEMENT_TIMEOUT_MS` is `DB_REQUEST_TIMEOUT_MS` and `DB_WORKER_STATEMENT_TIMEOUT_MS` is `DB_WORKER_REQUEST_TIMEOUT_MS`; values and defaults do not change. **Upgrade:** rename them in the App Service settings (`main.bicep` and the `appconfig/` templates already use the new names); an old name stops the start and says which name replaces it.
- **Azure: database backups kept as the documentation says, and longer.** `infra/azure/main.bicep` now sets point-in-time restore to 30 days (Azure's default was 7, while `docs/operations.md` promised 30), adds long-term retention of full backups (8 weekly and 12 monthly: a year at most; yearly backups are off and can be turned on with `sqlLtrYears`) and keeps the backups geo-redundant; all are parameters (`sqlBackupRetentionDays`, `sqlLtrWeeks`, `sqlLtrMonths`, `sqlLtrYears`, `sqlBackupRedundancy`). Backups keep erased personal data until they expire: have the legal area confirm the periods (`docs/legal-risk-review.md`, section 9).
- **Azure: recordings and exports protected against deletion by mistake.** The storage account is zone-redundant (`storageSku`, `Standard_ZRS`) and keeps deleted blobs and containers for 7 days (`storageSoftDeleteDays`); a recording the app erases is therefore gone for good 7 days later (documented in `docs/security.md` and `docs/operations.md`). **Upgrade:** an account made earlier with LRS is not converted by deploying: pass `storageSku=Standard_LRS`, or convert it first (`az storage account migration start --sku Standard_ZRS`).
- **The database can be reached with the app's managed identity, without a password.** A database URL with `authentication=managed-identity` signs in with Microsoft Entra (the app's identity, `AZURE_CLIENT_ID`), and `authentication=azure-active-directory-default` signs in as whoever runs it (`az login`), for the migrations; the default stays the SQL user and password. `main.bicep` takes a Microsoft Entra administrator for the server (`sqlEntraAdminLogin`, `sqlEntraAdminObjectId`), `databaseAuth=managed-identity` and Entra-only sign-in (`sqlEntraOnly`); `infra/sql/08-entra-app-user.sql` makes the identity's database user, which the migrations then grant as the restricted application user (`docs/azure.md`, "Database sign-in with Microsoft Entra").
- **Azure: an audit trail outside the database.** The SQL server's audit (sign-ins, failed ones too, and statements) and the database's diagnostics go to Log Analytics, and every entry of the activity log is copied to the app's log (`context` `Audit`, with a SHA-256 of its details that SQL Server can recompute; never the details, address or browser), which lands there too. Both tables are kept `auditRetentionDays` (365). At `LOG_LEVEL=info` the log now has a line per activity log entry, not only the security events.
- **Azure: alerts and an availability test.** `main.bicep` makes an action group (`alertEmails`) and alerts for a failing health check, more than 5 % of requests in 5xx, slow interview sync and survey submission, a job that failed for good, database CPU, DTU and storage, and an availability test from three regions (with Application Insights) (`docs/azure.md`, "Alerts"). Service level objectives for interview sync and survey submission are in `docs/operations.md`.
- **Application Insights sees more than failures, and logs and telemetry find each other.** A sample of the successful API requests (`APPLICATIONINSIGHTS_SAMPLE_PERCENT`, 10 %; route pattern, status and duration, with the request's SQL statements as dependencies, never values) now goes with the failures, marked with its rate so the totals are right. Each request gets a W3C trace id (the caller's `traceparent`, else a new one): every log line written during it carries `requestId` and `traceId`, and its telemetry uses the same id. The privacy page says that a sample of requests is reported.
- **Releases without interruption on App Service.** `main.bicep` makes a `staging` slot with the app's settings; a release goes there, is warmed up on `/health` (`WEBSITE_SWAP_WARMUP_PING_PATH`, `WEBSITE_SWAP_WARMUP_PING_STATUSES`) and swapped in (`docs/appservice-zip.md`, "Releasing through the staging slot"). Migrations must keep working with the version still running (`docs/releasing.md`). **Upgrade:** after the first deployment of this template, stop the empty slot (`az webapp stop --slot staging`).
- **Fixed: `infra/azure/main.bicep` did not build** (the app settings looped over a value known only during the deployment); it now builds, and CI builds and lints it on every push with a pinned Bicep CLI and `infra/azure/bicepconfig.json` (job **bicep**). The API versions of its resources are current.
- **Faster reads under row-level security.** Migration `0053` adds `tenant_id` to the busiest indexes of the cases, interviews and their events, contacts, assignments and frame (as an included column: keys and filters unchanged), so the organisation check no longer costs a lookup in the table per row. **Upgrade:** the indexes are rebuilt online on Azure SQL Database, Managed Instance and Enterprise; on SQL Server Standard the rebuild blocks writes to those tables while it runs, so on a large database migrate at a quiet time.
- **The security checklist follows OWASP ASVS 5.0.** `docs/security.md` is now filed under the 5.0 chapters (V1 to V17) instead of 4.0.3; every earlier statement is kept, with the 4.0.3 item it came from, and the sections 5.0 added are marked as not yet assessed.
- **Each App Service zip comes with its SBOM.** CI writes `wansurvey-appservice.cdx.json` (CycloneDX: every package in the zip, with its version and licence) next to the zip and attests it, as it attests the zip's provenance; check it with `gh attestation verify wansurvey-appservice.zip -R <owner>/<repo> --predicate-type https://cyclonedx.org/bom`.
- **Integration API: errors are problem details (RFC 9457).** On `/api/v1/ext/v1` every error is now `application/problem+json` with `type`, `title`, `status` and `detail`, and keeps every member it had (`code`, `message`, `retryAfter`, `issues`), so a client that reads them keeps working. The app's own routes are unchanged. **Upgrade:** an integration that checks for `Content-Type: application/json` on an error should accept `application/problem+json` too.
- **Integration API: every answer says the key's quota.** The `RateLimit-Policy: "key";q=600;w=60` and `RateLimit: "key";a=<left>;w=<seconds>` header fields (IETF draft 12, «RateLimit header fields for HTTP») tell a client how many requests are left of its minute, the 429 included, so it can slow down before it is refused.
- **The integration API's contract is checked.** `apps/api/openapi.ext.json` describes the `ext/v1` routes alone (parameters, answers, errors); CI fails when it is not what the routes describe and, on a pull request, when `oasdiff breaking` finds a breaking change from the base branch's file.
- **The standard information notice says where the data is stored.** The notice the designer adds now ends «Sus datos se guardan en servidores ubicados en [país/región], fuera del país» (in English, «[country/region]»), for the institution to complete with the region it hosts in, or remove when it hosts at home. **Upgrade:** questionnaires that already have the notice are not changed; have the legal team validate the sentence (international transfers, Ley 172-13 in the Dominican Republic) and add it where needed.
- **A person's data request covers the whole organisation.** Besides one case's download, the case's Personal data section now offers «Everything about this person in the organisation…» to someone who may see personal data, every case and the registry organisation-wide: given a phone or e-mail and the request reference, it downloads one JSON file with every case holding that contact or an invitation to it in any project (each as the one-case download gives it), the no-contact entries, the participation history and the e-mail suppressions. It searches by the contacts' keyed hashes, never by opening every sealed value, and is audited (`privacy.subject_request`, with counts and the reference's fingerprint, and one `case.subject_exported` per case).
- **A 0–10 scale fits a phone.** A rating scale of more than 7 points no longer squeezes into one row of buttons about 21 px wide on a phone: where the question is narrow it takes two rows, and on the narrowest screens one point under another with the end labels beside their points; every point stays at least 44 px. It follows the question's own width, so the preview's phone frame shows it too. **The designer warns about a scale of more than 11 points** (a slider excepted): people do not tell that many apart, and it takes several rows on a phone.
- **Accessibility: the field with the focus is no longer hidden under a dialog's title or buttons.** On a phone a dialog keeps its title at the top and its buttons at the bottom; moving through a long dialog with a keyboard could leave the focused field under one of them (WCAG 2.2, 2.4.11). The dialog now scrolls each field clear of both.
- **My device says when offline data is not protected.** When the browser has not promised to keep the site's data (it may then delete downloaded cases and unsent interviews when space runs short, or after days without a visit), the My device page says so, with what to do (install the app, allow storage) and an «Allow storage» button, and shows the space used. Downloading cases to such a device asks for confirmation first.
- **Sending when the page is hidden no longer fails on a large outbox.** Browsers refuse a `keepalive` send past 64 KiB, which made the send on hiding or closing the page fail exactly when it mattered. The app now asks for `keepalive` only while its bodies stay under 60 KB; a larger send goes as a normal request, and what does not arrive stays on the device for the next sync.
- **Web surveys send the answers when the page is hidden or closed.** Before, a respondent who switched apps or closed the tab left the latest answers only in the browser until they came back; now they are sent at once (with `keepalive`, within the same limit), once.
- **Calls rotate over the times of the week.** The telephone queue now knows four call windows in the respondent's time zone (weekday morning, afternoon and evening, and the weekend) and, among retries of the same priority, serves first a case not yet called at this time of the week. A project can also require attempts in several windows before a case closes for its attempts («Times of the week to try before giving up»): a case that used its attempts at one hour then gets one more attempt in each window not tried, and the queue says «waiting for a time of the week not tried yet». It is off by default (0), so cases close after the same attempts as before; 3 is a common choice.
- **Speeding is measured against the usual length.** A complete interview is now flagged as speeding when it is shorter than 40% of the median length of the latest completes of the same questionnaire version and mode, once there are 20 of them; until then, and for other results, the fixed time per question counts as before. The share is a project setting («Speeding: a complete under this % of the usual length»; 0 keeps only the time per question). **Upgrade:** migration `0051` adds an index on the interviews of a questionnaire version, which these comparisons read.
- **Near-duplicate interviews are flagged.** At submission, an interview's closed answers are compared with the same interviewer's latest 200 interviews of the version; when more than 85% match another one (Kuriakose and Robbins), it is flagged «Almost the same answers as another interview» (weight 35 in the risk score; the share is a project setting).
- **Every interviewer is in the review sample.** Each interviewer's first two submissions join the random review sample, so someone with a handful of interviews is no longer missed by the 10% draw. The minimum is a project setting (0 turns it off).
- **Position checks of the review use only precise fixes, and compare the start with the end.** A tablet indoors reports its position to within hundreds of metres; such fixes (accuracy worse than 100 m) no longer count towards "interviews started in the same place" or "far from the address", and distances are counted beyond the accuracy the device reported. A face-to-face interview that ends more than 500 m from where it started (beyond both fixes' accuracy) is flagged "Ended far from where it started" (weight 20 in the risk score; `review.risk.movedMetres`, null to turn it off). "Far from the address" now takes the nearer of the start and the end.
- **Stata files keep don't know and refused out of the numbers.** The `.dta` export wrote them as -8 and -9, so they entered means and regressions; they are now Stata's extended missing values `.d` (don't know) and `.r` (refused), and "not applicable" is `.n`, each with its label. SPSS keeps the codes, declared missing, as before.
- **"Not applicable" is told apart from "no answer" in exports.** A question the interview's routing skipped was empty, like one left unanswered. CSV, Excel, SPSS and Stata now write the questionnaire's "not applicable" code there (-7 by default, labelled «No aplica» and declared missing in SPSS; `.n` in Stata); an empty cell is a question that was asked and not answered. The path is worked out again from the answers and the case data the interview stored. The SQL export, which reads the analysis model, still leaves skipped questions empty, and toplines and crosstabs count as before.

- **Cases end with the AAPOR final disposition of their whole history.** When a case uses its last attempt, expires, or is closed with its questionnaire, its final code is now chosen from every call and interview it had, by the precedence of AAPOR's Standard Definitions (complete › partial › ineligible › break-off › refusal › non-contact › other unknown eligibility): a case that only rang unanswered now ends as «No answer» (3.13) instead of «Non-contact» (2.20), a case closed with its questionnaire keeps «Answering machine» or «Refusal» instead of «Fieldwork closed», and an expired case keeps what its calls found. The rule is in `docs/decisions.md` (M10). **Upgrade:** migration `0050` adds `cases.closure` and fills it for cases already closed this way; dispositions already stored are not changed. The e2e spec `apps/web/e2e/cati.spec.ts` sets the new column.
- **Interviews are classified as complete, partial or break-off by how much was answered.** At submit, at a telephone hang-up and for a web interview left for 24 hours when its case expires, the share of the questions on the interview's path that were answered decides: at least 80 % complete (1.1), at least 50 % partial (1.2), less break-off (2.12). The two thresholds are project settings (`outcomes.completeShare`, `outcomes.partialShare`). A submitted interview with few answers is no longer a complete, so it no longer counts towards the goals.
- **Response, cooperation, refusal and contact rates for the project.** The «Metrics» tab shows RR1–RR6, COOP1–COOP4, REF1–REF3 and CON1–CON3 for the project and for each mailing wave, with the eligibility rate _e_ (a project setting, `outcomes.eligibilityRate`, or estimated from the cases whose eligibility is known, and the report says which), and downloads every case's final disposition as CSV (`GET /projects/:id/metrics/dispositions.csv`). The BI case dimension `dim_caso` gains `resultado_aapor`, `resultado_grupo`, `resultado_final` and `cierre`.
- **Interviewer rates count each result once.** The response and refusal rates of an interviewer now count the cases they finalised (the last call or interview of the case), not every case they touched; the contact and cooperation rates count their attempts.
- **Your sessions on the Account page.** The account menu leads to a page listing where you are signed in (when, how, which browser and system), with «Sign out» for each one and «Sign out everywhere else» (`GET /auth/sessions`, `DELETE /auth/sessions/:id`, `POST /auth/sessions/revoke-others`); each sign-out is audited. Migration 0052 adds the time of each session's last sign-in.
- **Sensitive actions ask you to sign in again.** Changing Microsoft sign-in settings, creating an API key, creating or changing a webhook or rotating its secret, changing people's roles or the roles' permissions, and exporting personal answers need a sign-in of at most 10 minutes ago (`REAUTH_MAX_AGE_MINUTES`); otherwise a dialog asks for your password (and code), or Microsoft asks you to sign in again in a window of its own, and the action goes on. The API answers 403 `REAUTH_REQUIRED` to other clients. **Upgrade:** add the optional claim `auth_time` (ID token) to the Entra app registration (docs/sso-entra.md, step 1): without it people who sign in with Microsoft cannot do these actions.
- **Security: writes from another site are refused.** A state-changing request with the session cookie that the browser marks as coming from another site (`Sec-Fetch-Site: cross-site`) gets 403 `CROSS_SITE`, on top of the CSRF token. Integrations with an API key are not affected.
- **Incident response for operators.** docs/operations.md has a new «Incident response» section (cutting access, rotating keys and secrets, audit queries, who to tell and when), and a command ends every session and revokes every API key of one organisation or all of them, audited, with `--dry-run`: `node dist/auth/revoke-access.js --org <slug> --reason "…"`.
- **A new version of the app waits for you.** Before, a new version took over open pages as soon as it was downloaded, which could change the code under an interview in progress. Now the open pages keep their version and a banner offers «Update now» or «Later» (not on an interview's screen); closing every tab of the app also brings the new version. The app looks for a new version when it comes back to the foreground and every hour, keeps the previous version's files for pages still open on it, and a page that cannot find one of its files after a deploy reloads once by itself.
- **The app opens on a weak connection.** A page load waits 3 seconds for the network, then opens the copy the device keeps, instead of spinning until the browser gives up.
- **Interviews saved on a tablet survive a power cut.** Every write of the offline store (interviews, audio, the device key) now asks the browser to put it on disk before calling it done (`durability: 'strict'`); Chrome's default since version 121 could lose the last seconds of work if the battery ran out.
- **Web respondents no longer install the app's service worker:** survey links (`/s/`, `/o/`, `/f/`, `/u/`) answer online and leave nothing cached on the respondent's device.
- **Security: the session cookies carry the `__Host-` prefix in production** (`__Host-ws_sid`, `__Host-ws_csrf`): the browser keeps them only when they are Secure, for the whole site and for this host alone, so neither a sibling subdomain nor a plain-HTTP page can plant a session. **Upgrade:** everyone signed in is asked to sign in again once (the old cookies are ignored, and cleared at the next sign-out). Development and tests keep the bare names.
- **The integration API says when to try again:** past a key's 600 requests a minute, the 429 carries `retryAfter` (seconds) and the `Retry-After` header; every 429 whose body has `retryAfter` (a locked account too) now sends the header.
- **SQL Server logins may take 30 seconds** (was 10), as Microsoft advises for Azure SQL: a failover, a scale operation or a serverless database resuming no longer turns into errors; requests still give up waiting for a connection after 30 seconds (503 `BUSY`) while the login goes on.
- **Dependencies: pnpm refuses versions younger than two weeks** (`minimumReleaseAge`) and versions published with weaker provenance than earlier ones (`trustPolicy: no-downgrade`), so a hijacked release is not installed before it is noticed.

- **Dependabot follows the repository's update rules.** It now proposes a version only once it is two weeks old (security updates are not held back), each major npm version in a pull request of its own instead of all majors together, and never a new major version of Node (the runtime moves by hand in every place at once). The Node base image of both Dockerfiles is now pinned by digest, like the others, so Dependabot moves it in reviewed pull requests.
- **Fixed: Microsoft sign-in failing for up to ten minutes after the client secret was rotated in Key Vault.** Where the API reads `ENTRA_CLIENT_SECRET` from Key Vault itself (outside App Service), each process kept the secret ten minutes. When Microsoft now refuses the secret (`invalid_client`), the process reads it from the vault again and finishes the sign-in with the new one.
- **Fixed: a test notification on a server without notifications.** «Send a test» stored a notice that nothing would ever send when the server has no notification keys (`VAPID_*`); it now answers that notifications are not set up, as subscribing does.
- **Fixed: more than three password-reset e-mails an hour without Redis.** Without Redis each API process (`WEB_CONCURRENCY`) and each instance counted the requests for an address on its own, so an address could receive three e-mails per process. The links an account was given in the last hour are now also counted in the database before another is sent.
- **Fixed: a nightly job missed by a restart without Redis.** Without Redis the timed jobs (the nightly figures, the retention clean-ups, the BI refresh) run inside the API; one whose time fell while the API was restarting (a deploy, a crash, a worker started again) waited a whole day. Each run is now recorded in the database, and a run missed by less than a day is made up once when the API starts, by one process only (migration `0049`).
- **Fixed: a hung API process went unnoticed.** With `WEB_CONCURRENCY` above 1, a process whose event loop was stuck kept receiving its share of the connections, which then waited until they timed out. Each process now tells the first one it runs every few seconds; one silent for longer than the new setting `WORKER_STALL_MS` (60 s; 0 turns it off) is logged as an error and killed, and another starts in its place.
- **Fixed: a call opened on a case withdrawn at the same moment.** "Next case" read its candidates before locking one, and only checked the queue's own fields again once it held the lock: a case withdrawn (or finished, or downloaded to a tablet) between the two could still be served and called. The case is now locked only while it is still callable by phone; otherwise it is skipped like one another caller holds.
- **Fixed: two people saving different fieldwork settings at once could lose one change.** Saving only the target, or only a date, keeps the other fieldwork fields as stored, but they were read before the project was locked, so two saves at the same moment each wrote back the other's field as it was before. The project is now locked before its settings are read.
- **Tests of many people acting at once** (`apps/api/test/mssql/races-http.test.ts`): callers asking for the next case together (and from two tabs), one interview submitted twenty times at once from a device and from a web respondent, two devices downloading the same cases, an open link at its daily limit, managers changing the same case or project settings together, and one person asking for many exports.
- **Every core of an instance for the API:** the new setting `WEB_CONCURRENCY` (a number, or `auto` for one per core; default 1, one process as before) runs several HTTP processes of the API on one port. The first process does the start's work once (the installation wizard, the migrations and the first administrator, the checks), then watches the others: it starts again one that exits (and stops the instance, exit code 1, if they keep exiting at start) and stops them all gracefully on SIGTERM. Without Redis the schedules run in worker 1 only and live notices pass between the processes. Database pools, `MAX_CONCURRENT_REQUESTS`, the live stream limits and, without Redis, the rate limits count per process: the log says how many database connections the instance may open (`docs/concurrency.md`, "Several processes on one instance").
- **Three more load tests** (`load/`, k6): `smoke.js` runs one telephone interviewer, one tablet and one web respondent a few times and fails on any error, to check a deployment; `spike.js` plays an invitation mailing (web respondents from 5 to 150 a second in ten seconds) while every telephone interviewer signs in, then a minute of recovery; `field-day.js` runs CATI, CAPI and CAWI together in one run against the same database. What each person does now lives in `load/roles.js`, shared by every scenario.
- Confirmations before removing, discarding or sending something now open as a dialog inside the page, in the interface language, instead of the browser's own box. Escape or Cancel keeps things as they were.
- **Security:** the "Other, specify" text of a personal question is now masked in a case's answer history for people without the personal-data permission (`pii.view`), as the answer itself already was. One rule now decides which variables are personal for masking, review and erasure.
- **Security:** the project logo and the respondent page's logo are sent with the same protective headers as the organisation logo (`Content-Security-Policy: default-src 'none'; sandbox` and an inline `Content-Disposition`).
- **One rule for picking a translation, and for "special code" and "answered":** exports, paper forms (PDF), the scan forms, the similar-question search and the interview screens now pick a text the way the interview engine does: the language asked for, else the questionnaire's default language, else the first translation (`pickText` in `@wansurvey/schema`). Before, an export or a form missing a translation in the chosen language showed the first language written (which could differ from what the respondent saw), the renderer also tried the base of a region code (`en-US` → `en`), and the similar-question search skipped an empty translation. `isSpecial` and `isAnswered` of `@wansurvey/logic` replace four looser copies (the export builder, the review flags and two in the renderer): a special code is an object holding only `$special`, and `NaN` now counts as unanswered in the review flags and the question screen.
- **Help for choosing the lawful basis:** where a project declares its lawful basis for calling, visiting and e-mailing (Settings → Privacy, the web survey's sending settings, and the setup wizard's first step), the chosen basis now says what it means, and a folded "Which one to choose?" explains the four (consent, legitimate interest, contract, public task), what is usual for official statistics and for market research, and that the basis does not replace the information notice. The choice stays with the institution's legal area.
- **A grid question on a phone** puts each option on its own line (its labels were broken letter by letter); wider, the options share the row. It follows the grid's own width, so the preview's phone frame shows it too. **The project settings inside the setup wizard** take one column when the room is narrow, and the fieldwork target's label sits above its box.
- **A setup wizard's state, and a draft project does no fieldwork until it is opened** (ADR 0003, `docs/adr/0003-project-setup-wizard.md`):
  - **`GET /projects/:id/setup`** answers each step of the wizard in the order of the project's modes (settings, members, questionnaire, sample, then web, phone, face-to-face and paper, the test and opening) with its state (`done`, `todo`, `skipped`, `not_needed`), what a step to do still lacks, whether the project is `ready` to open and the `next` step. The steps the data can tell are computed from it (the settings as stored, not their defaults); the calling rules, the devices, the paper forms and the test are confirmed (`POST /projects/:id/setup/:step/confirm`), the assignment may be skipped (`…/skip`), and so may the sample of a web survey; `DELETE` on either takes it back. Confirming and skipping are written to the activity log.
  - **A draft is set up, not worked:** while a project is `draft`, the call queue, downloads to devices and their sync, sending web invitations and reminders, its personal and open links, and paper data entry answer 409 `PROJECT_NOT_OPEN` (respondents read "this survey is not open yet"). Handing cases out, preparing waves, printing forms and the questionnaire's preview still work.
  - **Opening a draft waits for its setup:** `PATCH /projects/:id` with `status: "active"` answers 409 `PROJECT_NOT_READY` with the `missing` steps, unless the request carries `force: true`; a forced opening is written to the activity log with the steps that were missing (`project.opened_unready`). A draft is opened, not closed or archived (409 `PROJECT_NOT_OPEN`).
  - **Upgrade:** migration `0047` makes active every draft project that already has fieldwork (an interview, an invitation or personal link, an open link that is on, a case held by someone, or a case downloaded to or synced from a device), so nothing working today stops. Drafts without any stay drafts: **new projects, and those drafts, must be opened** (Settings → status, or the wizard's last step) before fieldwork starts. Scripts that create a project through the API and then work in it must open it first (`PATCH` with `status: "active"`, and `force: true` while its setup is incomplete).
- **A setup wizard takes a new project to fieldwork** (ADR 0003, `docs/adr/0003-project-setup-wizard.md`):
  - **"Create project" now opens the project's setup** (`/projects/:id/setup`): the steps its modes need, in the order the work happens (settings, members, questionnaire, sample, then web, calling rules, assignment, devices and paper as the modes use them, the test and opening fieldwork). The steps are listed on the side with their state (done, to do, skipped); on a phone and a tablet, "Step n of m" opens the list. Back and Continue move between steps, and the setup opens again at the first step not done.
  - **Each step uses the editor that already does the work** (the settings topics, the project's people, the questionnaires, the sampling selector, the web survey, the assignment rules, the paper settings), and its state is updated after each save. Steps whose values all have defaults (calling rules, devices, paper, the test) are done when someone presses **Confirm**; the assignment can also be confirmed, and an optional sample or assignment can be skipped. Both can be undone.
  - **While the project is a draft, the first step can change its time zone, languages and modes**; the list of steps follows the modes. The test step opens the questionnaire's preview in each of its modes.
  - **The last step opens fieldwork** (draft → active) once every required step is done, and says what is still missing until then.
  - **The project page shows "Setup: n steps left"** with a link back, while the project is a draft that is not ready. **"Activate" in the project status** lists the setup steps not done and, if any, asks before activating anyway.
  - The setup is for people who can change the project's settings; others are taken to the project page. A step someone cannot do shows its state and which role can do it.
  - **Upgrade:** nothing to do.

- **Less overhead per transaction, and connection errors in the log** (`out/auditoria-idempotencia-limites-pool.md`, P9, P12 and P16):
  - **A pooled connection is checked (`select 1`) before it is handed out only when it sat idle more than 10 s, or a statement or its socket failed**: under load each transaction saves a round trip to the database. A connection the server closed is still replaced before anyone gets it.
  - **Errors of pooled database connections, and of BullMQ's queues and workers, go to the log** (`warn`, with context) instead of being printed to stderr.
  - **The API no longer opens a Redis connection it never used** (only the worker needs one per BullMQ worker), and the first request that connects to Redis for the rate limits or the live notices waits at most 3 s for one that does not answer (10 s before), then counts locally or skips the notice as before.
  - **Upgrade:** nothing to do.
- **Repeated events and requests apply once** (`out/auditoria-idempotencia-limites-pool.md`, I8, I13 and I14):
  - **Mail provider events** (`POST /webhooks/mail`): a hard bounce or complaint already recorded on the invitation is skipped when the provider delivers it again (or retries the whole batch after a later event failed). Before, the case was marked `EMAIL_BOUNCED` and put back at the front of the telephone queue again, over a call or appointment made since, with another `email_bounced` event; the bounce time is now the first one. In an open organisation such a repeat counts as not applied in the answer (`applied`).
  - **Schedules turned off by configuration stop running with Redis**: the worker removes, at each start, the schedules it no longer makes (`BI_REFRESH_CRON=off`, `DISPATCH_INTERVAL_MS=0`, no `EXPORT_RETENTION_DAYS`, or one a newer version dropped), with their next run. Before, they stayed in Redis and kept running.
  - **Unsubscribing twice** records one `unsubscribed` event; **two misidentifications of a case at once** lock the case, so the second finds it done (one comment, one event); **a correction that changes nothing** (a retried request) leaves the interview's version as it was and adds its reason as a comment only if it differs from the reviewer's last one on that question; **two refreshes of the same day's figures at once** wait for each other instead of failing on `stats_daily_uq`.
  - **Upgrade:** nothing to do. Workers that share a Redis should share `BI_REFRESH_CRON`, `DISPATCH_INTERVAL_MS` and `EXPORT_RETENTION_DAYS`: the last one to start decides which schedules exist.
- **Lists and scans with a ceiling** (`out/auditoria-idempotencia-limites-pool.md`, L9, L18 and L19):
  - **A rule filter reads at most 50 000 cases.** Listing cases with `filter`, and assigning by a filter, open and decrypt every case they look at (the personal fields are sealed); beyond 50 000 cases in the narrowed set (questionnaire, status, search…; for an assignment of free cases only, the free ones) the request is refused with 422 `FILTER_TOO_BROAD` before any case is read. Narrow the list first. The preview of an assignment rule (`POST …/assignments/preview`) has the same bound, and the list of rules (`GET …/assignments`) leaves out its per-rule counts (`matching`, `unassigned`, `assignedToUser` are null, not shown) on projects past it.
  - **Pages go at most 10 000 deep** in the case list and the review list (`page`), and the do-not-contact registry's `offset` at most 2 000 000: beyond, 400. Deep OFFSET pages made SQL Server read and discard every row before them.
  - **A wave's personal links are read a page at a time**: `GET …/waves/:id/links` returns at most `limit` links (500 by default, 1000 at most), in case order, after the link given by `afterExternalId` and `afterId`; a page shorter than `limit` is the last. The web page reads them as the list grows and the CSV download page by page; each page is logged as before. Until now the whole wave was read and every token decrypted on each request. Each page is a seek on a new index (`invitations_wave_links_idx`, migration 0046, which copies the case's external id onto its link), so a page reads its own links however large the wave: no sort of the whole wave per page. The case map (20 000 points) and the export list (100) were already bounded.
  - **The sampling summary no longer fails on large samples**: the smallest and largest selection probability (and the smallest stratum) are found in a loop; `Math.min(...probs)` overflowed the stack past about 120 000 selected units (a 500 on large census samples).
  - **Upgrade:** a client of `…/waves/:id/links` that expects every link in one answer must now follow the pages. Migration 0046 fills the new column for the links already made: one pass over the invitations, in the upgrade's transaction.
- **Case edits, scanned forms and retries no longer race** (`out/auditoria-idempotencia-limites-pool.md`, I7, I10 and I12):
  - **Editing a case** (`PATCH …/cases/:id`) locks the case before reading it: two supervisors changing different sample fields at once both keep their change, and an edit can no longer withdraw a case whose interview started meanwhile (it now sees `in_progress` and answers `STATUS_LOCKED`). The hourly sealing of personal fields reads each case again under the same lock, so it no longer writes an older sample over an edit made while it ran. A sample import that updates existing cases (`existing: update`) does the same, case by case in id order, so an edit made during the import is kept too.
  - **Scanned paper forms** lock their case before checking whether it already has an interview: two batches holding the same case, read by two workers at once, no longer both make (and submit) a paper interview; the second form is marked `duplicate`.
  - **Retries answer as the first request did**: claiming a case one already holds, not yet finished, answers `{ claimed: true }` (was 409 `ALREADY_TAKEN`, «someone else has taken this case»), with no second event or audit entry; recording «answered» again on the same call returns the interview it started or resumed (was 400 `CALL_ANSWERED`). A unique index refusing a row nobody handled (two invitations to the same new address at once, say) answers 409 `DUPLICATE`, «someone else has just created this; reload to see it», instead of 500 (it is still reported to the error tracking).
  - **Upgrade:** nothing to do.
- **One tab at a time on an interview** (`out/auditoria-idempotencia-limites-pool.md`, I6): the same interview (CAPI, CATI or paper entry) or the same respondent link opened in a second tab or window of the same browser no longer overwrites the answers given in the first one. The second tab says that the interview is open elsewhere and opens it on its own as soon as the first one is closed, with everything the first one kept. Browsers without Web Locks (from before 2022) go ahead as before.
- **Live dashboards reconnect after 10 s** (L22): the live stream tells the browser to wait 10 s before reconnecting a broken stream (3 s by default), so every open dashboard does not come back at the same instant after a restart or a deploy.
- **Limits on live dashboard streams, and timeouts that fit App Service's front end** (`out/auditoria-idempotencia-limites-pool.md`, L13, L15, L17 and P15):
  - **Live dashboard streams have limits** of their own, as load shedding does not count them: at most `LIVE_STREAMS_PER_USER` (5) per person and `LIVE_STREAMS_MAX` (500) in all per API process, past which 429 `TOO_MANY_STREAMS`; the dashboard tries again 30 s later, then less and less often (before, a refused stream stayed closed until the page was reloaded). Each stream ends after 25 to 30 minutes and the browser opens it again, so a dashboard left open for days does not hold its connection for ever.
  - **A whole request must arrive within `HTTP_REQUEST_TIMEOUT_MS`** (new; Node's own 300 s by default, 200 s on App Service, below its front end's 230 s); else 408. nginx waits 220 s for the API (4 minutes before, above the 230 s its comment promised) and keeps idle client connections 245 s (75 s before).
  - **On App Service, `HTTP_KEEPALIVE_MS` is 245 000** in `main.bicep` and the templates of `appconfig/` (65 000 before), above the front end's idle time of about 240 s, against sporadic 502s.
  - **`TRUST_PROXY_HOPS` per deployment** in docs/operations.md («Proxies and timeouts»), with how to check it; docker compose now publishes the API's port 3000 on this machine only, so no one can bypass nginx and write their own `X-Forwarded-For`.
  - **Upgrade:** on App Service set `HTTP_KEEPALIVE_MS=245000` and `HTTP_REQUEST_TIMEOUT_MS=200000` (the templates and `main.bicep` do). Behind a load balancer and nginx, check that `TRUST_PROXY_HOPS` is 2 (3 for nginx on App Service proxying to an API App Service of its own). Raise `LIVE_STREAMS_PER_USER` if people keep more than five live dashboards open at once.
- **Smaller limits on uploads, scanned PDFs and a few open routes** (`out/auditoria-idempotencia-limites-pool.md`, L10, L20 and L21):
  - **File uploads** (sample imports, registry files, logos, scanned PDFs) take at most 10 text fields of 4 kB beside the file(s); more, or longer, is refused with 400. Before, fields were unlimited and each could hold 1 MB, all in memory.
  - **Scanned PDFs**: an image inside one is decoded only up to 40 million pixels (A4 at 600 dpi, A3 at 400 dpi); a larger one is left out of its page, which then reads as blank, instead of taking gigabytes of memory.
  - **Rate limits**: the open pixel (`t/o/…`) 60 a minute per address, the tracked link (`t/c/…`) 120 a minute per address, as the survey it leads to; `2fa/setup` `LOGIN_RATE_LIMIT` a minute per session, as the other two-factor steps (600 before, each). Beyond them, 429.
  - **Quick feedback** takes at most 20 link parameters in `params` (400 otherwise); the page sends the first 20.
  - **Upgrade:** nothing to do.
- **Creation requests take an `Idempotency-Key`, so a retry no longer creates twice** (`out/auditoria-idempotencia-limites-pool.md`, I9):
  - **Covered:** CAWI waves, exports, API keys, webhook endpoints, goals, share links, review comments, library items, the history import of the contact registry, and the sample `batch`, `replace`, `release` and `field-cases` (each of which added N cases again when repeated).
  - **How it answers:** the same key with the same request (method, path, query, body) gets the first answer again, with `Idempotent-Replayed: true`, and nothing runs twice (a new API key is shown again, not made again); the same key with another request answers 422 `IDEMPOTENCY_KEY_REUSED`; while the first request still runs, 409 `IDEMPOTENCY_KEY_IN_FLIGHT` with `Retry-After: 1`. A request refused before doing anything (4xx, or 503 busy) frees its key; after any other error the key stays in flight until it expires, as the work may have been done. Without the header, requests run as before.
  - **The web app** sends a new key with each of those actions and, with it, now tries the action again by itself after a lost connection, a 503 or a 409 in flight, as it already did for reads.
  - Keys are kept a day per organisation and person in the new table `idempotency_keys` (migration `0045`, under the row-level policy), the answer sealed with `ENCRYPTION_KEY`; the new hourly job `idempotency.sweep` deletes them.
  - **Upgrade:** run the migrations. During a key rotation, keep `ENCRYPTION_KEY_PREVIOUS` for at least a day after setting the new key.
- **Every call to an outside service has a total time limit** (`out/auditoria-idempotencia-limites-pool.md`, L11, P13 and P14), so a slow or hung service ends the call instead of holding one of the job lanes (and, without Redis, the e-mails and resets of every organisation behind it):
  - **SMS** (Azure Communication Services) and the **geocoder** (Nominatim) give up after 10 s; until now they waited for the HTTP client's 300 s. The geocoder keeps at most 10 000 addresses in memory (the least recently used are dropped) and refuses a lookup when 1 000 are already waiting (the geocoding job counts it as failed, with a warning in the log).
  - **SMTP** keeps a pool of up to 3 connections, each reused for up to 100 messages, instead of a new connection (TCP, TLS, sign-in) per e-mail; 10 s to connect and to greet and 30 s of silence end a call (nodemailer's defaults were 2 and 10 minutes). The pool is closed on shutdown, after the jobs finish.
  - **Webhooks and web push** end 15 s after the request started, answer included, besides the 10 s without a byte: a receiver that drips its answer no longer keeps a delivery open. A receiver whose status arrived in time is judged by it. At most 5 webhook deliveries are sent at once (20 before).
  - **Blob Storage** (exports): each try ends after 60 s, on the service's side and now on the client's, with at most 3 tries; creating the container and deleting a file have a limit of their own.
  - **Upgrade:** nothing to do. An `SMTP_URL` that already says `?pool=true` works as before; parameters in it (`?pool=false`, `?socketTimeout=…`, `?maxConnections=…`) take precedence over the new values. A webhook receiver that takes more than 15 s to answer now sees its deliveries retried: it should answer first and work afterwards.
- **Analysis held within a memory budget, and the share link can no longer empty it** (`out/auditoria-idempotencia-limites-pool.md`, L4):
  - **The cache of toplines, crosstabs and summaries is bounded by memory**, not by a count of 50 results: new setting `ANALYSIS_CACHE_MB` (256 MB per API process by default, 0 keeps nothing), least recently used first out. It keeps a project's data per organisation, project and filters (questionnaire, mode, dates, interviewer, approved only); the label language and the `where` filter are applied to the kept data, so changing them reads nothing again. A newer version of the same data replaces the older one instead of sitting beside it. Data larger than the whole budget is computed for the request and not kept (a warning in the log, at most once a minute).
  - **Concurrent requests for the same data share one read** (several viewers opening a share link at once read the interviews once), and the interviews are read in pages of 1000 rather than in one query; the results are the same.
  - **The label language must be one of the questionnaire's**: any other (`lang=aa`, `ab`, …) shows its default language, as no language does, instead of building a new table. Before, a language the questionnaire lacked showed the first language of each text.
  - **Limits**: 30 requests a minute per session on `topline`, `crosstab` and `summary` (600 before), and 10 a minute per address and link on the public share link `public/share/:token`, 60 per address over all links (60 per address before); beyond them 429 with `Retry-After`.
  - **Upgrade:** nothing to do. On large projects check the API's memory: the default 256 MB is on top of what it used before; set `ANALYSIS_CACHE_MB` lower on small plans.
- **Rate limits that cannot be sidestepped** (`out/auditoria-idempotencia-limites-pool.md`, L6, L7, L8 and L16):
  - **IPv6 counts by its /64 in every limit by address**: sign-in, password reset, invitations, open links, respondents, share links and the per-route ceiling, as the ceiling over all routes already did; a client no longer gets a new allowance by picking another address of its own network.
  - **At most 3 password reset links an hour per account**, from wherever they are asked: the ones past it are dropped without a word, and the answer is the same 204. The counter holds a keyed hash of the address, never the address.
  - **A locked account's owner gets at most one notice a day**, however often someone locks it again.
  - **Invented session cookies and API keys no longer cost a database lookup each**: refused ones count against their address, and past `AUTH_FAILURES_PER_IP` a minute (new setting, default 60, 0 turns it off) the address gets 429 `TOO_MANY_REQUESTS` before the database is asked; sessions and keys accepted lately go on (on any instance with Redis, else on the same one). A cookie not accepted lately counts against its address in the rate limits, not against itself.
  - `RATE_LIMIT_PER_IP` is described as what it is: a ceiling per address **on each route**; the one over all routes is `RATE_LIMIT_PER_IP_TOTAL`.
  - **Upgrade:** nothing to do. A large office or call centre behind one public address where many sessions expire at once could meet `AUTH_FAILURES_PER_IP`: raise it for them if they see 429 `TOO_MANY_REQUESTS` after a sign-out. Without Redis the counters (reset links, lock notices, failures) are kept by each instance and start again with it.
- **Long exports and scanned batches are built once, and a late worker can no longer spoil them** (`out/auditoria-idempotencia-limites-pool.md`, I5): the worker that takes an export or a scanned batch now holds a claim (a new token on the row each time it is taken) and renews it every minute while it runs; the job is taken again only when that heartbeat is 30 minutes old, instead of whenever it had been running for 30 minutes. Everything the worker writes afterwards (scanned pages, done, failed, back to the queue) lands only while it still holds the claim, and an export's file is stored under a key of its own per claim (`<organisation>/<export>/<claim>/<file>`). Until now an export or batch taking more than 30 minutes was built a second time by another worker, and the first could delete the second's file, mark a finished export failed, or delete the second's scanned pages while both made the same interviews.
  - **Upgrade:** migration `0042_job_claims.sql` adds `claim_token` and `heartbeat_at` to `exports` and `papi_scan_batches`. Exports already stored keep their keys.
- **The refresh of the analysis model after an erasure, and the sweeper's offers, are no longer swallowed by an old job id** (`out/auditoria-idempotencia-limites-pool.md`, I4): with Redis, BullMQ ignores a job id it still keeps, a failed job's for a week. The refresh after an erasure used one fixed id, so an erasure made while a refresh ran (or within a week of one failing) left the erased data in the model until the next scheduled refresh, never if it was set to "never". It now uses one id per 10-second window, starting once the window ends: erasures close together share one refresh, which reads them all. The sweeper offers a job left behind under a new id every 15 minutes, instead of one per attempt that a failed job could block for a week. Without Redis the refresh runs at once, as before.
- **Restarts no longer cut requests short or hang** (`out/auditoria-idempotencia-limites-pool.md`, P6): on SIGTERM (a restart, a deploy, a slot swap) the API now stops listening first and answers a request still arriving on an open connection 503 `BUSY` with `Connection: close`; requests under way finish (up to 10 s), live dashboard streams end (the dashboards reconnect on their own), jobs running in the process finish (up to 10 s; on the worker, which stops taking jobs, up to 20 s), and only then do the database pool, the bus, the rate-limit storage and Redis close. Until now the pool closed first, while requests still arrived, and an open live dashboard kept the server from closing until App Service killed the process. A watchdog exits the process at `SHUTDOWN_GRACE_MS` (new setting, 25 000 ms) whatever is still waiting; each step is logged (`"context":"Shutdown"`).
  - **Upgrade:** on App Service set `WEBSITES_CONTAINER_STOP_TIME_LIMIT` to 60 (seconds; `main.bicep` and the `appconfig/` templates now do), longer than `SHUTDOWN_GRACE_MS`; with containers, give them a stop grace period of 30 s or more.
- **Jobs run by the API have their own database connections, and exports have limits** (`out/auditoria-idempotencia-limites-pool.md`, P8 and L5):
  - **Without Redis** (App Service from a zip) the jobs the API runs (exports, scans, the analysis model, e-mail…) use a small pool of their own: 2 × (`JOB_CONCURRENCY` + `HEAVY_JOB_CONCURRENCY`) connections (10 with the defaults), sessions named `wansurvey-jobs`, and the worker's statement time limit (`DB_WORKER_REQUEST_TIMEOUT_MS`, 10 minutes) instead of a request's 30 s, so a large export no longer fails on the time limit and never takes the connections requests wait for. Scheduled runs hold their application lock on that pool too.
  - **At most 500 jobs** are kept queued or running in such a process: beyond it an export request answers 503 `BUSY` with `Retry-After`, other work is picked up later by the sweeper or the next scheduled run.
  - **Exports waiting to be built:** at most 2 per person and project and 10 per organisation (429 `TOO_MANY_EXPORTS`, «too many exports are waiting to be built»), and 5 export requests a minute per session (`EXPORT_RATE_LIMIT`, new setting; 429).
  - **Upgrade:** count 2 × (`JOB_CONCURRENCY` + `HEAVY_JOB_CONCURRENCY`) more database sessions per API instance without Redis (`docs/operations.md`, «Pool size and concurrency»); `DB_POOL_MAX` is now all for requests. Migration `0043` adds an index for the pending exports.
- **Short transactions for retention, sealing and recordings** (`out/auditoria-idempotencia-limites-pool.md`, P2 and P4):
  - **The nightly retention works in batches of 100 cases**, each in its own transaction (500 frame units for the sampling frames), instead of one transaction per organisation over all its projects (up to 5000 cases each), which held thousands of row locks for minutes and could make every organisation's screens wait. Still up to 5000 cases per project and night; each case keeps its `case.anonymised` entry. A batch that fails is rolled back alone and logged; the other projects go on. Frame units are logged as one `cases.frame_anonymised` entry per batch.
  - **Recordings are deleted after the commit, with no transaction open**: the retention batch (or an erasure request) commits, then the files are deleted from Blob Storage, then their rows. A file that cannot be deleted no longer undoes the whole night's work: it is logged, keeps its row and is deleted the next night; an erasure request succeeds and its leftover file goes the same way. `audio.retention` reads, deletes and logs recordings 500 at a time the same way.
  - **The hourly sealing of personal fields** (`pii.encrypt`) reads 1000 cases per transaction, in pages, instead of all the cases of a project at once.
  - **Audio uploads hold no connection while the file goes up**: checked in one short transaction, written to storage with none open, recorded in another. The same segment sent twice at once is kept once (both answers say it is kept); other audio racing for a segment already taken is refused with `SEGMENT_EXISTS`; an upload that does not end with a row (refused, or a database error) removes its file instead of leaving it behind. The insert checks again that the interview was not decided meanwhile, and no audio is taken any more for an interview whose case was erased (404). New files are named `<segment>-<id of their row>`; earlier ones keep their names.
  - **`READ_COMMITTED_SNAPSHOT` is turned on by the migrations** on SQL Server and Managed Instance (Azure SQL Database has it on), after their transaction, only when it is off and the owner may: reads no longer wait for writers. New script `infra/sql/07-read-committed-snapshot.sql`; `01-create-database.sql` turns it on in the database it creates.
  - **Upgrade:** nothing to do on Azure SQL Database. On SQL Server or Managed Instance, the first start (or `db:migrate`) of this version runs `ALTER DATABASE … SET READ_COMMITTED_SNAPSHOT ON WITH ROLLBACK IMMEDIATE` (a few seconds), which rolls back the transactions other sessions have open in the database at that moment and closes their connections: requests of instances still running the previous version may fail once. To avoid it, have the DBA run `infra/sql/07-read-committed-snapshot.sql` at a quiet time before deploying. A login without ALTER on the database only gets a warning in the log; with `db:script` files, run `07-read-committed-snapshot.sql` after them. If other applications share the database, check them with it first.
- **Azure SQL failovers no longer fail requests, and a connection never carries one organisation into the next transaction** (`out/auditoria-idempotencia-limites-pool.md`, P5 and P7):
  - **Transient errors are tried again.** When Azure SQL fails over or reconfigures (planned maintenance happens several times a month), runs short of resources, or a connection is lost, a transaction runs again on another connection after about 0.2 s, 0.8 s and 2 s, but only if it failed before its COMMIT was sent; a failure while the COMMIT was on its way is reported as before, since the work may have been saved. The sign-in, API-key and link lookups made outside a transaction are tried the same way, except the procedures that count failed sign-in attempts. Until now only a deadlock was tried again, and these requests answered 500. When every try fails the answer is 503 `BUSY` with `Retry-After`. Each new try is logged at `warn`.
  - **The session context is set whole at the start of every transaction.** The organisation and the acting person are set together, to a value or to NULL, before the transaction's own work; until now a transaction that set no organisation (account changes, a public link that matched nothing) relied on the previous one having cleared it. A connection whose clearing, commit or rollback fails is closed instead of going back to the pool (the failure used to be ignored).
  - **Upgrade:** nothing to do. Expect `Transient database error …` warnings during Azure SQL maintenance; many of them at other times point at the tier's limits or the network (`docs/operations.md`, «Pool size and concurrency»).
- **No duplicate invitations, SMS, webhooks or notifications when dispatchers overlap** (`out/auditoria-idempotencia-limites-pool.md`, I2, I3 and I11):
  - **E-mail and SMS.** A dispatch run stamps the invitations it takes with a token of its own (new column `invitations.lease_owner`, migration 0044). Right before each message it checks that the lease is still its own and that the invitation still waits for that message, and extends the lease; otherwise it skips it. Until now, a run slower than its 10-minute lease (with a second process, a scaled-out worker or a staging slot on the same database) could send again what another run had taken. Results are recorded only while the lease is the run's: a bounce or a suppression that arrived during the send is no longer overwritten with `sent`, and failed attempts are counted in SQL, so none is lost. A run starts no send after 5 minutes; what is left waits for the next run.
  - **SMS through Azure Communication Services** carries `Repeatability-Request-ID` (from the invitation, the message and the attempt) and `Repeatability-First-Sent` (the first try, kept in the new `invitations.send_started_at`), so a resend after a crash between the send and its record is dropped by Azure. **E-mail over SMTP** stays at least once: a crash in that moment still resends, now with the same `Message-ID`, which mail servers and clients that drop duplicates use.
  - **Password reset.** A retry of the job that e-mails the reset link sends the link it made the first time, instead of a new one that voided the first e-mail's; the request is audited once, and a link already used is not sent again.
  - **Webhooks and web notifications.** A delivery is claimed with its attempt number: right before the call the claim is checked and extended, and the result is recorded only while it is still the run's. One run at a time per process. A notification is no longer sent twice by overlapping runs; a webhook could, and still can if its call was already out when its claim ran out (receivers drop repeats by `webhook-id`).
  - **Upgrade:** nothing to do; migration 0044 adds two nullable columns.

- **Scheduled jobs run without Redis** (`out/auditoria-idempotencia-limites-pool.md`, I1): on App Service from a zip (no Redis, no worker) the API now runs every schedule itself, not only the ones repeated every few seconds: the sweeper (exports and scanned batches left queued after a restart), the nightly recompute, retention of personal data, exports and recordings, the sealing and re-sealing of personal data, case expiry, the risk scores, the abandonment of sample uploads and the analysis model. Cron patterns are in UTC, as on the worker. `pii.encrypt`, `crypto.rekey` and `cases.expiry` also run once shortly after the start, as they do on the worker. Each scheduled run takes a SQL Server application lock named after the job (`wansurvey-job:<job>`), so a staging slot or a second process on the same database skips it instead of running it twice (`docs/operations.md`, «Background jobs»).
  - **Upgrade:** nothing to do. After the first start of this version expect these jobs in the log; the first run of the sealing jobs may take a while with a large sample.

- **CSV uploads have the same bounds as Excel ones** (`out/auditoria-idempotencia-limites-pool.md`, L2): a sample import or a registry list in CSV is refused when a line has more than 500 columns, a line holds more than 64 KB, or rows × columns pass 2,000,000 cells, as a workbook already was. A CSV of 200 KB (a header of thousands of commas over many short lines) could take the API to some 700 MB; it is now refused at once. Reading stops soon after the row limit. Real files are read as before; a CSV of 200,000 rows now fits in up to 10 columns, as an Excel file did.
- **Request bodies limited by route, and floods turned away before they are read** (`out/auditoria-idempotencia-limites-pool.md`, L1 and L6):
  - **JSON bodies are 100 kB unless the route needs more**: 512 kB on public routes (respondents, open links), 2 MB for case lists (assign, share out, apply rules), code lists, an interview's submission (devices and respondents) and an import's mapping, 5 MB for questionnaire drafts (and a questionnaire from a file), library entries, interview syncs (devices and respondents), the registry's loads and coding open answers. A larger body is refused with 413 `PAYLOAD_TOO_LARGE` before it is read. Until now any route, even one that does not exist, read and parsed up to 5 MB before anything else ran.
  - **JSON nested more than 64 levels deep is refused** (400 `JSON_TOO_DEEP`) by a quick scan before it is parsed; malformed bodies answer 400 `INVALID_BODY`.
  - **A ceiling per address over all routes together**: new setting `RATE_LIMIT_PER_IP_TOTAL` (1200 requests a minute by default, IPv6 counted by /64, 0 turns it off), answered with 429 `TOO_MANY_REQUESTS` and `Retry-After`. The existing `RATE_LIMIT_PER_IP` counts each route on its own (its description said otherwise). Load shedding and this ceiling now run before any body is read; `/health` and the web app's files are not counted.
  - **nginx** (the web container) takes 1 MB by default, 6 MB on the 5 MB routes, 3 MB on the 2 MB routes and recordings, 25 MB on file imports and 100 MB on scans, instead of 25 MB everywhere.
  - **Upgrade:** nothing to do in most installations. A large office or call centre whose people all reach the API from one public address shares `RATE_LIMIT_PER_IP_TOTAL`: raise it for them if they see «Too many requests from this network». Where more proxies sit in front of the API, check `TRUST_PROXY_HOPS` (2 for a load balancer before nginx, 3 for nginx on App Service proxying to an API App Service of its own; docs/operations.md, «Proxies and timeouts»): with 1, every user counts as the same address and the whole installation shares one allowance. Scripts that sent large JSON to other routes get 413; the routes and their sizes are listed in `apps/api/src/common/body-limits.ts`.

- **Anonymous respondents can no longer fill the database** (`out/auditoria-idempotencia-limites-pool.md`, L3 and L14):
  - **A respondent's sync is bounded**: at most 200 changes per send (the web survey sends a longer backlog in several), a snapshot of at most 256 kB, paradata details of at most 4 kB, and no text answer over 10,000 characters. Interviewers' devices keep 2000 changes per send. Path keys sent with a submission are at most 200 characters, as answer keys are.
  - **Each respondent's interview keeps about 2 MB at most** (its recorded changes, paradata and snapshot); a sync past it is refused (413 `RESPONDENT_QUOTA`) and the survey says no more answers can be saved with the link.
  - **An open link starts at most `OPEN_LINK_DAILY_STARTS` interviews a UTC day** (new setting, default 5000), on top of 20 a minute per address; past it the respondent reads «this survey is not accepting more answers today» (429 `OPEN_LINK_LIMIT`).
  - **The web survey records a text once the respondent pauses typing** (about half a second, or on moving on, sending or leaving the page), as one change, instead of one change per letter holding the whole text each time.
  - **No text answer is longer than 10,000 characters**, whatever the question's maximum: the form stops typing there, the engine refuses a longer one, cuts a formula's or prefill's text there, and reports one kept in a snapshot as too long. A text over its maximum is no longer matched against the question's pattern (the length error is the one shown, and the match cost time in proportion to the text).
  - **Upgrade:** nothing to do; set `OPEN_LINK_DAILY_STARTS` higher for an open link expected to take more than 5000 answers a day.
- **Database connections under load** (`out/auditoria-idempotencia-limites-pool.md`, P1, P3, P10, P11):
  - **A busy database answers 503 «busy, try again», not a 500 after 30 s.** A request that finds every connection taken waits up to 8 s, then gets 503 `BUSY` with `Retry-After` (a job in the worker waits up to 60 s); a lock waited for too long now carries `Retry-After` too. Neither is reported as an error to Application Insights.
  - **`/health` and the worker's health port no longer wait in the pool**: they check the database on a connection of their own and answer within 3 s, so a busy instance is not taken for a dead one and recycled; a database that is down still answers 503.
  - **Fewer requests at once by default**: `MAX_CONCURRENT_REQUESTS`, when not set, is 5 × `DB_POOL_MAX` (50 with the default pool; it was 200); the Bicep and the production template set 60 with a pool of 12. The rule, with the jobs that share the pool when there is no Redis, is in `docs/operations.md` («Pool size and concurrency»).
  - **A request never holds two connections**: the project's people page read the project and the role matrix in a second transaction while holding the first, and sending an invitation again looked up the person's other organisations the same way; either could deadlock the pool under load. Opening a transaction inside another now fails in development and the tests, and is logged in production.
  - When the database refuses connections (a failover, a wrong password) the pool tries again every second instead of every 200 ms and logs why (at most every 30 s); idle connections are kept 5 minutes instead of 30 s; sessions are named `wansurvey-api`, `wansurvey-worker` or `wansurvey-migrate` in `sys.dm_exec_sessions`.
  - **Upgrade:** if you set `MAX_CONCURRENT_REQUESTS` yourself, consider about 5 × `DB_POOL_MAX`; nothing else to do.
- **Security, phase 3 of the audit: contacts sealed, and a key that can rotate** (`out/auditoria-seguridad.md`, M11 and «Cifrado de campos»):
  - **Phones, e-mails and addresses are encrypted in the database (M11)** (migration `0041`): a case's contacts, the contacts of the sampling frame, the address of each invitation, the suppression list, the no-contact list, the participation history and the staged rows of a sample upload. Where they are looked up (suppressions, the no-contact list, duplicates across projects, an SMS «STOP») a keyed hash is used instead of the value. Searching the no-contact list by part of a number still works. The analysis user reads none of them.
  - **Field encryption is bound to its place and fixes its tag length**: each sealed value now carries the id of its key and is tied to its column and organisation (a value copied elsewhere does not open); only full 16-byte tags are accepted. Values sealed by earlier versions still open.
  - **The encryption key can be rotated** without downtime: new settings `ENCRYPTION_KEY_PREVIOUS` (the key(s) being replaced) and `ENCRYPTION_INDEX_KEY` (the root of lookup hashes, PAPI page codes and e-mail link signatures, which must not change), and a job, `crypto.rekey`, that moves every value to the current key. Runbook in `docs/operations.md` («Rotating the encryption key»).
  - **Upgrade:** run the migrations as usual. Contacts already stored stay readable and are sealed by the worker in the background (`pii.encrypt`, a few seconds after it starts, then hourly); with a large sample, expect the first run to take a while. Until it has run, a no-contact entry added in the meantime does not yet keep a case with an old, still plain phone off the call queue. Nothing else changes; set `ENCRYPTION_INDEX_KEY` to the current `ENCRYPTION_KEY` only when you plan the first rotation. Scripts or reports that read these columns directly in the database now see sealed values.
- **Security, phase 2 of the audit: who sees and changes what across projects** (`out/auditoria-seguridad.md`):
  - **Phones and e-mails in other projects (M5).** The import report and the case drawer name another project, and count its cases, only if you see every case there; a match in a project you cannot see reads «already in a project you cannot see», with row numbers only. The report kept with an import no longer holds project names.
  - **External clients no longer see who is interviewing.** The live dashboard's «Interviewing now» (names, user ids, cases) is only for people who follow the team (`metrics.team`); clients see the figures.
  - **Taken off a project, taken off its work.** Recordings, comments on returned interviews and phone-call outcomes are accepted only from someone who still conducts (or keys) in that project; work started before a project closed still comes in as before. Recordings are no longer taken for an approved or rejected interview (`INTERVIEW_DECIDED`). Someone taken off a project can still give a phone case back.
  - **The analysis model's refresh frequency is the installation's.** With several organisations only the people in the new setting `INSTALLATION_OPERATORS` (e-mails) change it or refresh now; with `SINGLE_TENANT=true` the organisation's administrators keep it.
  - **Nobody approves, rejects or corrects an interview they conducted themselves** (`OWN_INTERVIEW`), except whoever runs the project (a small team), and the activity log marks it «Own interview».
  - **The question library:** editing or deleting an entry someone else added needs questionnaire editing across the organisation (`LIBRARY_ORG_WIDE`); changes are now in the activity log («Changed in the library»).
  - **A device that kept a reassigned case** can no longer start new interviews in it (`NOT_THIS_DEVICE`); one it began before the case changed hands is still taken.
  - Background geocoding status and the analysis results cache are kept per organisation.
- **Security of personal data, from the audit** (`out/auditoria-seguridad.md`, M9, M12, M13, M16 and low findings):
  - **The read-only analysis user no longer sees personal data** (migration `0038`). It now reads only views named `bi_lector_…`, one per table of the model, without the answers to questions marked personal, the case's sample, the interview's position, the text of notes and the raw paradata; the model's own tables and the `fuente_*` views are refused to it. **Power BI reports must point at the `bi_lector_` views** (same names and columns otherwise, see `docs/bi.md`); someone allowed to see personal data gets a separate user that the owner grants the tables. `infra/sql/03-users.sql` and `04-check-permissions.sql` follow.
  - **Erasure removes the interview's GPS position** (start and end of a face-to-face interview), and the analysis model is refreshed straight after, even when its refresh frequency is set in the application (that refresh used to stand aside).
  - **Retention also counts from a project's closing**: once a project has been closed for longer than its retention period, its cases left open lose their personal data, and so do the units of its sampling frame that were never selected (sealed fields and contacts). Reopening the project stops the count.
  - **SMS numbers never appear whole in the log** (`+51••••21`), and an SMS wave is refused in production while `SMS_PROVIDER` is still `console`, which sends nothing (code `SMS_NOT_CONFIGURED`).
  - **The log stream is cleaned like Application Insights**: numbers, quoted values, the values of duplicate-key errors and credentials in URLs are removed from messages and errors, not only e-mail addresses; long texts are cut before cleaning, so a huge message no longer costs seconds of CPU.
  - **Abandoned sample uploads are purged every night** in every organisation (`imports.abandon`, 03:20 UTC), not only when someone uploads again.
  - **The audit log keeps no free text that may hold personal data**: an assignment rule is kept as the fields it reads, its length and a fingerprint; an erasure's request reference as its fingerprint and length (keep the reference in your own register).
  - **Columns that look personal are ticked as personal when importing a sample** (names, phones, e-mails, ID numbers, addresses, birth dates, positions, in Spanish and English), also when a column is switched to a sample field; they can be unticked.
- **Security, phase 1 of the audit** (`out/auditoria-seguridad.md`):
  - **The package ships the lockfile's versions.** `package-appservice.sh` and the API Dockerfile deploy from `pnpm-lock.yaml` (no `--legacy` re-resolution from the registry), and `scripts/check-package-lock.mjs` fails the build if any shipped package is not a locked version (the last zip had 33). Overrides fix `minimatch`, `cross-spawn` and `fast-xml-parser` advisories, so the CI dependency audit passes again; production has none.
  - **Rate limits count per client again.** App Service forwards `ip:port` (a new port per connection), so every limit gave each connection a fresh allowance and API-key address lists never matched; `req.ip` is now the bare address for everything.
  - **Owner-only powers stay with owners.** `apikeys.manage` and `audit.export` can no longer be given to a customised role, and nobody can grant a customised role that carries permissions they do not hold themselves (users page and project people).
  - **API keys stop with their maker**: a key works only while whoever made it is an active member who still manages keys.
  - **Hostile .xlsx samples are refused** quickly: only the chosen sheet is read, with limits on rows, cells (2 M), columns (500) and inflated size (100 MB); a 1.4 KB file that took ~650 MB is refused in milliseconds.
  - **The owner's database connection is forgotten** once the migrations at start ran: the serving process keeps only `DATABASE_URL`.
  - The API warns at start if a production database URL has `trustServerCertificate=true`; the guide no longer shows it. The Bicep template turns off basic-auth publishing (SCM and FTP).
- **Security, infrastructure and supply chain** (`out/auditoria-seguridad.md`):
  - **`infra/azure/main.bicep` now describes the real deployment**: the zip on App Service's Node 24 (one instance, `npm start`, run from the package, no rebuild), Azure SQL (new, or an existing server), Blob Storage as before, and a new Key Vault (RBAC, purge protection) that the app reads with its identity: every secret is a Key Vault reference, and the owner's `DATABASE_ADMIN_URL` is not in the app's settings. Logs go to Log Analytics (console and HTTP), with optional Application Insights and optional access restrictions for the app and its deployment site. **Upgrade:** the container (sidecar) template is gone; run the migrations as a separate step before each release and make the first administrator with `infra/sql/06-initial-admin.sql` (`docs/azure.md`).
  - **CI**: the workflow's token can only read the code, every action is pinned to a commit and the service images to a digest, and Dependabot proposes weekly updates (actions, npm grouped, base images). The deployable zip is built only for pushes to `main` and tags, not pull requests, with its SHA-256 in the run summary and a signed build provenance (`gh attestation verify`).
  - **The production zip leaves out the development tools** (demo seeds with their default password, `dev-db`, load-test setup and simulator) and the server's source maps; the `--dev` zip keeps them. The migration command is `node dist/db/mssql/migrate.js` (the guides said `dist/db/migrate.js`).
  - **Docker Compose** publishes SQL Server and Redis on this machine only (`127.0.0.1`), a `.dockerignore` keeps `.env` files, local data and build output out of images, and the web image moves to nginx 1.30 (the supported stable line), with the same strict CSP.
- **Security: scanned paper forms** (audit M4, M8 and two low items):
  - **Keyers see and take only their own scanned forms.** Without permission to see every case, the scans page lists only the forms of cases you hold (and the unread pages of what you uploaded), a scanned page opens only for its case's holder, its keyer or a reviewer, and «Complete form» works only on cases you hold. Looking up a form by its id finds only a case you hold, a free one in a pool, or one waiting for its second keying.
  - **A scanned form is read only into a case its uploader holds** (or any case, for people who see every case), and only with a published, open questionnaire version of that project fielded on paper, as offline CAPI interviews are checked. Other pages are left unread with the reason.
  - **The code on machine-readable forms is now signed** (a key derived from `ENCRYPTION_KEY`), so an edited code is refused («the code cannot be trusted»). Forms printed before this version are still read, but only when uploaded by whoever holds the case. Forms printed now cannot be read back by an older version; changing `ENCRYPTION_KEY` makes printed forms unreadable, so print them again.
  - **Scans are read one page at a time** and received on disk, so a large batch no longer fills the API's memory; a PDF whose pages add up to more than about 300 A4 pages at 150 dpi is refused (split it).
  - **A batch that cannot be read no longer keeps its PDF**, and scanned pages that belong to no form are deleted 30 days after their batch ends (erasing a case could not reach them).
- **Security, hardening of the edges** (`out/auditoria-seguridad.md`):
  - **`NODE_ENV` is required.** Without it the API, the worker and the installation wizard refuse to start and say so (it used to mean development: no Secure cookies, no HSTS, no production checks). Set `NODE_ENV=production` on every real installation; the templates, `.env.example`, the dev launcher and the tests already set it.
  - **The application's database user must not be the owner.** At start the API (and the worker) ask SQL Server who `DATABASE_URL` is; if it is `dbo`, a sysadmin or in `db_owner` — for whom row-level security does not separate the organisations — production refuses to start, and elsewhere the log warns.
  - **Production refuses more example settings**: the passwords of `.env.example` and `docker-compose.yml`, and examples in `REDIS_URL` and `AZURE_STORAGE_CONNECTION_STRING`; `REDIS_URL` must be `rediss://` (TLS) unless Redis runs on the same machine.
  - **API answers and export downloads carry `Cache-Control: no-store`** (logos, QR images and the web app's files keep their own caching).
  - **The API map (`/docs`, `/docs/openapi.json`) is not served in production.**
  - **Paths are matched as written**: `/HEALTH` or `/API/…` no longer reach a route past the `/health` address list.
  - **Load shedding**: only the live dashboard's stream is exempt; an `Accept: text/event-stream` header on any other request no longer skips the limit.
  - **The wizard's "check again"** (`POST /setup/check`, public) looks at the database at most every 10 seconds; in between it answers the last result.
  - **nginx** passes the client address on to `/health` as on the other locations, so `HEALTH_ALLOWED_IPS` cannot be fooled with a forged `X-Forwarded-For`.
  - **Webhooks** also refuse the IPv6 forms that carry an IPv4 address (IPv4-compatible and hexadecimal mapped, translated, NAT64 local use, 6to4, Teredo) and the IPv6 documentation ranges.
  - **CSV files made in the browser** (a wave's links, the link builder, crosstabs) put an apostrophe before a cell that starts with `=`, `+`, `-`, `@`, tab or carriage return, as the exports do.
  - **A text question's pattern** is checked with the linear-time matcher, so a pattern like `(a+)+$` cannot hang the server; capitals still count. The questionnaire check now refuses patterns that matcher cannot run (look-around, back-references) when they are written.
  - **The browser forgets an open link's token** once its interview is sent (it keeps only that the link was answered), and the signed-in person kept for working offline is forgotten as soon as the server says the session has ended.
- **Security, sign-in and respondent links** (audit, «Autenticación» and public surfaces):
  - **Microsoft sign-in links an account by a verified address only.** The token's `email` counts when Microsoft marks its domain verified (optional claim `xms_edov`, add it to the app registration) or when it equals the user principal name; otherwise the UPN is used. An unverified e-mail that names an existing account ends with «email_not_verified» instead of taking it. Every first link is audited with how it was matched. The first administrator (`INITIAL_ADMIN_USER`, a UPN) works as before. **Upgrade:** where people's e-mail differs from their UPN, add `xms_edov` (and `email`) as optional ID-token claims, or invite them by their UPN.
  - **Sign-in domains:** with several organisations and no `ENTRA_ALLOWED_DOMAINS`, only an owner adds a new domain on the Organisation page (administrators keep editing the ones listed). One organisation: no change.
  - **Respondent e-mails:** the open pixel and the unsubscribe link (and `List-Unsubscribe`) no longer carry the survey token, so a mail proxy's log cannot open the survey; links already sent keep working. A wave created without an end date for its links now ends them 180 days after it is sent (each link can still be changed).
  - Password mode (development and tests only; production uses Microsoft): invitation links are no longer shown to whoever invites an existing account; a wrong current password on an invitation counts towards the lock and uses the link up; an account pending in two organisations chooses its password through «Forgot your password?»; resending an invitation ends only that organisation's earlier links; second-factor codes are counted before they are checked and limited per account; a new or used reset link voids the others; «Forgot your password?» answers at once whatever the address (the e-mail goes from a background job); the public sign-in forms take JSON only (no sign-in from another site's form); a session waiting for its code sees nothing of the person or organisations in `/auth/me`; an idle password session no longer links a Microsoft identity.
- **Offline devices protect what they keep** (audit M10):
  - **Encrypted at rest**: downloaded cases, answers, changes waiting to be sent and recordings are kept encrypted (AES-GCM) with a key made on the device that cannot be read out of it. This stops reading the data straight from the browser's storage; it does not stop someone using the app as the signed-in person, so field devices still need a screen lock and disk encryption (docs/security.md, "Offline devices").
  - **Each person has their own store on a browser**: another interviewer signing in on the same tablet sees nothing of the first one's work; work kept on signing out is sent when its owner signs in again.
  - **Mark a device as lost**: on the live dashboard, "Cases on devices", supervisors and project managers can mark an interviewer's device as lost. Its cases are freed at once; the next time it connects it deletes everything it keeps (interviews not yet sent are lost) and signs out. Both steps are in the activity log.
  - **The app opens offline for 14 days at most** since the person last reached the server (`OFFLINE_SIGNIN_DAYS`), then asks to connect and sign in again.
  - **Upgrade**: migration `0038_device_revocations.sql`. On each device, the first person to open the app after the update takes over the data of the old shared store (unsent work included), encrypted; have each tablet's own interviewer sign in first.
- **A test finds every word the screens cannot reach** (`apps/web/test/i18n-lookup.test.ts`): every key of the staff and questionnaire catalogues, in both languages, is looked up as the app does (a `:` or `.` inside a key made i18next show a piece of it, as the API keys page did), and every value the app names (scopes, webhook events, audit actions, roles, modes, question types, call outcomes, sampling methods…) has its words. The API keys' words are now `area_read`.
- **API keys: what each key may read is named again** («Proyectos», «Casos»…; it showed «read» for every one, in the new-key form and in the list), and a key's name keeps its line with the start of the key under it.
- **«Bitácora» is now «Auditoría»** (in English, «Audit log»): the menu, the page, its permissions and every mention. Its address and data do not change.
- **`LOG_LEVEL`: error, warn, info (default) or debug**, each including the ones before. `debug` writes one line per request (method, route, status, duration, request id, user id), each outside call (Entra, SMTP, SMS, webhooks, geocoder, Key Vault, Blob Storage) with its result and time, and each SQL statement's duration without its values; it warns at start in production. `info` no longer writes a line per request (that is `debug` now); refused requests are `warn`, failures `error`. JSON lines in production, readable text elsewhere; errors to stderr. Security events (sign-in, roles, keys…) and each migration applied are written at `info`. E-mail addresses are masked and request bodies, tokens, cookies and query values never written. `fatal` and `trace` are no longer accepted (they stop the start). How to keep the logs on App Service: `docs/operations.md`.
- **Side panel.** Projects and Administration fold (a chevron beside each; open while one of their pages is shown, and as the person left them); every page in it has its icon; hover is a clear band with white text and the open page brightens; only the list of pages scrolls, with a thin bar in the panel's colours, while the logo and the foot stay; the compact/keep-open button is a round tab on the panel's edge, at the logo's height, with no text. Group headings are 12 px.
- **Page-load bar.** A thin bar across the top of the window while a page loads or waits for its first data (not for refreshes of what is on screen); none for pages that open at once.
- **Terms of use: accepted at the end.** The acceptance (box and «Accept and continue») comes after the whole text, under «Your acceptance»; at the top a note says so, with a link down for whoever has read it before.
- **Microsoft sign-in cannot be turned off without local accounts.** Where Microsoft is the only way in, the Organisation page no longer offers «Allow signing in with Microsoft» and the API refuses to turn it off (`SSO_ONLY_WAY_IN`): nobody of the organisation could sign in again. The API's error for the password routes is now `LOCAL_LOGIN_DISABLED` (was `PASSWORD_LOGIN_DISABLED`).
- **Local accounts (e-mail and password) only in development, behind `LOCAL_LOGIN_ENABLED`.** Sign-in with e-mail and password is on only with both `LOCAL_LOGIN_ENABLED=true` and `NODE_ENV=development` (`test` for the automated tests); `LOCAL_LOGIN_ENABLED=true` with `NODE_ENV=production` stops the start. `PASSWORD_LOGIN` is renamed, with no compatibility: if it is still set the API stops and names the new setting (remove it). Otherwise Microsoft sign-in is the only way in and the API needs the `ENTRA_*` settings; the Bicep template no longer has `passwordLogin`. Off, nothing that depends on passwords is shown: the password form, reset and two-step pages, the account menu's «Turn on two-step verification», the two-step column, filter and chip on Users, the two-step tiles on Administration and Home, the two-step card and the «Require it» choice on Organisation, the password-only audit filters, the invitation's password help and the password lines of the About, Privacy and Terms pages. The API refuses to set up the app's code and no longer asks for one set up earlier (Microsoft's MFA applies).
- **Microsoft-only installations (no passwords):** inviting someone takes only the address and the roles: the name comes from the organisation's directory at the first sign-in, and an address outside the organisation's domains is refused (it could never sign in). The Users page no longer shows the app's two-step column there (Microsoft's MFA applies); where passwords exist, an account that signs in only with Microsoft reads «Microsoft» in it.
- **Invitation link to copy.** Inviting someone (or sending the invitation again) shows its link with «Copy link», to pass on by chat or another message while there is no e-mail server; the e-mail is still sent when there is one.
- **Microsoft sign-in:** the account takes the person's name from the directory when it was still named by its address (an invitation, `INITIAL_ADMIN_USER`); a name chosen in the app is kept. A Microsoft session is no longer offered the app's own two-step verification in the account menu (the directory applies its MFA). `PUBLIC_URL` and `PUBLIC_SURVEY_URL` lose a final `/`, so addresses no longer end in `//`.
- **First administrator without `DATABASE_ADMIN_URL`:** `INITIAL_ADMIN_USER` needs the owner's connection to create the first organisation; without it the API now warns at start, and `infra/sql/06-initial-admin.sql` lets the DBA create the organisation and its owner (before, Microsoft sign-in only answered `sso_not_configured`). The API also checks `AZURE_STORAGE_ACCOUNT_NAME` (the bare account name) and explains the `ENCRYPTION_KEY` format at start.
- Installation wizard, «Check again»: it shows when it last looked (with seconds), so a check that finds nothing new still shows it ran; a failed check says why; and once the database is ready the page goes on to the sign-in wherever the web app is served from (it no longer relied on `/health` alone).
- **No contained database any more: the SQL users are made from server logins.** Nothing in
  `infra/sql/`, the migrations or the installation scripts (`/setup`, `db:script`) turns on
  `contained database authentication` or `CONTAINMENT = PARTIAL`, and nothing asks for them: a DBA
  who may not use them can install WanSurvey. On SQL Server and Azure SQL Managed Instance the
  application's user and the reader are each a server login (`CREATE LOGIN … CHECK_POLICY = ON`, or
  `ALTER LOGIN … WITH PASSWORD` to set the password of the URL) and a user `FOR LOGIN` with the schema
  as default; the user name in `DATABASE_URL` is the login. Making them needs the server permission
  **`ALTER ANY LOGIN`** (the migrations with `DATABASE_MANAGE_USERS=true`, `2-users.sql`,
  `03-users.sql`); without it they stop at once with a message that says so and points to
  `DATABASE_MANAGE_USERS=false` / `--users-by-dba`, where the DBA makes logins and users and the owner
  needs no server permission. On **Azure SQL Database**, where logins are made only in `master`, the
  users stay contained users with a password, which need no setting there. `01-create-database.sql`
  and `01-existing-database.sql` no longer change the server or the database's containment: they make
  the owner and, with `@OwnerCanMakeLogins = 1`, grant it `ALTER ANY LOGIN` (no more `ALTER SETTINGS`).
  `05-drop-users.sql` also drops the login of the user (it is the server's: kept when another database
  uses it), and now really drops the reader (it took it for the read/write user);
  `04-check-permissions.sql` shows the login of each user and checks it. A login with a server role or
  permission is never taken over by the migrations. See `infra/sql/02-migrate.md`.

  **Upgrade**: nothing to do. Users that are already contained users stay so: the migrations and
  `03-users.sql` only set their password and default schema, as before, with no login and no server
  permission, and the database stays as contained as it is. A reader added later is made from a
  login, which needs `ALTER ANY LOGIN`. To move to logins (and then turn containment off), use the
  block in `infra/sql/02-migrate.md`, "From contained users to logins". The owner no longer needs
  `ALTER SETTINGS` (`REVOKE ALTER SETTINGS FROM [<owner>]` in master, if step 1 granted it).

- **Responsive details, last pass.** The designer's item editor no longer cuts its type or code
  in the middle of a word («Opción …», «Texto / i…»): in a narrow editor they take a line of
  their own under the arrows and buttons. The phone's top bar is 56 px on a project's pages too
  (it was 64 px), with the project's name still a 44 px target. On a phone, «Retoma donde se
  quedó» is one line with an ⓘ, so a scanned form's second round shows the question and
  Atrás / Siguiente on the first screen, and the preview leaves out the fake window's dots and
  the interviewer's timers. An ⓘ's bubble keeps 8 px from the edge after a resize; a filter chip
  without room shows its value («Sin verificar») instead of a cut word; the flow map's ▾ sits
  inside its section's card, on its title's line; a revoked survey link has no empty white band
  at the top; and the ✕ of a goal is a bordered 44 px button on a touch screen.

- **Every message follows the language, and no more English in the Spanish interface.** About
  eighty status and error messages (closing a questionnaire's fieldwork, renaming or deleting it,
  saving the look, an import's or a sampling plan's errors, the designer's announcements, sign-in
  and password errors, the respondent form's alerts) were kept as finished text, so «Fieldwork
  for Pilot … was closed» stayed in English after switching to Spanish; they are now written out
  in the current language each time they show. Errors from the server that had no code («Project
  not found», «Validation failed», «This person is already a member», an unsafe webhook address…)
  now have one and are shown in Spanish or English, with about a hundred new messages. The
  contrast ratios of the organisation's look and a device's closed-project dates follow the
  regional format, an unreadable test-data JSON in the preview says so in the interface language,
  the link address of a client link has its label, and a few Spanish messages that used «tú»
  («Escribe», «Revisa») use «usted» like the rest. **For developers:** a test fails on text
  written in a component instead of the catalogue, a status message kept as text, a fixed
  locale, a key missing from the catalogue or an API error code without its words (the catalogue
  check compared two empty catalogues until now); the rule and its short allowlist are in
  [`docs/i18n.md`](docs/i18n.md).
- **Touch targets, third pass.** On a phone or a tablet the text actions that stand on their own
  are 44 px tall: «Quitar los filtros», «← Volver» of a paper form, «Fijar metas…» and «Abrir la
  cola de revisión» of the dashboard, the retention notice's link, «Abrir usuarios» and the
  links of the administration's start, the links at the foot of the legal pages and of a
  survey, the breadcrumb and a project's name in the title. The designer's undo and redo are as
  wide as they are tall, and the counts above «Mis casos» are all one height. A download in
  Exportar says «Descargar ZIP» at a button's size instead of «⬇ ZIP» in small capitals. On a
  tablet, the options of a question (with or without a translation beside them) are cards when
  the docked outline leaves the editor narrow, so the labels get the whole width. The tab with
  the focus in a row that scrolls shows its whole ring, the branch above printed slips is no
  longer stuck to the top bar, and the names of the sample variables are one column on a phone.
  Nothing changes on a computer.
- **Tablets and phones, fourth pass (dialogs, cards, metrics, paper).** Confirmations keep their
  buttons at the bottom of the screen on a phone, like the other dialogs: saving the roles'
  permissions, closing a questionnaire's fieldwork, signing out with cases on the device (its
  three choices one under the other, the main one first), revoking an API key, a new key or
  signing secret, withdrawing cases, removing someone from a project, a link's expiry date, and
  the interview's note, audio consent and shortcuts. On a phone every card of the users, the
  project's people, the questionnaires and the personal web links shows its main action
  (_Cambiar roles…_, _Cambiar rol_, _Abrir en el diseñador_, _Copiar_) instead of only «⋯».
  The interviewer metrics are one card per interviewer on a phone (completes, per hour and mean
  length, the rest under "More data", the order chosen above the cards) and, on a tablet, a
  table with the name fixed and the less used figures under each row's ⌄; a computer sorts by
  the headings as before. In a scanned form's second round the question to key comes first:
  the form's date and duration move under it. The link to every role's permissions measures
  44 px on a touch screen.

- **Tablets and phones, third pass (lists, paper, scans).** On a tablet a list's main button is
  cut short only when the list does not fit: the device's cases show «Iniciar entrevista» and the
  double-entry differences «Mantener la primera» whole. In the cases list the personal sample
  fields that only say «hidden» are the first columns to go under 1024 px, and the time since a
  case was assigned and its deadline each take a whole line instead of «1 h · venc…». The sheet
  of feedback slips keeps its size on paper and scrolls sideways on a phone, instead of folding
  into narrow columns that split words («VENTANILL / A»); it prints as before. In the second
  round of a scanned form, a phone shows the cut-out of the scan at its own size (it scrolls
  sideways) instead of shrunk to unreadable text, and the date and length of the paper interview
  are one column, each label above its field.
- **Touch targets, second pass.** On a phone or a tablet the permission switches of the roles
  keep their shape (a 44 × 24 track, the whole row to touch) instead of turning into circles;
  tick boxes and rounds keep their size when their label takes two lines; links drawn as buttons
  («Mi dispositivo», «Abrir el resumen imprimible», the administration pills) have their text in
  the middle; «Cargar archivo de escenario» and the ↑ ↓ of the feedback designer are 44 px. The
  interview's answer options are 48 px on a tablet too. «Marcar como atendido», the changes of an
  answer, «Mis casos» and «Llamadas» of «Mi jornada», «Abrir» of the feedback links, the names in
  the interviewer metrics, the two-step link of the account menu and the legal links (about,
  privacy, terms and «No acepto») are 44 px tall to a finger.

- **Fixes from the responsive review (phones and tablets).** In the questionnaire designer, the
  phone's top bar keeps room for the questionnaire's name (about ten letters, it was cut to one
  or two): beside it only Publish (an icon) and «⋯», which holds undo, redo and the questionnaire
  language; the save state is a coloured dot, shown only while something is not saved. The
  conditions of the logic, the quotas and the fieldwork rules turn into cards when their own box
  is narrow, not only on a phone, so on a tablet a condition no longer breaks into loose rows
  with its ✕ apart. The project's list of questionnaires and the goals are cards on a phone
  (state beside the name, actions behind a «⋯» of 44 px) and keep their name and actions in view
  on a tablet. On a phone the sampling cross checks no longer stick out of their box, the web
  survey's style settings are one column, a version's date is no longer cut on its card, and the
  appearance preview no longer splits "Administration" in two.
- **Phones and tablets, second pass.** The sample import's buttons (_Upload and read_, _Test the
  import_, _Load_) and a case's _Close_ stay at the foot of their panel however long it is, and
  the case's details no longer start with an empty double line; deactivating someone has its
  buttons at the foot too. A row's «⋯» menu stays open when the screen turns and the table becomes
  cards, or back. On a tablet the actions column of a table is narrower: a long main button is
  cut with «…» (whole on hover); among the users, _Assign a role_ moves into the row's «⋯» and the
  open cases under its ⌄, so the status is in view; and a double-entry difference shows _Keep
  first_ with the other two choices in «⋯», no longer covering the second value. In the calls workspace the number and its
  kind no longer break inside a word on a phone and _Call_ is an icon there; "Press N" is no
  longer shown on touch screens, nor are the review's keys. Waiting for a role, the avatar sits
  in the top bar; the slips to print have the usual breadcrumb with the Likert's name under it.
  The results' filters and a new export are one field per line on a phone; a printed paper form
  scrolls inside itself on a phone instead of widening the page; a withdrawn survey link no
  longer scrolls a little on a tablet.

- **The questionnaire designer on phones and tablets.** On a phone the outline is no longer a
  rail of about 60 px beside a narrow editor: an "Outline · A2_AGE" button above the editor opens
  it over the whole screen, and picking an item closes it, so the editor takes the whole width.
  On a tablet (768–1024 px) the outline is a column of 240 px beside the editor (it was a rail of
  30 px). Answer options are cards with the code and the label stacked and a row of 44 px buttons
  (the page no longer scrolls sideways); each condition of the logic is a card, and nested groups
  no longer narrow it step by step. The versions, the differences between two versions and the
  preview of a translations import are cards on a phone instead of tables cut at the edge. The
  questionnaire's name in the phone's bar ends in "…" and becomes a field when tapped. The save
  conflict no longer shows a ✕ that did nothing. The keyboard hints of the options, the outline
  and the insert menu are hidden on touch screens, and their buttons are 44 px there.

- **A one-row header on phones.** Under 640 px the band with the logo and the page pills, the
  title row and the tabs no longer take about 250 px: the top is one bar of about 56 px with ☰,
  the page's title (cut short with "…"), up to two icons and the avatar. ☰ opens the navigation
  (Home, Projects and their projects, Administration and its sections) in a drawer from the left
  that keeps the keyboard focus, closes with Escape or on following a link. The breadcrumb is
  "‹ parent" and the title; the device's state on a project is an icon with a coloured dot; the
  avatar opens the account menu, which now holds sign out. On tablets (640–1024 px) the account
  is only the avatar, and the designer's undo, redo and Publish, "My device" and "New team" sit
  on the breadcrumb's line instead of a row of their own. Wider screens are unchanged.

- **The interview's question first on tablets and phones.** Under 1024 px the interview page,
  the preview's interviewer screen and the call form put the work first: the question with Back
  and Next (or the number, Call, the script and the outcomes), and below it the case details
  (sections, sample data, answers so far), or the case's data and earlier calls, folded behind
  one «▸ Datos del caso» line with a summary. On a phone the Note, Pause and «⋯» bar is fixed at
  the bottom with 44 px buttons and the page keeps room for it, Back and Next share the line,
  long question texts wrap instead of widening the page, and no keyboard hints are shown on a
  touch screen. Call outcomes are 48 px tall on a touch screen. Turning a tablet no longer hides
  or closes anything open on the interview page.
- **Dialogs and menus on phones and tablets.** On a phone every dialog and side panel takes the
  whole screen, with the title and a ✕ at the top and the actions at the bottom (the case card,
  _Share out at random_, the personal data of a case…). On a tablet a dialog is never taller
  than the window, so its buttons stay in view. Turning the device or resizing the window no
  longer closes a "⋯" menu (it moves with its button) or a dialog, and the ⓘ explanations stay
  inside the screen near its edges.
- **Lists fit a phone and a tablet (DataTable).** A new shared table shows, under 600 px, one
  card per row (name and state, two or three data, the main action as a button and the rest
  under «⋯», with 44 px targets); from 600 px a table whose first and actions columns stay in
  view while the rest scrolls, with a shadow on the side that has more, and that leaves out its
  less important columns under 1024 and 768 px (shown under the row with «⌄ More data»). The
  cases on "My device" and the organisation's teams use it; the rest of the lists follow.
- **Tabs are never cut on a phone.** In the questionnaire designer the open topic showed as
  «Fo», «Ge» or «Vi» between Settings and «Más» at 390 px: the topics and the «Distribución →»
  link shared a line too short for them. Now a topic is in the row whole or under «Más ▾», and
  «Distribución →» moves into «Más» when it does not fit (if even the open topic and «Más» do not
  fit beside Diseño / Ajustes, they get a line of their own). The second-level tabs of Cases,
  Supervision and Distribution fold into «Más» the same way instead of wrapping, the pending
  coding count stays in Coding's «Más» entry, and on touch screens second-level tabs are 44 px
  high. Desktop is unchanged.
- **The dashboard, exports, web links and Home fit a phone and a tablet.** The live dashboard's
  cards go in one column on a phone and two on a tablet, and no card widens the page any more
  (the quota table did); on a phone each quota cell is a card with its state, its bar and one
  line of figures. The list of exports, the personal links of a web outreach and the projects
  on Home use the new shared table: on a phone one card per row with its download or «⋯» in
  view. A project's fieldwork dates and last activity stay under «⌄ More data». The cross
  tables of Results keep their row labels in view while the figures scroll, and the titles of
  Results and Metrics go above their filter bar under 1024 px. On the print slips, the label of
  a preset answer goes above its list on a phone.
- **Administration and people on a phone and a tablet.** Users, the people of a project, API
  keys, webhooks (and their deliveries), the people registry and the activity log use the new
  table: on a phone a card each (for a user: name and e-mail, state, roles and open cases, with
  _Assign a role_ as a button and the rest under «⋯»), on a tablet the name and the actions stay
  in view. A deactivated user's roles are no longer struck through. In the activity log the
  details open inside the entry. **Roles and permissions** shows, under 1024 px, one role at a
  time: a _Role_ picker and its permissions as switches, by area; the matrix stays on a
  computer, now with 44 px boxes.
- **Forms, the sampling selector and the project settings on a phone and a tablet.** Forms go
  to one column under 640 px and no field leaves its card (the Microsoft sign-in ids of the
  organisation, the reason when releasing reserves, the cross-case checks). The import's column
  mapping is one card per column on a phone, with _Becomes_ at the full width instead of cut
  («Campo de m»). The sampling selector's steps fit one line: «Paso 2 de 4 · Diseño ▾» opens the
  list under 1024 px. Its choice cards are one per row on a phone and two on a tablet. Project
  settings show «Sección: … ▾» instead of the list down the side under 1024 px, so the form
  takes the whole width. The appearance preview fits a phone. Desktop is unchanged.
- **Case and field lists on phones and tablets.** The case list and _My cases_, the workload in
  _Assignment rules_, the review queue and the coding of "other" answers, the paper scans and
  the differences between two paper entries, the devices of the team and the answer changes of
  an interview now use the shared table: on a tablet _Start_ and _Continue_ are never cut at the
  edge, and on a phone each case, interview or difference is a card with its action at the
  foot (the three choices of a difference too). Ticking cases still works on the cards (44 px
  boxes), Shift+click ticks a range on a computer, and the header box ticks the 20 shown. The
  _Start an interview_ dialog no longer closes when a tablet is turned or the window resized
  across 600 px, and the value read on a paper form, when both entries are wrong, is now typed
  in a dialog of its own.

- **Filters and selection bar on phones and tablets.** Under 900 px, _Filtros_ opens a sheet
  from the bottom of the screen instead of a panel over the list: the filters one under the
  other at full width, with _Limpiar_ and _Hecho · N resultados_ fixed at its foot. Filters
  still apply as soon as they change; the chips of what is on stay in the bar. On a phone the
  search takes its own line and the filter button, the count and the tools go under it, so the
  bar no longer overflows (the interviewer metrics header included). The bar of ticked rows
  (cases) is a single line there: how many, _Acciones_ (the actions open above it) and ✕, and
  the list keeps its height free so it never covers the last row. Wide screens are unchanged.
- **Phones and tablets: a responsive base.** No page should scroll sideways at 390 or 820 px:
  grid cells and the growing parts of a row may shrink below their content, long words, ids and
  addresses break instead of widening the page, fields and pictures stay inside their card, and
  `html`/`body` clip sideways as a last safety net. On a touch screen every button, tab, menu
  item, field and select is at least 44 px tall (a box to tick, through its label), no text is
  smaller than 12 px (paper forms keep their print sizes), and keyboard hints (`kbd` and those
  marked `data-kbd-hint`, such as "Intro" and "Mayús+Intro" in the interview) are hidden when
  there is no hover; the remaining hints are marked screen by screen. The desktop is unchanged. A new browser test opens the main screens at both
  widths and names the element that sticks out when one does (`docs/ui-patterns.md`,
  "Responsive base").
- **Case deadlines with a starting point, business days and the end of the day.** Project
  settings › Operation › Assignment › _Deadline to work a case_ now chooses how cases expire:
  a period after they are **assigned** (as before: reassigning starts it again), after they are
  **added** to the project (created or imported; reassigning does not restart it), after a
  **date** of the project (optionally with a time; the same for every case), or **on a fixed
  date**. The period is in hours or days, **calendar or business days** (Monday to Friday minus a
  list of the project's **holidays**; with hours, only the hours of business days count: Friday
  18:00 + 12 business hours is Monday 06:00), and with days the deadline is at the same time of
  day or, with _Count the time of day_ off, at 23:59:59 of the last day, all in the project's
  time zone. A live example under the fields says when a case would expire. With a deadline from
  the addition or a date, **unassigned cases expire too** (the period belongs to the case). A case
  reopened by whoever runs the project (expired, closed with its questionnaire, or given a new
  round of calls) gets the same period again counted from its reopening; with a fixed date it
  keeps the date while it is ahead and has none once it has passed. Each open case keeps its
  deadline, which the list ("expires …"), the case's drawer, the _Due within 48 h_ and _Overdue_
  filters, the workload, the dashboard's risks, the device app and the hourly expiry job all
  read. API: `fieldwork.caseExpiry` in the project settings (`from`, `fromDate`, `fromTime`,
  `amount`, `unit`, `dayKind`, `holidays`, `exactTime`; validated, audited as
  `project.updated`); case rows and the case add `dueAt`, the case list and the case add
  `caseExpiry`; `caseExpiryHours`/`caseExpiryDays` are still read and sent for older clients (a
  client that sends only them replaces a newer rule), and projects that use them keep exactly
  their deadline. The `expired` case event adds `from`, `amount`, `unit` and `dueAt`.
  **Upgrade**: migration `0037_case_due_at` adds `due_at`, `due_anchor`, `due_rule` and
  `due_restart_at` to `cases` with two indexes, and fills `due_at` of the open assigned cases of
  projects that set hours or days, as they were. The worker then checks every open case's
  deadline when it starts and every hour (cases written by other means, such as SQL, get theirs
  then, or when their project's list is next read); no action is needed.
- **The organisation's look: colours and logo.** Administration › Organisation › Appearance now
  chooses, besides the default theme: a main colour from the palette or the organisation's own
  (`#rrggbb`; the whole scale of the interface is made from it, and a colour white text could
  not be read on is darkened until it can, which the form says), an accent colour (the open page
  in the side panel), the side panel's background and text (refused when the text would not reach
  4.5:1), the corners, and the **organisation's logo** (PNG, JPEG or WebP up to 512 KB, recognised
  by its bytes, with a required description; SVG is refused, as it can carry scripts), with a
  live preview. A new setting, **WanSurvey logo**, puts the organisation's logo at the top of the
  side panel and WanSurvey small at its foot ("Sub-logo"), or keeps WanSurvey at the top with the
  organisation's logo beside it ("Main"). In single-tenant mode the default is Sub-logo (without a
  logo, the organisation's name is the main one) and the sign-in pages show the organisation's
  logo and colours; with several organisations the default is Main and the sign-in page keeps
  WanSurvey's. Everyone keeps their own theme choice. API: `PATCH /tenant` takes the new theme
  keys in `branding.theme` (`primary`, `accentColor`, `sidebar`, `radius`, `appLogo`; refused
  with `THEME_CONTRAST` when text would not read) and `logoAlt`; `PUT`/`DELETE /tenant/logo`
  (`tenant.manage`, audited as `tenant.updated`) and `GET /tenant/logo` (every member);
  `GET /auth/me` adds `orgLogo`; `GET /public/org-look` (single-tenant only) gives the colours
  and the logo before signing in. **Upgrade**: migration `0036_tenant_logo` adds the logo
  (`tenant_logos`, and `logo_alt`, `logo_updated_at` on `tenants`); nothing changes until an
  organisation chooses.
- **Regional format of the organisation**: Administration › Organisation › Regional format
  chooses how dates, times and numbers are written (a BCP 47 locale such as es-PE, es-ES, en-US
  or en-GB: decimal and thousands separators, day before or after the month, 24 or 12 hours),
  with a preview. It applies to every date and number of the app, to dates piped into the
  respondent's form and the paper form's decimal mark, and to readable exports (CSV and Excel
  with labels: moments in the project's time zone, the locale's decimal mark, `;` between the
  fields where that mark is a comma, Excel dates shown the locale's way); files with codes,
  SPSS, Stata and SQL do not change. The interface language stays each person's (dates with
  month names keep its words). By default nothing changes: with no format chosen, dates and
  numbers follow the language as before. The API gives `formatLocale` on `GET /tenant`, takes
  it on `PATCH /tenant` (`tenant.manage`; `null` goes back to the language) and gives it to
  everyone of the organisation in `GET /auth/me` and to respondents with their link.
  **Upgrade**: migration `0034_format_locale.sql` adds `tenants.format_locale` (nullable).
- **Closing a project stops fieldwork and withdraws field access.** Once a project is closed (or
  archived) no interview is started or sent any more, face to face, by telephone or on paper,
  not even by an administrator; cases are neither assigned nor taken; web links show a
  "this survey has closed" page and no invitation or reminder goes out. Interviewers,
  supervisors, reviewers (and customised roles with a fieldwork permission) stop seeing the
  project; whoever runs it, administrators and client viewers keep it for analysis and exports.
  Roles are not deleted: reopening the project gives the access back with cases and assignments
  as they were. The checklist before closing says all this, and how many people lose access and
  how many cases are still on devices. **Upgrade**: migration `0035_project_closed_at.sql` adds
  `projects.closed_at` (projects already closed take the date of their last closing in the
  activity log).
- **Devices clear a closed project.** When a device syncs (on "My device", or when the app is
  opened) and its project is closed, it first
  sends everything waiting, then gives the cases back and removes the project's cases, answers
  and questionnaires from the device. Interviews started before the close are still received
  after it; anything the server no longer takes (started after the close) is never removed: it
  stays on the device and "My device" says so, so the project can be reopened to receive it.
- **Reopening is for whoever runs the project.** "Reopen with N new attempts", reopening an
  expired case and reopening an approved interview (now "Reopen the review") need the project's
  management permission (`projects.update`), in the API and in the interface; supervisors no
  longer see these buttons.
- The designer names the questionnaire once: the breadcrumb ends in its name, edited in place as the page's title, and the toolbar under it keeps only the language, save state, undo, redo and publish. With nothing chosen in the outline the editor says "Choose an item in the outline to edit it."; "Add a section to start." is left for an empty questionnaire. The questionnaire preview has a breadcrumb back to Home, and its scenario-name field no longer cuts its placeholder short on a phone. The feedback links (one per face, the e-mail code, the iframe and the printed QR) add `r=`, `embed=1` and fixed answers to a query the link already has instead of starting a second `?`.
- The option cards of the sampling plan show their description on one line (all of it in the ⓘ), the personal-columns note of an import folds to one line, and a page title keeps its ⓘ close so its buttons fit on the account row.
- **Review queue**: a search by case id (the API's queue takes `q`, part of the case id), and the
  Status filter moves into the Filters panel with the others, with a chip while it is not
  "Waiting for review". A link from Metrics still opens the queue on its interviewer.
- **Tabs on a phone**: the project tabs that do not fit go under "More" on a phone too, instead
  of a row that cut its last tab at the edge (also the administration's section pills).
- **Status messages follow the language**: "Settings saved.", "11 personal links made.", "The
  case is yours now." and the other messages of cases, web survey, analysis, review, calls,
  device and interview are written out when shown, so changing the language changes them too
  (they stayed in the language they were made in).
- Smaller: the auto-provision checkbox of Microsoft sign-in and the two-step count on the
  administration home keep their fine print behind an ⓘ; the dashboard's "Working now" card is
  as tall as its list; the suggested retention periods wrap together.

### Added

- **Single-tenant mode** (`SINGLE_TENANT=true`, a deployment setting; default off, nothing
  changes without it): an installation for one organisation hides and refuses what exists only
  because there may be several. The API answers 404 (`SINGLE_TENANT`) to the list of the person's
  organisations and to switching; sign-in, the Microsoft start and `/auth/me` always use the one
  organisation (the e-mail is no longer asked first to find it). The web app reads the mode from
  `GET /auth/methods` and `GET /auth/me` (`singleTenant`) and leaves out the account menu's
  organisation picker, the waiting page's other organisations and the Organisation page's "Whole
  installation" block (its analysis refresh joins the organisation's cards). A new installation serves its first organisation once it is made
  (`INITIAL_ADMIN_USER`; `db:seed` makes `demo` alone). See
  [`docs/single-tenant.md`](docs/single-tenant.md). **Upgrade**: nothing to do; the new settings
  are in the App Service templates and `.env.example`.
  - **A database with several organisations** no longer stops the start: the API and the worker
    serve one, named by `SINGLE_TENANT_ORG` (slug or id; one the database lacks stops the start),
    else the oldest by creation, with a warning in the start log. Every other organisation is
    closed while the mode is on: its people cannot sign in (password or Microsoft, the callback
    included; no lock notice or reset e-mail), its sessions and API keys answer 401, its
    web-survey (personal and open), feedback and share links answer as unknown links (404), mail
    provider events and SMS replies for it are ignored (except an opt-out, which is still put on
    its suppression list), and the worker sends none of its e-mail or
    SMS waves and reminders, webhooks or web notifications and runs none of its scheduled or queued
    jobs (expiry, figures), except its retention, which keeps running so that no personal data outlives the period it chose. Its data is otherwise kept untouched; nothing is stored
    about the closure, so without `SINGLE_TENANT` everything opens again with nothing done by hand,
    the waiting mail and jobs included.
- **Less scrolling on lists and project pages** (first part): shared building blocks for every
  screen, described in [`docs/ui-patterns.md`](docs/ui-patterns.md): a filter bar (the search in
  view, the other filters in a panel that floats over the list behind a "Filters · N" button,
  chips for the filters that are on), a bar of actions on the ticked rows fixed at the bottom
  while rows are ticked, a side panel for create forms, and a "⋯" menu for secondary actions.
  - **Compact header**: the page title, or on a project the breadcrumb with the project name in
    bold, shares the top row with the account menu instead of taking two rows of its own. The
    project's tabs fit on one line: People and Project settings (and tabs that do not fit) are
    under "More ▾", and the open tab always shows in the row.
  - **Case list**: the figures are a strip of pills (their definition in the tooltip; they
    still filter); Status, Assigned to, Team and the quick filters are behind "Filters"; "⚙
    Rules" and "⋯ More" (names of the sample variables, in a side panel; assign every free case
    by the rules; share out the free cases) sit on the right; assigning, unassigning and
    withdrawing the ticked cases is in a bar at the bottom; each case takes one line; the note on
    hidden personal data is a footnote under the table.
  - **Questionnaire designer**: the breadcrumb, with the questionnaire's name as the title, is
    on the top row beside the account; the name, language, save state, Undo, Redo and Publish
    are one row; Design / Settings, the open one's topics (those that do not fit under "More
    ▾") and a small "Distribution →" link are another, so the editor starts near the top. The
    outline's keyboard shortcuts fold behind "ⓘ Keyboard shortcuts", the routing map's help is
    an ⓘ, a version's "Download JSON" and "Retire" are in its "⋯", and an option's Exclusive,
    Other (specify) and Fixed position are a line of three named toggles instead of three
    stacked checkboxes.
  - **Questionnaires tab**: the modes are one line ("CATI · CAPI · CAWI · PAPI"), the table no
    longer overflows (headers on one line, a questionnaire's successor under its state, the
    actions a "⋯"), and "+ New questionnaire" opens the create form in a side panel instead of
    a form always open under the list.
  - **Preview and printed slips**: the preview's questionnaire and its checks fold into one line
    with the counts, and mode, language, date and full quotas are one slim bar, with "as the
    interviewer sees it" beside the tabs, so the interview starts near the top. The slips page
    puts "← Back" and its title on the top row and its controls in one bar.
  - **Fieldwork screens**: the interview, the review of an interview, My device and the print
    page put their breadcrumb, with the case (or the page) as the title, on the top row beside
    the account; the interview's timers, language and "Saved" are one slim line instead of a
    card, so the question starts near the top. On a paper form, the date and duration written
    on it are one line and the cut-out of a scanned form sits right above its question.
  - **Breadcrumbs keep the page's name whole**: the last step (e.g. "Case HH0031") is not cut
    short any more; the steps before it are cut first, then folded from "Projects" into one "…"
    whose tooltip names them, and the respondent's name beside the case is cut only after that.
    Under 1024 px the interview shows "‹ Case HH0031" (as on a phone), and "Saved on this
    device" stays on the line of the timers. **Print forms** looks like Print slips: "← Back",
    the title and a one-line subtitle on the account's row, "Print" in a bar under it.
  - **Tables that fit**: the case list scrolls sideways with a shade on the edge that has more
    and the case id kept in view; an export's options are one line (the questionnaire and
    "+N", all of them in the tooltip and for screen readers); the Users table fits at 1280 px
    without scrolling; the dashboard's Quotas card explains its target behind an ⓘ.
  - **Calls**: "My callbacks" is folded into a floating "Callbacks (n)" button (amber when some
    are due) that opens the list over the calls; the script and the outcomes get the whole
    width. It can still be kept open as a column. The keyboard keys are a footnote.
  - **My cases** (interviewer): the quality signals and the interviews returned to fix are each
    one compact line. **Home**: the day's figures are pills on the title's line, not tall tiles.
  - **My device**: a slimmer sync bar; "Give back" is in each case's "⋯"; the cases to download
    come 20 at a time ("Show 20 more"). **Scanned forms**: the upload opens in a side panel and
    the batches come first (10 at a time, the forms of a batch 20 at a time).
  - **Review queue**: Status stays in view beside the title; flag, mode, result, interviewer,
    "highest risk first" and "only the random sample" are behind "Filters", with a chip for each
    one that is on. The interviewer pills are one line that scrolls sideways; the queue shows 20
    interviews at a time ("Show 20 more (25 left)"). The coding of "other" answers has its own
    tab under Supervision, with the number of texts still without a code ("“Other” coding ·
    23"); links can open it with `?tab=coding`.
  - **Review of an interview**: the breadcrumb is the page title (the review and the case in
    bold) on the top row; the interview's details and the actions are one slim line, with the
    A/R keys beside the buttons.
  - **Metrics**: the period, mode and team are behind "Filters" with chips; the column names fit
    in two lines and each interviewer in one; the goals come after the table, and the note on
    ▲ ▼ is a footnote.
  - **Results**: the questionnaire, mode, dates, "only where" and "approved only" are behind
    "Filters" with chips, beside the count of interviews; the links for clients open in a side
    panel from "⋯ More".
  - **Exports**: the list comes first; "+ New export" opens the form in a side panel that closes
    on exporting. Each file has a download button with its kind ("⬇ CSV", "⬇ SAV", "⬇ ZIP")
    and a "⋯" menu (export again, copy the download link); the options are short tags (the
    defaults, such as all completes, are left out), and the date it is kept until and the number
    of downloads are one small line.
  - **Project overview**: the goals are in the dashboard's goals card (with "Set goals in the
    project settings" when there are none) instead of a second table at the bottom; the quota
    note is a footnote of the quota table.
  - **Web survey and outreach**: "+ New outreach" opens its form in a side panel instead of a
    form block always open under the outreach. The personal links of an outreach show 20 at a
    time ("Show 20 more"), each on one line; Show, Copy, Change the expiry date (still editable,
    one link at a time) and Revoke are in each link's "⋯". The link builder and the parameters
    for every link wait behind "Link parameters", here and under the open link.
  - **Designer**: the item's comments open in a side panel from "Comments (n)" in the editor's
    header, instead of a block under the editor. Long grey help under a field shows as one line
    with an (i) that unfolds it; short help stays as it was. The project's list of
    questionnaires keeps each one on a line.
  - **Sampling selector**: "Import sample" (and "Add units to the sample") opens the import in
    a wide side panel. The long explanations of the selector are one line with an (i).
  - **Assignment rules**: the workload table keeps each person on a line; "Move someone's
    cases" and "+ Add rule" open their forms on request.
  - **Project settings** (and their web, look, contact, exit reasons and cleaning parts, and
    the paper forms): long explanations are one line with an (i) that unfolds them.
  - **People of the project**: "+ Add a user" (and changing a role) opens a side panel; each
    person takes one line, with Change role and Remove in the row's "⋯"; the introduction is one
    line with an (i).
  - **Administration and users**: each page's introduction is behind an ⓘ beside its title.
    **Users**: search, then Status, Two-step sign-in, Role and Project behind "Filters" with
    chips; "Invite a user" opens a side panel; one line per role (two in view, "+n" for the
    rest) and the row's actions under "⋯". **Activity log**: the quick filters, action, person,
    project, case and dates behind "Filters" with chips, the CSV download beside them, one line
    per entry, and the list grows by 20. **Roles and permissions**: the permissions are grouped
    by area in rows that fold (folded, each role's count in the area; "Unfold every area"), the
    row of role names and the permission names stay in view while the matrix scrolls, and Save
    is above it. **Teams**, **API keys**, **Webhooks** and **People registry**: the create forms
    (and the registry's look-up and file loads) open in side panels; teams and webhooks are dense
    tables, scopes and events short labels, secondary actions under "⋯"; the no-contact list goes
    by pages of 20. **Project people**: adding or changing a role in a side panel, the row's
    actions under "⋯". **Organisation**: the cards pack in two columns and their long help is
    behind ⓘ. The administration overview is more compact.
  - At 200 % zoom (640 px) Users and Roles and permissions no longer scroll the page sideways
    (their tables scroll in their own box); `e2e/hardening.spec.ts` now checks them.
  - **Cases, sampling and project settings (audit fixes)**: when the bar of actions on the
    ticked cases comes up over the end of the list, the page moves up so the pagination shows
    above it, and its person picker is no longer cut short. The case list's headings stay on one
    line ("Assigned for", with "Time since assignment" in its title) and a finished case's review reads
    "Complete · approved" (the word "Review" in its title and for screen readers). With more
    than three questionnaires, the cases' questionnaire picker is a drop-down list instead of
    pills that wrap. The sample import's column mapping fits the side panel (the type under the
    field name). In Assignment rules, the workload's person column stays in view while the
    figures scroll, with their teams under the name. Project settings lay out their blocks in two
    independent columns (no gaps beside a taller block), and "Exclude people under this age"
    sits beside its box. **Goals**: the explanation is behind an ⓘ, each goal is one line (the
    progress as "0/20" with a bar; the current window and the count due by today in its title),
    the questionnaire column shows only when a goal counts a single questionnaire, and Remove is
    a ✕. A centred dialog's buttons (`Dialog`'s `footer`) stay at its bottom while the body
    scrolls: the user's roles dialog uses it, so Cancel and Save roles are always in view.
  - **Designer and preview (second audit)**: with the outline pinned, the breadcrumb and the
    toolbar (name, save state, undo, redo, Publish) span the page's whole width above the
    outline and the editor, as on Settings: the outline is a sticky column under them instead of
    a pane over the whole height. A long questionnaire name ends in "…" (whole on pointing);
    short of room, the breadcrumb's earlier steps fold to "…" before its last one, and the save
    state becomes a sign that keeps its words as its name. "Save to library…" moved to the
    item's "⋯" menu, so the editor's header shows the question type and code in full. In the
    preview below 768 px, the questionnaire line and the mode, language, date, quotas, JSON and
    restart controls fold behind "Set up the test ▸" (with the mode, language and checks in the
    line), so the question is on the first screen; the phone frame is as tall as its content.
  - **Create forms in side panels and long lists in blocks (third audit)**: "+ New project"
    beside the page title opens the new project's form (name, code, modes) in a side panel with
    Cancel and Create project at its foot, instead of a block above the list. In Settings →
    Goals, "+ Add goal" beside the title opens the goal's form in a side panel. The assignment
    rules open in a side panel instead of a centred dialog, and "+ Add rule" opens the rule's form
    in a second panel over it (Escape closes that form only). The case list, My cases and the
    pool come in blocks of 20 with "Show 20 more (N left)" under them (the server's pages of 20,
    added one under the other) instead of pages of 25; the count under the list reads "20 of 31
    cases", ticking and the bar of ticked cases work across the blocks shown, and a new filter
    starts again from the first block. In the questionnaires table, a closed questionnaire's state keeps
    one line and "→ continues in …" a second one, cut with "…" (whole in its title). Settings → Project status
    and the logo description of Logo and style keep their help to one line behind an ⓘ that
    unfolds it.

- **Case list for field supervision**: quick filters "Due within 48 h", "Overdue" (by the case
  deadline) and "Not tried yet", a team filter, the review state of finished cases, and the
  workload table with overdue cases, callbacks due, today's completes and last contact. An
  interviewer's "Start"/"Continue" opens the interview from the list, their weekly goal shows
  beside their figures, and on a phone each case is a card. The case panel keeps its code, status
  and main actions in view; a case closed after its last call attempt shows the attempts against
  the limit and can be reopened with a new round (`POST /projects/:id/cases/:caseId/reopen-attempts`,
  recorded in its history and the audit log).
- **Supervision shortcuts and filters**: in Metrics, an interviewer's name opens the review queue
  on their interviews (`?tab=review&interviewer=…`; the queue also takes `?result=`), the project
  page follows such links without a reload, a team filter ranks one crew or shift at a time
  (`teamId` on `GET /projects/:id/metrics/interviewers`, which now lists the teams), and "Project
  settings → Goals" is a link. The review screen has a full breadcrumb (Projects / project /
  Supervision / case).
- **Crosstab in Excel** next to the CSV download, with the same cells and filters; a CSV export
  can carry its codebook (variables and values as CSV) in a ZIP (`codebook: true`).
- **Home portfolio**: fieldwork dates and the last interview activity of each project.
- **Retention on the project overview**: the personal data period and what happens when it ends,
  or a warning when there is none, with tonight's count for who configures the project.
- **Interview, calls and devices (expert panel, second round)**: on a phone's touch screen, Back
  and Next stay at the bottom under the thumb, for interviewers and web respondents; the interview
  screen has a breadcrumb (Projects / project / My cases / case); the card shown when an interview
  is taken up again repeats the interviewer's last note; the end message names the disposition
  ("refusal") instead of its code. The Phone calls workspace shows the caller's goal and pace and,
  while no case is open, what "Next case" would bring (a read-only preview, `GET
/projects/:id/cati/peek`). The live dashboard lists, for supervisors, the cases each interviewer
  holds on a device and when it last synchronised (`GET /projects/:id/capi/devices`). The date
  and duration written on a paper form are checked on the server too (`PAPER_META_INVALID`).
  **Upgrade**: migration `0031_device_syncs.sql` adds the `device_syncs` table.
- **Administration, users and activity log**: "See their activity" in each user's actions opens
  the activity log on that person; Users filters by two-step sign-in, and the counts of the
  administration overview open Users with their filter on; the account menu offers to turn on
  two-step verification to whoever has not; administrators see the webhooks and their deliveries,
  read only; inviting or changing the roles of someone of the client organisation asks a reason
  on Users too, as on the project's people page; share-outs and lists of cases handed to someone
  record whose cases they were; the roles dialog has short labels with the role's description
  under the row; an unknown address shows a translated page with a link home. **Upgrade**:
  migration `0032` adds indexed columns to the activity log for its project and case filters.

- **Personal web links expire and can be revoked** (migration `0033_cawi_link_expiry`): an
  outreach can give its links an end date, each link can get its own, and "Revoke" withdraws one
  (both logged). An expired or revoked link tells the respondent so and is no longer sent or
  reminded of. The designer's checks, the editor and the API also gained: options and grid rows
  without a label marked beside their field, the selected item's checks listed above its fields,
  a quota target above its maximum refused, personal data shown or asked before the information
  notice warned about, and a web survey style with unreadable colours refused by the API too
  (`THEME_CONTRAST`). The questionnaire's Distribution tab became a link to the project's one; the
  item inspector's parts are a segmented control; the routing map says "skips to the end of the
  questionnaire"; the mode comparison preview uses the preview's seed.
- **Rotation and randomisation of a section's or block's items**: in the editor, "Order of the
  items" shuffles or rotates them per interview (seeded by the interview, so every device and the
  server see the same order); items can be kept in place in the definition (`itemOrder.fixed`), and an optional
  variable records the order shown and is exported with the data. "Check the logic" reports items
  that read, or skip into, a sibling whose place changes.
- **Method warnings in "Check the logic"**: a case or respondent insertion with no fallback text
  (`| default:"…"`), a shuffled ordered scale, "Don't know" offered for a consent or a contact
  detail, a sensitive required question web respondents cannot decline, a grid of more than 7
  rows, an "Other" option that does not ask to specify, and a Yes/No question that asks two things.

- **Sampling selector: a step index and the checks always in view.** A bar fixed at the top links to
  the four layers and says how many problems block the selection and how many warnings there are. The
  plan now warns when the expected response is above 80 % or there are no reserves (except in a census).
  The (i) help buttons are 24 px targets, and their bubble closes with Escape and stays open under the
  pointer.
- **Importing cases suggests more personal columns**: dates of birth, document and tax numbers and
  postcodes, besides names and contacts; the mapping step explains what "Personal" does and that exact
  age, city or region can also identify someone.
- **Sharing out at random starts with the interviewers only**: owners and administrators (who may hold
  cases) are listed apart under "Other roles", with their role, and not chosen unless ticked. A **team**
  of the organisation can be chosen as the people to share among; each person who can work cases now
  carries their teams (`GET /projects/:id/assignees`), also shown in the workload.
- **Moving someone's cases** (when they fall ill or leave): the workload in the assignment rules moves
  every case a person holds and has not started to another person in one step
  (`POST /projects/:id/cases/assign` with `fromUserId`); interviews already started stay with them.
- **Calls workspace (CATI) clearer and quicker**: outcomes grouped (reached, not reached, call again,
  closes the case) with 0 as the key of the tenth, "Do not contact again"; the callback time confirmed
  in words ("Thursday 26 November, 20:24, respondent's time (in 1 hour)"); unset calling hours read as
  "no restriction" instead of "00:00–00:00"; a separate 44 px "Call" button beside each number, with
  common labels translated; case data above the outcomes, with the sample fields' labels; the save
  button says what is missing; and, with no case open, the caller's day so far (calls, contacts,
  completes, time on the phone; `GET /projects/:id/cati/shift`).
- **Questionnaire designer, after the expert panel**: one toolbar on every tab (name, then language,
  save state, undo, redo and publish as one group), kept at the top while scrolling; the outline's add
  buttons wrap instead of being cut. The Logic tab no longer says "Always (no condition)" twice, folds the
  option filter, case data and link parameter into "Add …" buttons until used, and warns in plain view
  that answers to skipped items are deleted. Under Don't know / Refused the editor says in which of the
  questionnaire's modes they are really offered, and Settings › Special answers chooses those modes
  (CATI, CAPI, PAPI). The red → amber → green scale palette is marked for service ratings, with a
  warning about mode effects and colour blindness. While translating, the default language's text and
  option labels are shown read-only beside each field. The library refuses an item with errors or
  unlabelled options. A new questionnaire starts with no mode ticked (unless the project has one), and
  ticking several warns that it is a mixed-mode design.
- **Administration: an overview, blocks and a two-step policy.** `/admin` now opens on an overview of
  what needs attention (people waiting for a role, invitations not accepted, people who must use two-step
  verification and have not, API keys ending within 15 days) and the sections in three blocks (People and
  access, Organisation, Security and integrations), as the side menu now lists them. Organisation gains
  **Sign-in security**: besides owners and administrators, which roles must turn on two-step
  verification (asked at their next sign-in). The analysis-model refresh moves under a **Whole
  installation** heading. Project managers and supervisors no longer see Users and Teams in the menu
  (the pages stay open to them, read only). Roles and permissions marks sensitive permissions, counts
  unsaved changes and confirms what is given and taken away, and to how many people, before saving; the
  matrix cells are bigger targets. Administrators see the API keys read only; revoking one asks in a
  dialog. The installation wizard has short labels with help underneath and says plainly that the schema
  is final.
- **The activity log reads in words and answers data questions**: each action has a name in Spanish and
  English (the code stays beside it); "View details" opens each entry's details as lines (a role change as
  the permissions added and removed, other changes as before → after), with the full record as JSON below;
  quick filters for data corrections, review decisions, exports and downloads, views of personal data, case
  assignment, roles, deletions and sign-ins; filters by project and by case (its code or id); pages of 50
  with no cap (the API takes `beforeAt`/`beforeId`, `actions`, `projectId` and `caseRef`), and the export
  takes the same filters. Corrections and review decisions now record their project and case; earlier ones
  are found by the other filters but not by project or case.
- **Users page: open cases, filters and a safer deactivation.** A column shows each user's open cases
  and how many are on a device; the list filters by role and project; a user waiting for a role has an
  "Assign a role" button. Deactivating opens a dialog that lists their open cases per project (with
  those on a device and since when) and links to each project's cases; the message after it offers to
  reactivate, and the roles of a deactivated user show as without effect. The roles editor warns when a
  row adds nothing that another row already gives, and links to Roles and permissions. The invitation
  opens in a dialog, removing someone from a project asks in a dialog instead of the browser's, and the
  staff are called "users" on the Users page and in the project's list of users (not "people", which
  the registry of respondents uses).
- **Home by role**: administrators see who is waiting for a role, invitations not accepted and active
  people without two-step verification; project managers, supervisors and clients see each project's
  completes against the target, team pace, unassigned cases, callbacks due, interviews to review (with
  those flagged too fast) and who is working now; interviewers see their day: interviews returned to
  them, callbacks due with a button to call each one, cases to do and their goal for today. The
  questionnaire preview is a secondary link, for those who design questionnaires. New `GET /home`.

- **My device shows the sync state at a glance**: a status card (connection, interviews to send as a
  large number, last sync, a warning after 24 hours without syncing, why "Sync now" is unavailable
  offline), the deadline and priority of each downloaded case, and a personal-data notice. Beside the
  project title, "My device" is a plain link with a separate indicator ("Online · 0 to send · 3 cases on
  this device"). Signing out says what stays on the device: unsent interviews are kept (never removed),
  and downloaded cases can be given back and removed.
- **Privacy of project people, web links and retention**: giving someone of the client organisation a
  project role that opens interviews, recordings or personal data shows what they will see and asks why
  (the project people endpoint requires `reason`, kept in the activity log); personal web links are cut
  short on screen, shown or copied one at a time, and opening the list and downloading it are logged
  (`cawi.links_viewed`, `cawi.links_downloaded`); the retention setting offers 90/180/365 days and says how
  many cases the next nightly run would anonymise; the help of "show interviewers personal data" says what
  turning it off masks (tablets, telephone console); a confidentiality reminder next to shown case data and
  the calling console's sample; the Organisation page says who answers for the data and where it is kept; the
  respondent's "Privacy policy" footer follows the survey's language.
- **Web survey accessibility**: the project logo can carry a description that screen readers read
  (Logo and style); e-mail and phone questions let the respondent's browser fill them in (only on
  the web survey); a page that opens with a text starts there, not at the first answer; the
  privacy footer speaks the survey's language; Logo and style refuses to save while any shade made
  from the main colour is unreadable (the API does not check it yet); respondents no longer see a
  focus box around a text item; phones show no keyboard hints and the buttons wrap instead of
  overflowing. `docs/accessibility.md` has a manual plan for
  NVDA, VoiceOver and 200 % zoom.

- **Interviewer screen easier to read and to take up again**: sample data and answers show readable
  names with the code in small print (a coded sample column shows its question's label, e.g. "South (2)");
  prefilled answers not yet asked are listed apart as sample data to confirm; the section is marked current
  on its opening text too; don't know and refused carry "Do not read"; one end card with a summary, submit
  and going back; a card on resuming says where the interview stopped and how long ago. On tablets and
  phones the case details start hidden and the actions stay at the bottom of the screen. The demo household
  survey no longer tells the interviewer to record sex without asking.
- **Review by interviewer, by result, and double entry as one item**: the review queue counts each
  interviewer's interviews and those with quality flags (click to see only theirs), filters by result
  (complete, screened out, refusal…), and shows a paper form keyed twice once, as its first entry with
  the differences still open; that entry cannot be approved until they are resolved (`ENTRIES_DIFFER`).
  The review screen marks questions with confirmed warnings and can show only the questions with
  warnings, notes, comments or changes. "Returned to me" lists the commented questions, the interview
  offers "Go to" each one, and interviewers see their own quality signals (approved, returned, rejected,
  flags, median length beside the team's; `GET /projects/:id/review/mine`).
- **The case list's figures match the dashboard and explain themselves**: one card per state (New,
  Assigned, In progress, Finalised, Withdrawn) with a one-line definition, adding up to the total shown
  beside them; a click filters the list. Interviewers instead see their own work (to do, callbacks and
  appointments due, returned to them, finalised) and their list is ordered by what to do first, with a
  Start or Continue button per row, the final result of finalised cases and their callback time.
  "Time since assignment" is no longer shown for closed cases, hidden personal values show a padlock and the word
  "hidden", sample variables can be given readable names, the case detail separates its sections and
  shows the withdraw and misidentified actions in red, and interviewers are no longer offered draft
  questionnaires.
- **Project life cycle, fieldwork plan, pace and risks**: Settings → Project status moves a project
  between draft, active, closed and archived (each change in the audit log) and lists what is still
  open before closing it: open cases, interviews to submit or review, the final export, client links
  and people with access. Settings → Fieldwork takes the planned start and end of fieldwork; the
  dashboard then shows the completes due by today, those needed per day (also as a line over
  completes per day), the current pace and the estimated end. Quota cells take an optional target
  besides their maximum, and the dashboard shows target, %, missing and state (behind, nearly full,
  full…), riskiest first. Supervisors and project managers also see the goals' state and a Risks card
  (interviewers with repeated quality flags awaiting review, quota cells behind the pace, cases
  reaching their deadline within 48 hours).
- **Analysis, metrics and exports reviewed**:
  - Results and the summary warn when the figures include interviews not approved yet, with a button
    to keep approved interviews only. A client link can be fixed to approved interviews (migration
    `0030`), and the summary adds a fieldwork progress section (cases, final outcomes, quotas, days).
  - The topline groups open answers written alike, marks computed variables and counts don't know /
    refused and missing values for numbers.
  - The crosstab offers column, row or total percentages, its base, flags bases under 30, adds a
    chi-square test and downloads as CSV.
  - Wide tables scroll from the keyboard and show a shade while columns are hidden (`TableScroll`).
    Metric outliers say in words what they mean and whether they call for a review.
  - The list of exports shows each export's options, how long its file stays available and who
    downloaded it, with an "Export again" button. Personal answers can be left out, and the app leaves
    them out by default.

- **Project navigation** (expert panel): an **Overview** tab (live progress, quotas and goals) where a
  manager lands once a questionnaire is out; a **Distribution** tab with the web surveys and paper forms
  of every questionnaire, out of the questionnaire editor (`?tab=web|paper&q=` land there); the review
  queue and the interviewers' metrics together under **Supervision** (Results keeps the summary);
  **Project settings** with its topics in groups down the side (Operation, Modes, Brand and privacy),
  "Fieldwork" renamed **Goals** and the questionnaire's tab called "Ajustes del cuestionario" in Spanish;
  an open case in the address (`?case=`); a three-level breadcrumb on the project and device pages;
  "My device" first beside the tabs. Interviewers and clerks no longer get the Questionnaires tab (paper
  forms are their own tab) and their case filter lists only published questionnaires.
- **Double entry with context**: each difference shows which clerk keyed each value; when both are
  wrong the supervisor types the value read on the form (checked like a reviewer's correction), with an
  optional reason kept in the audit log
  (`choice: "other"`); and a summary gives the forms compared, the share without differences, the values
  not kept per clerk and the questions with most differences (`GET papi/agreement`). The paper form's
  date and duration are checked (not after today; 1 to 600 whole minutes), and the second round of a
  scanned form says which of the questions left it is on. Printed forms name the outcome ("rechazo",
  not `REFUSAL`) and say "pase al final"; the routing map reads "salta a la siguiente fila del roster".
  The upload message of scanned forms follows the interface language.
- **The environment-variable templates say what is required**: each `<…>` placeholder starts with
  `REQUIRED`, `OPTIONAL` or `CONDITIONAL` and, for the last, says when it is required. A placeholder left
  as it is counts as not set when it is optional or conditional, and stops the application, naming it, when
  it is required.
- **Error reporting to Azure Application Insights** (`APPLICATIONINSIGHTS_CONNECTION_STRING`, replacing
  the `SENTRY_DSN` that never did anything): an error nobody handled, a request that ended in 5xx and a job
  that failed for good are sent to Application Insights, with e-mail addresses, numbers, passwords,
  tokens, query strings and database-quoted values removed first, and no bodies, headers, cookies or
  client addresses. At most 30 exceptions a minute; off when the setting is empty. The privacy policy and
  About say so when it is on. See `docs/operations.md`.
- **The generated SQL scripts are divided in commented sections**: a heading for each kind of object
  (tables, foreign keys, indexes, functions and views, procedures, triggers, row-level security, initial
  data, permissions) and a comment before each one, so each table's creation can be found and read apart.
- **The installation scripts no longer carry the migrations.** A new installation takes a **baseline**
  (`apps/api/mssql/baseline.sql`, regenerated at each release with `db:baseline`): the structure the
  migrations leave, as plain `CREATE` statements. The wizard and `db:script` give (1) the structure, (2)
  the users and permissions, and (3) a separate migrations script **only if** some migration is newer than
  the baseline (none today). The application's own migration also takes the baseline on a new database. A
  test compares a database made from the baseline with one made by replaying the migrations.
- **Accessibility checks for dialogs and side panels**: every dialog that opens in a browser test is
  checked with axe while open (an automatic fixture), the dialogs no other flow opens and the
  side panels and menus in each state have tests of their own (`docs/accessibility.md`).
- **About, Privacy and Terms follow the institution's common schema** (`docs/info-pages.md`): shared
  types in `@wansurvey/schema`; About in a fixed order (`what`, `who`, `version`, `rights` if there is an
  author or holder, `access`, `contact`, `documents`, and `technical` for people with a session); only
  the services that are on are claimed; no changelog or accessibility claim in the public text; a
  language selector and a Back link; inside the application's frame for people who work in it. New
  `GET /api/v1/system/technical` (session only) and the setting `BUILD_ID`.
- **Author and holder on the About page**: an "Authorship and ownership" section, separate from the
  organisation that runs the installation. The author (Juan Francisco Medina) is fixed in the project, with no setting; `APP_HOLDER` (optional) adds the holder of the rights.
- **The installation wizard follows the installation through its steps.** Besides running without
  `DATABASE_URL`, it now runs when `DATABASE_URL` is set but the database is not ready (and there is no
  `DATABASE_ADMIN_URL`): it shows which step is pending (server, sign-in of the application's user,
  tables and permissions), checks again by itself, and starts the application without a restart when
  everything is ready. With `DATABASE_ADMIN_URL`, if the migrations fail at start (server unreachable,
  owner refused, a failed migration) the wizard runs and retries them every 10 seconds instead of the
  process stopping. The worker waits for the installation instead of failing.
- **Installation wizard** (`/setup`): while `DATABASE_URL` is not set the API runs only a wizard instead
  of failing. It asks for the SQL Server address, database, schema and the user names (never a
  password) and gives two copy-and-paste SQL scripts, (1) the tables and (2) the users and permissions,
  plus the settings for the environment. `db:script --part tables|users` makes the same two files.
- **`db:script`: one `.sql` file with the schema, users, tables, security and grants**, with your names in
  it, for a DBA who wants to read and run it with `sqlcmd` (`--users-by-dba` for users made beforehand,
  `--from` for an upgrade). One transaction; passwords are `sqlcmd` variables. See `infra/sql/02-migrate.md`.
- **`DATABASE_MANAGE_USERS=false`: the DBA makes the SQL users** (contained or from logins) and the
  migrations only make the schema and the tables and grant the permissions to them: no user,
  password, containment or server setting is created or changed. They stop with a clear message if a
  user is missing or its default schema is not `DATABASE_SCHEMA`. Described in `infra/sql/02-migrate.md`.
- **`01-existing-database.sql`** for a database that already exists: it creates nothing, turns on
  contained users if they are off, and leaves or changes the owner of the database as you say. The
  migrations no longer ask the owner for server permission when contained users are already on.
- **Scripts to make and check the SQL users by hand** (`infra/sql/03-users.sql`,
  `04-check-permissions.sql`, `05-drop-users.sql`): the schema, the read/write and read-only users
  with the names you choose, a read-only check of their permissions against the least-privilege
  rules, and removal of the reader. Described in `infra/sql/02-migrate.md`.
- **Creating accounts on the first Microsoft sign-in is a choice of each organisation** (Organisation
  page, `autoProvision` in `PUT /tenant/sso`, default yes, as before): the person gets an account and a
  membership with no role. When off, only people already added or invited get in; others are refused
  with `not_provisioned`. `ENTRA_AUTO_PROVISION=false` in the deployment forbids it for all. New
  migration `0029_sso_auto_provision.sql`.
- **Suggestions while writing expressions**, as in a code editor: in the designer's formula,
  prefill, option-filter and similar fields, and in the cleaning rules of a project, a drop-down
  offers the questionnaire's variables (with their question text), the sample fields as `case.x`,
  the context names, the functions of the language (with what each does) and its keywords. It
  opens as you type or with Ctrl+Space; up and down choose, Enter or Tab take, Escape closes. A
  function is inserted with its brackets and the cursor inside.
- **Link builder in the web outreach** (Difusión): under the open link and under the personal
  links of a "links only" outreach, it lists the questions that take a link parameter, offers the
  values each accepts (options, scale range, number, date), marks a value the survey would drop,
  shows the address live with Copy and Try it, and can make **one address per value of a question**
  (a link per branch or group) with the other parameters on all, as a table or a CSV.
- **Pre-filled answers, clearer**: the three uses are named as the area states them: confirm what
  is known and ask what is missing; collect only what is missing; only bring it into the results.
  A question whose answer is still the one that came from the sample says so ("Already known from
  the sample: confirm it or correct it").
- **People registry and no contact** ([ADR 0002](docs/adr/0002-people-registry-and-no-contact.md)):
  Administration → People registry shows what the organisation knows of a phone or e-mail (its
  participations and its no-contact entry), holds the **no-contact list** (per contact, for every
  channel or some, permanent or until a date, with the reason) and loads two CSV files: the list
  (including people marked not interested or not to be contacted) and the **history** of
  participations since 2020. New tables `no_contact` and `participations` (migration `0026`),
  permissions `registry.read` and `registry.manage`, and audit actions
  `registry.no_contact_added`, `registry.no_contact_lifted`, `registry.history_loaded`.
- **"Do not contact again"** as a call outcome: every phone and e-mail of the case goes on the list
  for every channel, for the time the project sets (permanent by default), and the case closes as a
  refusal; it is also allowed when an answered call is closed early.
- **Contacting people again**, in the project's cleaning settings: an exclusion period (days, and
  which channels count) and how long a "do not contact" from a call lasts. The call queue skips
  people on the list for the phone channel, web invitations (e-mail and SMS) are not sent to them,
  and a list being loaded reports and leaves out whoever is on the no-contact list
  (`no_contact`) or took part inside the exclusion period (`recent_participation`).
- **The early-exit reason** is in the analysis model (`motivo_salida` in `fact_envio` and `plano_respuestas`, migration `0027`) and in every export as the column `exit_reason`, after `disposition`.
- **Face-to-face downloads** skip cases whose person is on the no-contact list for that channel (`NO_CONTACT` in the refused list of the checkout).
- The registry's two loads read **Excel (.xlsx, first sheet)** as well as CSV, by column name.
- An interview of a case that is submitted records the participation of every phone and e-mail of
  the case, by channel, in the registry. Erasing a person removes their participations and keeps
  their no-contact entry.
- **Refresh frequency of the analysis model** in Administration → Organization: every 15 minutes up
  to once a week, never (on request only), or as the deployment's `BI_REFRESH_CRON` sets it, with a
  "Refresh now" button and the time of the last check. The model spans every organisation, so the
  setting is the installation's; who manages an organisation sets it and the audit log records it
  (`app.bi_frequency_changed`). New table `app_settings` (migration `0025`) read and written only
  through owner procedures. A job wakes every ten minutes to honour it.
- **Early-exit reasons** for telephone interviews: each project has a list of reasons (generic ones
  by default, in Spanish and English, editable in Settings → Phone), the call workspace asks for one
  when an answered call is closed as interrupted, and the project can make it required. The reason
  is kept on the interview and in the case history. Web and face-to-face interviews do not have it
  yet.
- **Callbacks**: a button to make a callback the next case the caller is served (even before it is
  due; calling hours still apply), and a bubble in the callbacks panel that turns the browser
  notice for callbacks on and off.

- **Person identified wrongly in the original record**: from a case, a supervisor marks that the
  person reached is not the one of the record, with what happened. The case closes as not eligible
  (a new result, _MISIDENTIFIED_) and the interviews made with that person are rejected with the
  note, so no report counts them; the days involved are recomputed and the history keeps the state
  before.

- **Time to work a case in hours**: the deadline after assignment (for example 48 hours) is set in
  hours or in days, and hours win when a project has both.
- **Changing the list of a sample**: a batch is sized with the confidence and margin chosen for it,
  which are kept with it (the area changes them when it adds each sample, not for the whole
  project), and **Replace the list** withdraws the cases nobody has worked and brings a new batch.
  Adding and substituting a case were already there.

- **Approval before publishing**: a project can ask for a draft to be approved before it is
  published. The author asks for the draft as it stands, someone else with the new permission
  _Approve questionnaires for publishing_ (project managers have it by default) approves it or
  says what to change, any later change to the draft needs a new request, and a publish uses up the
  approval. The steps and who approves are still one level; more can be added later.
  **Upgrade:** a custom role matrix does not have the new permission until it is given.
- **Similar questions**: in the question editor, a button lists questions worded alike in the
  organisation's other questionnaires and its library, to avoid asking the same thing twice and to
  reuse wording. Linking similar questions to one another is still to do.

- **Cleaning a list as it is loaded** (Settings → Cleaning): text columns tidied (no double
  spaces or invisible characters, optionally no symbols); saved **rules** that leave rows out,
  written over the columns of the file and counted by rule in the import report; the **same
  person twice in a file** found by the fields the project chooses, reported or left out; and a
  new `matches(text, pattern)` function in the expression language, with a regular-expression
  engine that cannot be slowed down by a hostile pattern. Everywhere expressions are written
  (rules, assignment, sampling, questionnaires) can use it.
- **Withdraw several cases at once** from the case list, with one reason for all.

### Changed

- **Behaviour change — exports leave personal data out unless asked for.** `POST
/projects/:id/exports` (data files of every format and the codebook) now defaults to
  `personalData: "exclude"`, as the app already did. Answers marked personal go into the file
  only with `personalData: "include"`, and only for someone with the permission to see personal
  data (`pii.view`) in the project; without it the request is refused with `403
PERSONAL_DATA_FORBIDDEN` instead of being quietly answered with less than it asked for. The
  integration API takes the same parameter on `GET /ext/v1/projects/:id/cases`: `exclude` (the
  default) is accepted and `include` answers `403 PERSONAL_DATA_FORBIDDEN`, since no key holds
  the permission (personal sample fields stay masked). Webhooks carry identifiers and statuses
  only, as before. **Upgrade**: a script or integration that relied on the old default must send
  `"personalData": "include"` (as a person with `pii.view`) to keep personal answers in its
  files. Documented in [`docs/integration-api.md`](docs/integration-api.md) and the OpenAPI body.
- **Behaviour change — two-step verification for every password sign-in.** Every account that
  signs in with a password must use two-step verification (an authenticator app): whoever has
  not set it up is asked to at the next sign-in, before anything else, whatever the role.
  Signing in with Microsoft never asks for it (the directory applies its own MFA), owners
  included; someone who set up the code still enters it when Microsoft does not report MFA.
  The per-role policy of the Organisation page is gone, since every role is covered: the card
  now says the rule and how many people still have to set it up, and a `PATCH /tenant` with
  `settings.twoFactorRoles` is refused (a stored list is ignored). The administration home's
  count and the Users filter "Must set it up (signs in with a password)" count active people
  who may sign in with a password and have no authenticator app (the people list gives
  `twoStepRequired` and `hasPassword`; `GET /auth/methods` gives `passwordTwoStep`). New
  setting `PASSWORD_2FA_REQUIRED` (default `true`): `false` asks it only of owners and
  administrators, for local demos and the end-to-end and API tests, and is refused when
  `NODE_ENV=production`. **Upgrade**: people without an authenticator app who sign in with a
  password are asked to set one up at their next sign-in; tell them before deploying.
- **Behaviour change — interviews carry only the personal data the questionnaire uses.** The
  interviewer's screen (CATI, CAPI and paper entry) no longer lists the case's personal data
  ("Show case details" keeps the sections, the sample fields that are not personal and the
  answers): a personal field reaches the interview only where the questionnaire uses it, in a
  text, an introduction, a script, a prefill or a condition (`¿Hablo con
{{case.first_name}}?`; `{{respondent.firstName}}` needs the first-name field), worked out
  from the questionnaire version's references. The API sends nothing else personal to the
  interview, nor to the device's offline copy: unused personal fields are left out (not
  masked) and contacts no longer travel with the interview; an interview started before this
  is sent minimised as well.
  - **Telephone**: the calls screen shows a case's numbers by their last digits ("••4321"); the
    Call button's `tel:` link hands the whole number to the phone, and the case's personal
    fields show only in the scripts that pipe them.
  - **Face to face**: Project settings → Modes → Face to face has "Needed to reach the household": the
    personal sample fields (the address, a reference) and the case's addresses ticked there
    are shown apart, under "To reach the household", in face-to-face interviews and kept in the
    tablet's copy, even where the questionnaire does not show them. Nothing is ticked by
    default: an address reaches the tablet only if the project marks it.

- **Long help behind an ⓘ on cases, web links, scans and the device** (fourth visual audit):
  - A case's personal data says "Confidential data · your view is recorded" on one line; why
    they show and how to treat them are behind its ⓘ, said once (also on the calls screen).
  - Personal links: "Treat these links like passwords." on one line with an ⓘ; the link
    builder's explanation is an ⓘ beside its title and its empty state is one line. The SMS
    and links-only channels of a new wave have a one-line hint and the rest behind an ⓘ.
  - "Upload scans" opens with "Upload one or more scanned PDFs." and an ⓘ for the rest.
  - The sample selector: adding units after the selection, the census size and the three
    sizes are an ⓘ or one folded line (the three sizes were said twice), and the bar of steps
    keeps to one row on a laptop.
  - Smaller: the sample variable names, "Share out at random", the device's personal-data
    note and its download help, and the "no retention period" warning take one line each.
- **Users, administration, the designer's skips and the phone's interview bar** (fourth visual
  audit, J2):
  - Users: in the roles editor, "Add one row per role…" is behind an (i) beside "Roles"; in the
    invitation, "They receive an e-mail… (valid 7 days)…" is one line cut short with an (i). When
    a client's new role asks why (in Users or a project's People), the warning and its "Why do
    they need it?" field scroll into view instead of staying under the dialog's footer.
  - Administration on narrow screens (and at 200 % zoom): the section pills keep one line, as a
    project's tabs; those that do not fit go under "More ▾" and the open one always shows. The
    measuring of `OverflowTabList` is shared as `useOverflowFit` (`routes/tabs.tsx`).
  - Designer › Logic: that skipped answers are cleared is behind the (i) of "Skips", not an amber
    box under it.
  - Interview on a phone or a tablet: the bar of actions has an opaque background with a line
    above it from one side of the screen to the other, light or dark, so nothing shows through.
  - A filter's chip is cut short at 18 rem (whole in its title), so the count keeps its line.
  - Audit log: with nothing to show, the table says so in a row ("No entries match. Remove a
    filter…").

- **Fewer fixed paragraphs, a one-line interview bar on phones** (third visual audit, H2):
  - Webhooks, API keys and Teams: whoever may only look sees a compact "Read only" badge in the
    page header; who changes them is behind its (i), not in a paragraph under the title.
  - The designer's Languages › Translations, the feedback form's designer (what the form is
    for, what a link parameter does) and its links ("Each face has its own link…") keep their
    explanations behind an (i) beside the heading or label.
  - The interview's bar of actions keeps one line under 640 px: Note, Pause and "⋯" with the
    case details and "Suspend and leave"; "Keyboard shortcuts" is not offered on a phone or a
    touch screen. Tablets and desktops keep every button in view.

- **Less crowding on Home, analysis, review and administration** (at 1280 px):
  - Home: the project's name and its code keep to one line each, cut with "…"; the headers
    "Team pace", "Callbacks due" and "Working now" are written short (the full name is the title
    and what a screen reader reads); the fieldwork dates and the last activity fold under each
    project behind a "▸" ("More on …").
  - Roles and permissions: the role names in the header are short ("Manager", "Client"), the full
    name in the title and for screen readers, so every column, Client included, is in view.
  - Audit log: the Details column takes the width that is left and its summary is cut with "…"
    inside the cell; the table no longer runs past the card, open entries included.
  - Review queue: the permanent "By interviewer" row of pills is gone; the Interviewer filter in
    the Filters panel lists each person with their interviews and flags, and the chip shows who is
    chosen.
  - Results: below 1536 px the crosstab takes the full width above the questions (beside them on
    wider screens), and each cell keeps "% [n]" on one line.
  - Metrics: what ▲ and ▼ mean is behind an ⓘ beside the title instead of a paragraph under the
    table.
  - Overview: the pace figures are in two columns, so their labels fit in at most two lines.
- **Interviewer screens, less crowded**: on a project, "My device" and the connection state
  ("Online · 0 to send") sit at the right end of the tabs' row (a row of their own on a phone)
  instead of beside the project's name, so the breadcrumb keeps one line; a long project name is
  cut short with "…" (whole on hover). In Phone calls, the "Callbacks" button sits at the end of
  the title row instead of floating over the call's outcomes; its list opens below it. In My
  cases, "My quality signals" is folded ("My quality signals ▸") at the end of the counts' title,
  so the list moves up; opened, the figures are one column on a phone. An interview on a phone
  shows only "‹ Case HH0031" at the top (‹ goes back) and one line of details (respondent,
  interview time, saved state), so the question shows sooner.
- **One place for the results summary**: the printable summary (PDF) opens from Results only; the
  duplicate button in Exports is gone (the client links were already only in Results).
- **«Completar» is now «Cerrar trabajo de campo» (Close fieldwork)** in a questionnaire's actions, its
  dialog, its state and its banner: the action closes data collection, it does not finish the design.
- **The account menu has a row of its own** at the top of every page, instead of floating over the
  page's first line: it no longer covers the interview timer, the CATI header or the review's case
  header. A disabled main button is now grey rather than a faded blue, so it no longer looks like one
  more kind of button. In the dark theme the side panel darkens with the page.
- **A collapsed side pane (callbacks, outline) opens when the pointer rests on its rail** for a moment,
  and then stays open until Escape, its close button or a click elsewhere, instead of closing as soon as
  the pointer drifts off it; on touch screens it opens with a tap only. A screen reader reads the
  callbacks count with the rail button ("My callbacks, Due now: 1").
- **The generated SQL scripts, and the ones in `infra/sql/`, are plain T-SQL**: one batch with no `GO`, no
  `:on error exit` and no `sqlcmd` variables, so they run in SSMS, Azure Data Studio or the portal as in
  `sqlcmd`. Passwords and names are written in `DECLARE` lines at the top (the file refuses to run with a
  placeholder left); each object goes through `EXEC`, inside `TRY/CATCH` with one transaction.
- **The installation wizard asks for the server and the port in one field** (`host` or `host:1434`):
  leave the port out when it is the default.
- **Everything is in the one schema** (`DATABASE_SCHEMA`; `dbo` by default). The analysis model is no
  longer in a schema `bi`: its tables, views, procedures and functions are `<schema>.bi_*` (for example
  `bi_dim_proyecto`, `bi_plano_respuestas`, `bi_refrescar`), and the row-level security objects are
  `<schema>.rls_*`. No schema other than the application's is made. **Upgrade:** a database made with
  an earlier alpha (schemas `bi` and `rls`) must be made again; there is no migration of the old
  layout. The read-only user now has `SELECT` on each `bi_` table and view (object by object, instead
  of on a schema), `DENY` on every other table and view, and no write, `EXECUTE` or `ALTER` on the
  schema. The SQL export names the model's objects with the schema (`[dbo].bi_fact_envio`).
- The web sendings are called **Difusión** (outreach) in the interface instead of _Campañas_; the
  area's own name for them. Nothing changes in the API (`waves`).
- `docs/bi.md` describes SQL Server (it still described PostgreSQL): the tables of the model,
  the refresh, and how to make a read-only analysis user.
- The analysis model's refresh also refills the dimensions of the hierarchy, and its fingerprint of
  changes covers their sources. **Upgrade:** the migration (`0022`) fills them; nothing to do.
- **Free-text questions fed by the link**: a text question with a link parameter is filled from
  the URL (encoded value, up to its maximum length or 500 characters; longer values are cut).
  The link builder checks length, pattern and e-mail/phone format, and warns that the value is
  visible in the address. The server keeps up to 500 characters per parameter and masks `params`
  in its logs.
- **Short link with the answers already given**: `POST /projects/{id}/open-link/prefilled` takes
  the answers as plain JSON values by link parameter (`{"answers":{"nombre":"María José"}}`, no
  URL encoding) and returns a short link whose interview already holds them, so nothing personal
  shows in the address. The link builder offers it as "Make short link" under the open link.
  Names no question takes are refused with the list of valid ones.

- **Link with a value left for another system**: in the link builder, a question can be marked
  "filled in by another system"; the address then ends `?codigo=<codigo>` (also on every
  personal link of a "links only" outreach), and the system swaps the placeholder for each value.
- **About and Privacy Policy pages** (`/about`, `/privacy`), public and in Spanish and English:
  what the application is, and what data it handles about people who answer and people who use it,
  why, who receives it, cookies and storage, retention, rights and security. They name the
  organisation and contact from the new `ORG_NAME` and `PRIVACY_CONTACT` settings, and mention
  only the outside services that are switched on (`GET /public/about`). Linked from sign-in, the
  account menu and the foot of web surveys. The text needs the institution's legal review.
- **The schema and the database users have the names you choose**: `DATABASE_SCHEMA` (default
  `dbo`) puts the tables, procedures and views in another schema, such as `survey`; the application
  user is the one in `DATABASE_URL` (no longer always `wansurvey_app`); and `DATABASE_READONLY_URL`
  makes a user that reads only the analysis model (schema `bi`), with explicit refusals on the rest.
  The application names no schema in its queries: its user has the schema as default. Choose them
  before the first migration. The provisioning scripts in `infra/sql/` and `02-migrate.md` follow.
  The seed and demo data (`pnpm db:seed`, `db:seed-demo`) and the load setup work in whatever
  schema `DATABASE_SCHEMA` names: the owner's connection names it in the statements (`createOwnerDb`).
- **Terms of use and confidentiality undertaking** (`/terms`, public): everyone who works in the
  application must read and accept them before using it, once per version of the text; the
  acceptance is kept with its version and date (`users.terms_version`, migration 0028) and in the
  activity log (`user.terms_accepted`). Raising `TERMS_VERSION` asks everyone again. The demo
  accounts come already accepted. The text needs the institution's legal review.
- **E-mail opens can be switched off** (project settings → Web): without the invisible image the
  funnel shows no opens, only clicks and starts; the personal link still works. On by default, as
  before.
- **Share links always end**: a link to a project's summary is valid for at most 90 days (30 by
  default) and can no longer be "until revoked". Links already made keep their date.
- **Sensitive data and minors**: a question can be marked as special-category data (health, racial
  or ethnic origin, political opinions, religion, sexual orientation, trade-union membership,
  biometric or genetic data, judicial record). It is stored as personal data too (masked, encrypted,
  left out of exports without permission), and a questionnaire with one cannot be published without
  the information notice. A project can set a **minimum age**: the designer then offers an **Age
  screen** (a question about age that ends the interview as not eligible under that age) and the
  questionnaire cannot be published without it (`AGE_SCREEN_REQUIRED`).
- **Lawful basis for calling and visiting** (project settings → Privacy): one for telephone calls
  and one for face-to-face visits. Until a channel's basis is declared, no call is served, no
  interview of that channel starts and no case is downloaded to a device (409 `NO_LAWFUL_BASIS`),
  as e-mail and SMS already behaved. **Existing projects that call or visit are blocked until they
  declare it.**
- **Information notice as part of the questionnaire**: the notice is the questionnaire's first
  question, with the same look, language and engine as any other: a consent text and the question
  that accepts or refuses, which ends the interview as a refusal. The designer adds the standard
  pair with the **Information notice** button (to complete with the organisation, the purpose and
  the contact, in every language). It is translated, previewed, printed on paper and exported like
  any item, and its version is the questionnaire's. A project can **require** it (Settings →
  Privacy): a questionnaire that does not open with it cannot be published
  (`NOTICE_REQUIRED`, and the publish check says so).
- **Retention period for new projects**: a new project starts with 365 days before the personal
  data of finished cases is removed, and the settings screen warns when no period is set. Existing
  projects are not changed.
- **Legal and compliance review** (`docs/legal-risk-review.md`): what can bring civil, penal or
  administrative liability to the owner, manager or contracting party, by priority, with the
  evidence in the code, what to do and who does it.

### Fixed

- **Analysis after new sampling weights or a time-zone change**: toplines, crosstabs and summaries
  kept the data they had read until an interview changed, so weighting the sample again (or
  changing the project's time zone, which sets the days of the date filters) was not seen. Both now
  make the next view read the data again, and data kept more than 15 minutes is read again in any
  case (an interviewer's new name).
- **Geocoding with several API processes or instances**: a run lived in the memory of the process
  that started it. A progress request answered by another process saw no run, so the map stopped
  following it, and a second start there went ahead and sent the same addresses to the geocoder
  again, with a second activity-log entry. The run is now kept in the database (one per project):
  every process reports it and refuses a second start, and a run whose process died counts as
  stopped after 5 minutes.
- **Organisation settings changed at the same moment**: two changes to the branding or settings
  made at once (two tabs, two processes) could each write back what it had read, losing the
  other's change; the activity log could also record the wrong "before" of a roles change. Each
  change now waits its turn.
- **Mail and SMS written to a folder** (`MAILER=file`, `SMS_PROVIDER=file`): with several processes
  two messages sent in the same millisecond could get the same file name and one replaced the
  other. Names now carry the process, and a file is never overwritten.
- **Live dashboard after a change**: a snapshot finished just after a change was taken as newer
  than it, so the dashboard could miss that change until the next one or its minute refresh.
- **A web survey sent by its respondent is in the activity log**: submitting from the survey link
  left no entry, unlike interviews sent from the app, and so no `interview.submitted` webhook
  either. It now writes one, by "Respondent", with the address and browser it came from.
- **Web respondents submitting at the same moment**: marking each one's invitation completed read
  the invitations by a scan, with an update lock on every row it passed, so respondents who
  submitted together deadlocked on each other's rows and some saw an error with their answers
  not taken (found by the concurrency benchmark with several API processes). The invitation is
  now found by its index first and updated by its key.
- **Publishing with a mapping**: just after choosing what happens to a variable's old answers,
  the dialog still showed the last check's "Choose what happens to A_WORK" until the server
  checked again. Problems of an older choice are now hidden, and "Publish" waits, until that
  check answers.
- **The side panel follows the window until a choice is saved**: a window that grew from a
  phone's width to a laptop's kept the compact panel of the phone, which then opened over the
  page under the pointer (the paper preview's title, mode and tabs were hidden behind it). With
  nothing chosen it now takes the default of the current width.
- **Feedback links**: the HTML copied for an e-mail carried React's `className` attribute; it is
  now a plain table, with its labels (and the web page embed's name) escaped.
- **The waiting page speaks the interface's language**: "Your account is active, but no role has
  been assigned…" was always in English; it is now translated (Spanish too), with the
  organisation's name.
- `approvedOnly=false` in the address of the topline, crosstab and summary was read as true.
- **New projects take the organisation's time zone and language** (Administration > Organisation): the
  new-project form showed and sent the browser's zone (often UTC) and always Spanish.
- **A callback's date and time are written out in full** below the picker (in the interface language and
  the respondent's zone): the browser's own picker follows the browser's locale (11/26/2026, 08:24 PM),
  not the interface's.
- The tables of the API keys and of the webhook deliveries had a column header with no text (the
  actions column): it now has one for screen readers.
- A web respondent was shown the questions already answered by the link (`?sede=2`) or filled from
  the sample in the "only bring it into the results" mode, although they were meant to be recorded
  and not shown. They now stay out of the pages; the logic still follows them.
- An analysis user with read access to the `bi` schema saw no rows in the dimensions of
  organisations, projects, instruments, versions, cases and people, or only part of the calendar,
  because they were views under the row-level security of the organisation's tables; a joined
  query, such as the SQL export, came back empty. They are tables now, filled like the rest.
- The theme test of the browser suite waits for the sign-in page before checking it.
- The Privacy Policy no longer says that web surveys record the device position (only interviews
  with an interviewer do, when the project turns it on) nor that every project has a retention
  period (none is set by default); it also informs staff about position, voice and quality
  indicators.

## [0.1.0-alpha.19] - 2026-11-05

### Added

- One product version for the whole repository, checked in CI together with this file
  (`pnpm release:check`), and `pnpm release` to cut a release: alpha, beta, release candidate or
  final.
- The versioning policy, the commit convention and the release steps (`docs/releasing.md`), a
  pull request checklist, and the roadmap rewritten as Now, Next and Later with the conditions
  for 1.0.0 (`docs/roadmap.md`).
- The API reports its version in the OpenAPI document (`/docs`) and in the start-up log.

## [0.1.0-alpha.18] - 2026-11-03

### Added

- **Outgoing webhooks** for the integration API: signed deliveries kept in the database with
  retries, a screen to manage them, and a check that the address is not an internal one.
- **SMS channel for web surveys**: invitation and reminder waves by SMS with a preview before
  sending, and replies and opt-outs handled.
- **Interview audio** for face-to-face interviews, off in every project: a share of the interviews
  is recorded in 30-second files on the device after the respondent consents, sent to a private
  container, listened to with a permission that is audited, and deleted with the retention job or
  an erasure.
- **Web notifications** (Web Push): people choose, per browser and category, what to be told:
  callbacks about to be due, new assignments, an interview returned, an export ready.
- **Organisation theme**: a default (light, dark, system) and an accent colour from a palette
  whose contrast is checked in both themes; a person's own choice always wins.
- **Load tests** for web, telephone and tablet interviewing with k6 (`load/`), with a script that
  makes the accounts and cases on SQL Server.

## [0.1.0-alpha.17] - 2026-11-02

### Added

- **Audit log export** with its own permission, a test that every table with an organisation
  column is under row-level security, and a scan that finds personal data left after an erasure.
- **Fraud-risk score** of submitted interviews from short answers, clusters of positions and the
  distance to the address, shown in the review queue.
- **Integration API**, read only, with keys per organisation under `/api/v1/ext/v1`
  (`docs/integration-api.md`).
- A disposable development database on a SQL Server you run (`db:dev`), and a development zip that
  starts its own SQL Server in Docker.
- The decisions for the next stage, recorded in ADR 0001.
- `INITIAL_ADMIN_USER`: the first administrator, by UPN, signs in with Microsoft.

### Changed

- There is no default organisation: the directory is the deployment's and the organisation comes
  from the e-mail's domain. **Upgrade:** set `INITIAL_ADMIN_USER` on a new installation.
- Code-quality findings from SonarQube: sort comparators, linear regular expressions, test
  assertions and accessibility.

### Fixed

- The first local day was missing from the analysis model's date dimension.

## [0.1.0-alpha.16] - 2026-11-01

### Changed

- Settings have one set of names, and the former names stop the application at start instead of
  being read as aliases. **Upgrade:** rename them as in `apps/api/.env.example`.
- The Microsoft sign-in callback is `/api/auth/entra/callback`, the same in every app of the
  organisation; `/api/v1/auth/sso/callback` was removed. **Upgrade:** register the new redirect
  URI in Entra.
- Major dependency updates, one at a time: Vitest 4, Playwright 1.64, pino 10, tedious 20,
  BullMQ 6 and ioredis 6, NestJS 12, ESLint 10, React 19, Vite 8. ExcelJS is replaced by hucre.
- Node 24.22.2, the security release, in CI, the images and `.nvmrc`.
- Comments describe SQL Server as it is, no react-hooks lint warnings are left, and unused code
  and parameters are gone.

### Fixed

- A web survey sends again when a send under way left changes unacknowledged.

### Security

- Updates of `body-parser`, `multer`, `follow-redirects` and `uuid`; `jose` is pinned. The
  dependency audit now covers development tools, at moderate severity.

## [0.1.0-alpha.15] - 2026-10-31

### Changed

- **SQL Server (or Azure SQL) is the only database.** Every module reads and writes through a
  repository with a SQL Server implementation, the migrations are T-SQL, isolation by organisation
  is a security policy on `SESSION_CONTEXT`, and instants have millisecond precision.
  **Upgrade:** an installation on PostgreSQL moves its data with the copy tool of this version
  (`docs/data-copy.md`; no production data existed when it was written).
- The API tests that need a database run on SQL Server over HTTP, for every module and every role,
  and so do the browser tests, each with its own CI job.

### Removed

- PostgreSQL, Drizzle, the PostgreSQL migrations and test suite, and the k6 scripts written
  against them.

### Fixed

- Accessible names that contain the visible text (label in name), found with axe-core 4.14.

### Security

- `nodemailer` 10.1.4 closes three moderate advisories in its address parser.

## [0.1.0-alpha.14] - 2026-10-30

### Added

- A SQL Server data layer (Kysely with tedious) and an isolation kernel in T-SQL, built vertical
  by vertical with tests: questionnaires, cases and sampling, interviews and CATI, review, web
  surveys and e-mail, paper, statistics and exports, the analysis model (`bi`) filled by owner
  procedures with its T-SQL export, teams, the audit log, identity, sessions and one-time tokens,
  people, organisations and projects.
- A test that every PostgreSQL column exists in the T-SQL migrations.
- `ENTRA_REDIRECT_URI`, and `/health` restricted by `HEALTH_ALLOWED_IPS`.

### Removed

- `API_PUBLIC_URL`.

## [0.1.0-alpha.13] - 2026-10-26

### Added

- **Deployment to Azure App Service from a zip**: one Node process, one instance, no containers
  and no Redis; jobs run in the API with retries, scanned paper forms are read with a pure-Node
  PDF renderer, and migrations run when the application starts.
- Settings templates for development and production, and `appconfig/` for the confidential files
  kept out of the repository.

### Changed

- Node 24 LTS.

## [0.1.0-alpha.12] - 2026-10-24

### Added

- One App Service on Premium v3 (P0v3) with the web, the API and the worker as sidecars, and its
  Bicep template.
- Exports streamed page by page to Azure Blob Storage, so a large export does not need memory.
- Load tests with k6 for web respondents and sign-in at the start of the day, with server-side
  measures; capacity work moved the point where the web survey stops keeping up from 47 to 72
  completes a second (fewer statements per request, shedding by priority, one transaction per
  respondent request).

### Changed

- Sign-in with the Microsoft button only, when the deployment asks for it.
- Personal data stays behind `pii.view` in exports, case filters and the map, and an erasure
  removes every copy.
- The logic engine and the designer were hardened after a review (checks, edge cases of the
  expression language), and so were sign-in, sessions and SSO, sampling weights, share-outs,
  double entry and goals.
- Redis outages never hold requests, lost jobs are retried and e-mail is sent once; transactions
  are short and the analysis model refreshes when data changes.
- Accessibility: errors, focus, contrast, page titles and reflow.
- Lockout after failed sign-ins, one-use codes, a blocking audit, and smaller files.

### Security

- No account takeover through Microsoft sign-in: an identity is linked to an existing account by
  e-mail only when the account belongs to that organisation alone, or its owner is signed in with
  password and second factor; a domain can belong to one organisation only.
- SQL and CSV exports and the import report keep formula-like text as text; names in the SQL
  export cannot break out of their comment; request URLs and the console mailer no longer put
  tokens or message text in the logs; web respondents get only the case fields the questionnaire
  reads; redirect addresses must be http(s).

## [0.1.0-alpha.11] - 2026-10-17

### Added

- **Administration** in the side panel: users, teams, organisation and audit log; a People tab in
  each project to see and change who works on it; projects as a submenu.
- **Customisable role permissions** per organisation, with a guide to each role; interviewers can
  key paper forms.
- **Reading scanned paper forms**: PDFs of any number of forms, in any order, are split, aligned
  and read; what a machine cannot read reliably is left for a second round by hand.
- Share-out of cases by capacity, by performance, and fair with a ceiling, with a preview; goals
  by frequency (day, business days, week, month, period), per person or for the team.
- Questionnaire actions: disable, enable again, complete (with a continuation) and reopen.
- The **analysis model** (schema `bi`), a snowflake and a flat table over every project,
  questionnaire and feedback point, with paradata; and an SQL export that reproduces the Excel
  one from it.

## [0.1.0-alpha.10] - 2026-10-17

### Added

- A team page: invite people, roles per project, deactivate and reactivate.
- Cases belong to questionnaires; a case list per questionnaire with figures, assignment dates
  and the rules behind a gear; questionnaires in two-level tabs; project settings by topic.
- Case deadlines, sample batches that add to the sample, goals per interviewer and eligibility
  checks across cases.
- Project logos and the style of the web survey.

### Changed

- Web survey waves are called campaigns (_Campañas_); callers land on their calls; the pages use
  the width of the screen.

## [0.1.0-alpha.9] - 2026-10-16

### Added

- **Quick feedback**: faces by link, a widget and printed slips, created with the questionnaires.
- A sampling selector in place of the sample import, with a census that sizes itself from the
  eligible frame and a note on every term.
- Paper forms for form readers (circles, character boxes, a grid annex, approximate dates) and for
  scanners (form bands, question anchors, special answers as circles).
- Personal web survey links per case, without e-mail; case data and link parameters can answer
  questions, and are kept on the server with the interview.
- Designer: a grouped type menu with icons, split add buttons, a context menu, an assistant for
  `{{`, scripts per item, flow previews, a logic check, and a preview as seen in the field.
- Interviews: routes beside the answers, searchable choices, typed grids and rankings.
- Likert points with follow-up questions; project tabs in working order.
- An end-to-end journey test across the modes.

### Changed

- The web survey downloads 151 KB instead of 239 KB.

### Fixed

- The daily chart, scales with optional colours, clearing a radio button, and Ctrl+Enter in text
  answers.

## [0.1.0-alpha.8] - 2026-10-13

### Added

- Deployment to Azure App Service (S1) with a managed PostgreSQL.
- Questionnaires take their modes (CATI, CAPI, CAWI, PAPI) when they are created.
- A new visual style (Poppins, blue and navy), a collapsible side panel with an account badge,
  and a dark mode that follows the person's choice or the device's.
- The callbacks list says who, why and whether, and a callback can be called now.
- Many users at once: connection pools, timeouts, retries, load shedding and limits shared between
  processes.

### Changed

- Every visible text is in the interface language.

### Fixed

- Sync never sends changes without their snapshot.

## [0.1.0-alpha.7] - 2026-10-13

### Added

- **Answer review**: statuses (in review, approved, returned with comments, rejected), a queue with
  quality flags and a random sample, a review screen with timings and comment threads per
  question, corrections that re-run the logic, and coding of "other" answers.
- **Results**: a background worker (BullMQ, Redis), a live dashboard, interviewer metrics with
  AAPOR rates and outliers, topline and crosstabs, a printable summary, read-only links for
  clients, and exports to CSV, Excel, SPSS, Stata and a codebook.
- **Hardening**: a keyboard-only web survey with 44 px targets and 200 % zoom, a strict
  Content-Security-Policy, encrypted personal fields, retention with anonymisation, data subject
  export and erasure, a bundle budget, k6 scripts, and the operations, security (ASVS level 2)
  and accessibility guides.

## [0.1.0-alpha.6] - 2026-10-12

### Added

- **CATI**: a call queue with callbacks first and locks so no case is served twice, calling hours
  in the respondent's time zone, outcomes mapped to AAPOR dispositions with retries, scripts, and
  a keyboard-first Phone calls workspace.
- **CAPI offline**: an installable app with a service worker, cases downloaded to one device,
  interviews started, continued and submitted without a connection, optional location, and a
  supervisor release of a lost device.
- **CAWI and e-mail**: invitation and reminder wording with preview, waves with reminders, tracking
  of opens and clicks, bounces, do-not-e-mail list, unsubscribe, and the phone-friendly,
  resumable respondent survey plus open links.
- **PAPI**: printable forms per case with a QR code, keying by clerks, and double entry with a
  list of differences for a supervisor.

### Fixed

- A submission waits until every change has been acknowledged.

## [0.1.0-alpha.5] - 2026-10-12

### Added

- **Interview runtime**: an interviewer screen with case details, section navigator, notes and
  pause; answers kept on the device and synced in numbered, idempotent batches; "Saved" only when
  the server has them; paradata; a server-checked submission and the answer history of each case.
- Questionnaires are written in Spanish and other languages are edited one at a time; the
  interface is in Spanish by default, with English available.

## [0.1.0-alpha.4] - 2026-10-12

### Added

- **Cases and assignments**: CSV and Excel sample import with column mapping and a validation
  report, a case list with filters, bulk assignment, assignment rules with quotas, case history,
  and personal data masked with audited reveal.
- Per-project settings: automatic personal data for interviewers, and an open pool of cases.
- Designer: drag and drop, translation export and import (CSV, XLIFF 2.0), version comparison,
  comments on items, a question library, and light co-editing (presence and three-way merge).
- Geocoding with OpenStreetMap, a case map, and duplicate detection across projects.

### Changed

- Stricter publish checks, restored prefill, and engine and server messages translated.

## [0.1.0-alpha.3] - 2026-10-12

### Added

- **Questionnaire designer**: projects and questionnaires, a keyboard-driven outline, editors for
  every item type, mode variants, scripts, quotas, a visual condition builder with nested
  conditions, a routing map, and autosaved drafts with conflict detection.
- Publishing with checks (errors, saved scenarios, breaking-change mapping) into immutable
  versions.

## [0.1.0-alpha.2] - 2026-10-12

### Added

- The questionnaire **renderer**: every question type in all four modes (paper as a print-style
  form), operated by keyboard, in English and Spanish.
- The web app: sign-in with password and Microsoft, the organisation switcher, the waiting-for-
  access page, and a designer preview with a path tracer and saved test scenarios.
- Browser tests (Playwright) and CI.

## [0.1.0-alpha.1] - 2026-10-12

### Added

- The monorepo, with a Zod questionnaire schema and a logic engine: expression parser and
  evaluator, routing, validation, piping and static analysis.
- API foundations: several organisations in one database isolated by row-level security, password
  sign-in (Argon2id) with cookie sessions, CSRF protection and rate limiting, TOTP two-factor
  authentication, roles, and an append-only audit log.
- Accounts that belong to several organisations, and Microsoft Entra ID sign-in.
- A fixtures package with a scenario runner and translatable checks.

[Unreleased]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.19...HEAD
[0.1.0-alpha.19]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.18...v0.1.0-alpha.19
[0.1.0-alpha.18]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.17...v0.1.0-alpha.18
[0.1.0-alpha.17]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.16...v0.1.0-alpha.17
[0.1.0-alpha.16]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.15...v0.1.0-alpha.16
[0.1.0-alpha.15]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.14...v0.1.0-alpha.15
[0.1.0-alpha.14]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.13...v0.1.0-alpha.14
[0.1.0-alpha.13]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.12...v0.1.0-alpha.13
[0.1.0-alpha.12]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.11...v0.1.0-alpha.12
[0.1.0-alpha.11]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.10...v0.1.0-alpha.11
[0.1.0-alpha.10]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.9...v0.1.0-alpha.10
[0.1.0-alpha.9]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.8...v0.1.0-alpha.9
[0.1.0-alpha.8]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.7...v0.1.0-alpha.8
[0.1.0-alpha.7]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.6...v0.1.0-alpha.7
[0.1.0-alpha.6]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.5...v0.1.0-alpha.6
[0.1.0-alpha.5]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.4...v0.1.0-alpha.5
[0.1.0-alpha.4]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.3...v0.1.0-alpha.4
[0.1.0-alpha.3]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.2...v0.1.0-alpha.3
[0.1.0-alpha.2]: https://github.com/Juanfrank/WanSurvey/compare/v0.1.0-alpha.1...v0.1.0-alpha.2
[0.1.0-alpha.1]: https://github.com/Juanfrank/WanSurvey/releases/tag/v0.1.0-alpha.1
