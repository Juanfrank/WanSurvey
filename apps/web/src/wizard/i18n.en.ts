/** The project setup wizard (key `wizard`, ADR 0003). */
export const wizardEn = {
  title: 'Setup',
  stepsLabel: 'Setup steps',
  stepOf: 'Step {{n}} of {{total}}',
  steps: {
    settings: 'Settings',
    members: 'Members',
    questionnaire: 'Questionnaire',
    sample: 'Sample',
    web: 'Web',
    calling: 'Calling rules',
    assignment: 'Assignment',
    devices: 'Devices',
    paper: 'Paper',
    test: 'Test',
    open: 'Open fieldwork',
  },
  /** What each step is about and when it is done. */
  help: {
    settings:
      'The fieldwork dates and target, the legal basis for contacting people in each mode, how long personal data is kept, and the sample-cleaning rules. Done when the dates are set and every mode that needs one has a legal basis.',
    members:
      'The people of the project and their roles. Done when each mode has someone to do the fieldwork: an interviewer for phone and face-to-face, a clerk for paper; the web needs none.',
    questionnaire:
      'Create or import the questionnaire, then publish it from the designer (with approval if the project asks for it). Done when a published version covers the project’s modes.',
    sample:
      'The frame and the selection, or an import. Done when the questionnaire has cases. With a web open link only, it can be skipped.',
    web: 'Contacts or an open link, the invitation and reminder waves, and the quotas. Done when there is a wave or an enabled open link. Nothing is sent before fieldwork opens.',
    calling:
      'The calling hours, the attempts and the early-exit reasons. They all have a value already: check them and confirm.',
    assignment:
      'Whether cases are assigned to people or taken from a shared pool, and the assignment rules. Done in pool mode or when every open case has someone; it can also be confirmed or skipped.',
    devices:
      'What an interviewer downloads to a device, and the GPS and audio settings. They all have a value already: check them and confirm.',
    paper:
      'The printed form, double keying and scanning. They all have a value already: check them and confirm.',
    test: 'Run a test interview in the preview, in each mode the questionnaire is fielded in, then confirm. Test answers are not kept as data.',
    open: 'While the project is a draft nothing reaches respondents or the field. Opening fieldwork makes it active.',
  },
  states: {
    done: 'Done',
    todo: 'To do',
    skipped: 'Skipped',
    not_needed: 'Not needed',
  },
  optional: 'Optional',
  missingTitle: 'Still missing',
  missing: {
    dates: 'The fieldwork dates',
    target: 'The target number of interviews',
    legal_basis: 'A legal basis for each mode that needs one',
    basis_phone: 'The legal basis for telephone calls',
    basis_visit: 'The legal basis for face-to-face visits',
    basis_web: 'The legal basis for web invitations',
    members: 'Someone to do the fieldwork',
    interviewer: 'An interviewer in the project',
    clerk: 'A data-entry clerk in the project',
    questionnaire: 'A questionnaire',
    published: 'A published, active version',
    modes: 'A version that covers the project’s modes',
    cases: 'Cases for the questionnaire',
    unassigned: 'Open cases with nobody assigned',
    wave_or_link: 'A web wave or an enabled open link',
    confirm: 'A confirmation',
    confirmation: 'A confirmation',
    steps: 'Required steps that are not done',
    other: 'Something is still missing',
  },
  back: 'Back',
  skip: 'Skip this step',
  confirmNext: 'Confirm and continue',
  continueUnconfirmed: 'Continue without confirming',
  shareOut: {
    title: 'Share out the cases now',
    hint: 'Hands the free cases of “{{name}}” out at random among the interviewers you choose (all of them, or a team): you see what each one gets before anything moves. The rules below assign the cases that come later.',
    open: 'Share out the free cases…',
  },
  undoConfirm: 'Undo the confirmation',
  undoSkip: 'Undo the skip',
  confirmed: '“{{step}}” is confirmed.',
  skipped: '“{{step}}” is skipped.',
  undone: '“{{step}}” is to do again.',
  statusFailed: 'The state of the steps could not be loaded.',
  toProject: 'Go to the project',
  noPermission: 'You cannot do this step. It needs {{who}}, for example: {{roles}}.',
  who: {
    projects_update: 'a person who can change the project’s settings',
    questionnaires_edit: 'a person who can design questionnaires',
    cases_import: 'a person who can load samples',
    cawi_waves: 'a person who can send web surveys',
    cases_assign: 'a person who can assign cases',
    questionnaires_read: 'a person who can see the questionnaires',
  },
  needsQuestionnaire:
    'This step works on the project’s first questionnaire, and there is none yet.',
  toQuestionnaire: 'Go to the questionnaire step',
  firstQuestionnaire: 'Questionnaire: {{name}}',
  questionnaireHint:
    'Creating a questionnaire opens the designer; publish it there, then come back to this page from the project (the “Setup” banner).',
  printForms: 'Print the paper forms',
  testIn: 'Test in {{mode}}',
  testHint:
    'Each link opens the questionnaire’s preview in that mode. Go through the interview as a respondent would, then come back and confirm.',
  info: {
    org_wide:
      'Done because people have that role in the whole organisation: they reach this project without being added here. Add someone only if they should work in this project alone.',
  },
  unsaved: {
    title: 'Changes not saved',
    text: 'This step has changes that are not saved yet. What should happen to them?',
    stay: 'Keep editing',
    discard: 'Discard changes',
    save: 'Save and go on',
    saveButton: 'Save settings',
    saved: 'Settings saved.',
    nothing: 'There are no changes to save.',
    pending: 'There are changes not saved.',
  },
  summary: {
    calling_one:
      'Confirming keeps: calls from {{from}} to {{to}}, {{count}} attempt per case; with no answer, the next call {{retry}} minutes later.',
    calling_other:
      'Confirming keeps: calls from {{from}} to {{to}}, up to {{count}} attempts per case; with no answer, the next call {{retry}} minutes later.',
    devices_one:
      'Confirming keeps: location {{gps}}; {{count}} personal field reaches the tablets to find the household.',
    devices_other:
      'Confirming keeps: location {{gps}}; {{count}} personal fields reach the tablets to find the household.',
    gps: { off: 'not recorded', start_end: 'recorded at the start and end of each interview' },
    paperOnce: 'Confirming keeps: each paper form is keyed once.',
    paperDouble:
      'Confirming keeps: each paper form is keyed twice, by different people, and the differences are resolved.',
    assignment: {
      assigned: 'Confirming keeps: cases are handed out by a supervisor or by assignment rules.',
      pool: 'Confirming keeps: interviewers take free cases from an open pool.',
    },
    test: 'Confirming records that you tried the questionnaire in the preview of each mode.',
  },
  basics: {
    title: 'Time zone, languages and modes',
    help: 'They can be changed while the project is a draft. The list of steps follows the modes.',
    timezone: 'Time zone',
    languages: 'Languages',
    languagesHelp:
      'The main one comes first: the texts are written in it before they are translated.',
    languagesInvalid: 'Choose at least one language.',
    main: 'main',
    makeMain: 'Make main',
    removeLanguage: 'Remove {{name}}',
    addLanguage: '+ Add a language…',
    modes: 'Modes',
    modesRequired: 'Choose at least one mode.',
    saved: 'Saved.',
    fixed: 'Time zone {{timezone}} · languages {{languages}} · modes {{modes}}.',
    fixedHelp: 'Fieldwork has opened: these stay as they are.',
  },
  open: {
    ready: 'Every required step is done: fieldwork can open.',
    notReady: 'Fieldwork can open when these steps are done:',
    button: 'Open fieldwork',
    opened: 'Fieldwork is open: the project is active.',
    already: 'The project is {{status}}: fieldwork is not a draft any more.',
    confirm: {
      title: 'Open fieldwork of {{name}}?',
      starts: 'Opening it starts fieldwork:',
      mode: {
        CATI: 'the call queue serves cases to interviewers;',
        CAPI: 'devices download their cases and send the interviews;',
        CAWI: 'web links and the open link open the survey, and outreach can be sent;',
        PAPI: 'paper forms can be keyed.',
      },
      fixed:
        'These stay as they are: time zone {{timezone}}, languages {{languages}} and modes {{modes}}; the setup no longer changes them.',
      pending: 'Still to do, without stopping the opening:',
    },
    pending: {
      unassigned_one: '{{count}} case not assigned: nobody works on it until it is assigned.',
      unassigned_other:
        '{{count}} cases not assigned: nobody works on them until they are assigned.',
      unsentWaves_one:
        '{{count}} outreach not sent: no invitation goes out until “Send now” is pressed.',
      unsentWaves_other:
        '{{count}} outreach not sent: no invitation goes out until “Send now” is pressed.',
      startsLater:
        'The project’s dates start fieldwork on {{date}}; opened now, work can start today.',
    },
    next: {
      title: 'Next steps',
      send_one: 'Send the outreach ({{count}} not sent)',
      send_other: 'Send the outreach ({{count}} not sent)',
      assign_one: 'Assign the case not assigned',
      assign_other: 'Assign the {{count}} cases not assigned',
      follow: 'Follow fieldwork on the project’s page',
    },
  },
  banner: {
    text_one: 'Setup: {{count}} step left before fieldwork opens.',
    text_other: 'Setup: {{count}} steps left before fieldwork opens.',
    link: 'Continue the setup',
    ready: 'All set: fieldwork still has to be opened. Until then nobody can interview.',
    open: 'Go to open fieldwork',
  },
  activate: {
    missing: 'Setup steps not done yet:',
    confirm:
      'These setup steps are not done: {{steps}}. Activate the project anyway? Fieldwork starts at once, and the activation is recorded in the activity log.',
    confirmUnknown:
      'Some setup steps may not be done. Activate the project anyway? Fieldwork starts at once, and the activation is recorded in the activity log.',
  },
};
