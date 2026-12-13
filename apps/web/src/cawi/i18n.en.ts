/** Strings for web surveys (namespace `app`, key `cawi`). */
export const cawiEn = {
  settings: {
    title: 'Sending',
    lawfulBasis: 'Lawful basis for e-mailing this sample',
    lawfulHelp: 'Nothing is sent until one is chosen. Contacts who opted out are never e-mailed.',
    none: 'Not declared',
    bases: {
      consent: 'Consent',
      legitimate_interest: 'Legitimate interest',
      contract: 'Contract',
      public_task: 'Public task',
    },
    // What each basis means, under the select once one is chosen, and in the guide.
    basisMeaning: {
      consent:
        'The people agreed beforehand to be contacted for this, for instance when they signed up or in an earlier survey. Keep the proof of it.',
      legitimate_interest:
        'The organisation has a justified reason and the people would reasonably expect it, such as a satisfaction survey of its own users. Weigh it against their rights, in writing.',
      contract: 'Contacting them is part of a contract they hold with the organisation.',
      public_task:
        'A law or regulation gives the organisation a function that includes the survey, such as official statistics or a public body’s research.',
    },
    basisGuideTitle: 'Which one to choose?',
    basisGuideIntro:
      'The reason the project may contact its sample, one per channel. Your legal area decides it, preferably in writing:',
    basisGuideNotice:
      'The basis does not replace the information notice at the start of the questionnaire: who answers for the data, what it is for, that taking part is voluntary and how to use one’s rights.',
    basisGuideHint:
      'Usually: official statistics and public research rest on a public task, if a law gives it; market research or a commercial purpose needs consent, and in some countries the national do-not-call lists apply.',
    trackOpens: 'Measure when an e-mail is opened (invisible image)',
    trackOpensHelp:
      'Off: the funnel shows no opens, only clicks and starts. Some laws ask for consent for this kind of measurement, so turn it off unless you need it.',
    senderName: 'Sender name',
    senderHelp:
      'How the sender appears in the inbox. Left empty, the organisation’s name is used: an e-mail from someone unknown looks like spam.',
    completionMessage: 'Message when a respondent finishes',
    completionHelp: 'Leave empty for the default thank-you message in the survey’s language.',
    redirectUrl: 'Then go to (optional)',
    saved: 'Saved.',
  },
  templates: {
    title: 'E-mail wording',
    kind: 'E-mail',
    kinds: { invitation: 'Invitation', reminder: 'Reminder' },
    language: 'Language',
    subject: 'Subject',
    body: 'Text',
    help: 'Use {{case.<field>}} for sample data, {{link}} for the survey link, {{unsubscribe}} for the unsubscribe link, and {{project}} and {{org}} for the names of the project and the organisation. If some case has no value for a field, write the text that replaces it after |: {{fallback}}.',
    preview: 'Preview',
    previewCase: 'With the data of',
    emptyFields_one:
      'The example case has no {{fields}}: its e-mail would have a gap. Write the text that replaces it after |, for example {{example}}.',
    emptyFields_other:
      'The example case has no {{fields}}: its e-mail would have gaps. Write the text that replaces them after |, for example {{example}}.',
    fallbackWord: 'participant',
    default: 'Default wording',
    save: 'Save wording',
    saved: 'Wording saved.',
  },
  sms: {
    confirm:
      'Send “{{name}}” by SMS to {{recipients}} numbers? About {{estimatedSegments}} message segments (invitation and reminders), estimated cost {{estimatedCost}}.',
    confirmBig:
      'This wave writes to more than {{confirmAbove}} numbers ({{recipients}}). Are you sure you want to send it?',
  },
  links: {
    channel: 'How it reaches people',
    channels: { email: 'By e-mail', sms: 'By SMS', links: 'Personal links only' },
    channelHints: {
      email: 'Each case with an e-mail gets its invitation and reminders.',
      sms: 'Each mobile number gets a short message with its link; messages cost money.',
      links: 'A link per case; nothing is sent, you hand them out.',
    },
    channelTips: {
      sms: 'Each case with a mobile number (+country code) gets a short message with its link, inside the calling hours. Replying BAJA or STOP removes the number. Messages cost money: the cost is shown before sending.',
      links:
        'A link per case, e-mail or not; nothing is sent. Hand them out by SMS, WhatsApp, a letter…',
    },
    chip: 'Personal links',
    make: 'Make the links of {{name}}',
    makeShort: 'Make the links',
    made_one: '{{count}} personal link made.',
    made_other: '{{count}} personal links made.',
    sentBy: {
      email:
        'These are the links sent by e-mail. A revoked one no longer opens the survey nor gets reminders (nor goes out, if not sent yet); a later expiry gives that person more time.',
      sms: 'These are the links sent by SMS. A revoked one no longer opens the survey nor gets reminders (nor goes out, if not sent yet); a later expiry gives that person more time.',
    },
    show: 'Links',
    help: 'Each link opens the survey for its case only. Parameters added here go on every link.',
    params: 'Other parameters for every link (advanced, optional)',
    download: 'Download (CSV)',
    case: 'Case',
    url: 'Link',
    statuses: {
      notStarted: 'Not started',
      started: 'Started',
      completed: 'Completed',
      revoked: 'Revoked',
      expired: 'Expired',
    },
    expires: 'Links expire on (optional)',
    expiresHelp:
      'After that day the personal links no longer open the survey. Left empty, they expire 180 days after the outreach is sent. Each link can be changed later.',
    expireOn: 'Links expire on {{day}}',
    expiresCol: 'Expires',
    expiresOne: 'Expiry date of the link of {{id}}',
    expirySet: 'The link of {{id}} expires on {{day}}.',
    expiryCleared: 'The link of {{id}} no longer expires.',
    revokeOne: 'Revoke the link of {{id}}',
    revokeConfirm:
      'Revoke the link of {{id}}? It will no longer open the survey; its answers so far are kept.',
    revoked: 'The link of {{id}} was revoked.',
    secretShort: 'Treat these links like passwords.',
    secret:
      'Whoever has one opens that person’s survey, with their data. Hand each one only to its person; opening this list and downloading it are logged.',
    showOne: 'Show the link of {{id}}',
    hideOne: 'Hide the link of {{id}}',
    copyOne: 'Copy the link of {{id}}',
    copyFailed: 'The link could not be copied: show it and copy it by hand.',
    copiedOne: 'The link of {{id}} was copied.',
    /** The button that unfolds the link builder and the parameters typed by hand. */
    paramsOpen: 'Link parameters',
    actionsOne: 'Actions for the link of {{id}}',
    listOf: 'Personal links of {{name}}',
    changeExpiry: 'Change the expiry date…',
    expiryTitle: 'Expiry date of the link of {{id}}',
    expiryEmpty: 'Leave it empty so the link does not expire.',
    noExpiry: 'Never',
    showMore: 'Show 20 more ({{count}} left)',
    shown: '{{shown}} of {{total}} links',
  },
  waves: {
    title: 'Outreach',
    new: 'New outreach',
    filter: 'Only cases where (optional)',
    filterHelp: 'e.g. case.region == 2',
    reminders: 'Reminders after (days)',
    remindersHelp: 'Comma-separated, e.g. 3, 7',
    bouncesToCati: 'Move cases whose e-mail bounces to telephone interviewing',
    create: 'Create outreach',
    created: 'Outreach created. Send it when ready.',
    send: 'Send {{name}}',
    sendConfirm: 'Send now',
    confirmTitle: 'Send “{{name}}”',
    confirm_one: '“{{name}}” will be e-mailed now to {{count}} person.',
    confirm_other: '“{{name}}” will be e-mailed now to {{count}} people.',
    confirmSkipped_one:
      '{{count}} case is left out: {{noEmail}} without e-mail, {{optedOut}} opted out, {{suppressed}} on the do-not-e-mail list.',
    confirmSkipped_other:
      '{{count}} cases are left out: {{noEmail}} without e-mail, {{optedOut}} opted out, {{suppressed}} on the do-not-e-mail list.',
    confirmReminders_one: 'Whoever does not answer gets {{count}} reminder.',
    confirmReminders_other: 'Whoever does not answer gets {{count}} reminders.',
    confirmEmptyField_one:
      'Note: {{count}} case has no “{{field}}”, which the e-mail’s wording uses; its e-mail will have a gap. You can give it a replacement text in Project settings → Web.',
    confirmEmptyField_other:
      'Note: {{count}} cases have no “{{field}}”, which the e-mail’s wording uses; their e-mails will have a gap. You can give it a replacement text in Project settings → Web.',
    confirmFinal: 'Once sent, the outreach cannot be taken back.',
    queued_one: '{{count}} invitation queued.',
    queued_other: '{{count}} invitations queued.',
    skipped:
      'Left out: {{noEmail}} without e-mail, {{optedOut}} opted out, {{suppressed}} on the do-not-e-mail list.',
    status: { draft: 'Draft', sending: 'Sending', sent: 'Sent' },
    none: 'No outreach yet.',
    funnel: 'Funnel of {{name}}',
    steps: {
      sent: 'Sent',
      delivered: 'Delivered',
      opened: 'Opened (approximate)',
      clicked: 'Clicked',
      started: 'Started',
      completed: 'Completed',
      bounced: 'Bounced',
    },
    reminderCount_one: '{{count}} reminder sent',
    reminderCount_other: '{{count}} reminders sent',
    ofTotal: '{{n}} of {{total}}',
  },
  builder: {
    title: 'Build the link with questions already answered',
    help: 'Questions that take a link parameter are answered by the link: the answer is recorded, the question is not shown, and the logic follows it. Use it to segment (branch, group, panel) or to bring in what you already know about the person.',
    helpTerm: 'questions answered by the link',
    loading: 'Reading the questionnaire…',
    notPublished: 'Publish the questionnaire first: the link answers the published version.',
    none: 'No question of this questionnaire takes a link parameter.',
    noneTip: 'In the designer, open a question → Logic → Link parameter, and give it a name.',
    question: 'Question {{n}}',
    value: 'Value of ?{{param}}',
    pickValue: 'Choose a value',
    textNote:
      'Free text, up to {{max}} characters. It travels in the address (browser history, forwarded messages): do not put sensitive personal data in it; for data of each person use personal links with the sample.',
    add: 'Add a question',
    pending: 'Filled in by another system (the address ends ?{{param}}=<{{param}}>)',
    pendingNote:
      'The part between < > is a placeholder: the system that hands out the link replaces it with each value (already URL-encoded) before sending the person to it.',
    result: 'Link',
    copyOf: 'Copy the link of {{name}}',
    shortTitle: 'Short link, nothing in the address',
    shortHelp:
      'Makes a link that already holds these answers, kept on our side: the respondent sees nothing but a short address. Each press makes a new link. A system can do the same by sending the answers as plain JSON (see the API).',
    shortMake: 'Make short link',
    shortError: 'Could not make the link.',
    copied: 'Copied.',
    test: 'Try it',
    hidden:
      'The respondent does not see these questions; a value the question does not accept is ignored and the question is asked.',
    problems: {
      notAnOption: 'That is not one of the question’s answers: the survey would ignore it and ask.',
      outOfRange: 'Outside the scale of the question: the survey would ignore it and ask.',
      notANumber: 'It has to be a number.',
      tooLong: 'Longer than the question allows.',
      notADate: 'Write the date as YYYY-MM-DD.',
      badFormat:
        'It does not have the format the question asks for: the survey would ignore it and ask.',
    },
    segmentTitle: 'One link per segment',
    segmentHelp:
      'Makes a link for each answer of a question (the other parameters above go on all of them), to hand each group its own.',
    segmentBy: 'Segment by',
    segmentNone: 'Do not segment',
    segment: 'Segment',
  },
  openLink: {
    title: 'Open link',
    help: 'Anyone with the link can answer once per browser; answers are not tied to a case.',
    active: 'Open link active',
    url: 'Link',
  },
  suppressions: {
    title: 'Do-not-e-mail list ({{count}})',
    reasons: { hard_bounce: 'bounced', complaint: 'complaint', unsubscribe: 'unsubscribed' },
  },
};
