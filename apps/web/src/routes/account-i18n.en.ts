/** The account page's words (the person's own sessions) and the dialog that asks to sign in again. */
export const accountEn = {
  title: 'Your account',
  open: 'Your account and sessions',
  sessions: {
    title: 'Where you are signed in',
    intro:
      'Your sessions in this organisation. If you see one you do not recognise, sign it out and tell your administrator.',
    device: '{{browser}} on {{os}}',
    unknownBrowser: 'Unknown browser',
    unknownOs: 'unknown system',
    thisOne: 'This session',
    signedIn: 'Signed in {{when}}',
    lastSeen: 'Last used {{when}}',
    microsoft: 'With Microsoft',
    password: 'With a password',
    signOut: 'Sign out',
    signOutNamed: 'Sign out the session of {{device}}',
    signOutOthers: 'Sign out everywhere else',
    confirmOthersTitle: 'Sign out everywhere else?',
    confirmOthers:
      'Every other session of yours in this organisation ends now: those devices go back to the sign-in page. This one stays signed in.',
    confirmOne: 'The session of {{device}} ends now: that device goes back to the sign-in page.',
    confirmThis: 'This is the session you are using: you will be signed out here.',
    none: 'No other sessions.',
    othersEnded_one: '{{count}} other session ended.',
    othersEnded_other: '{{count}} other sessions ended.',
    ended: 'Session ended.',
  },
  reauth: {
    title: 'Confirm it is you',
    intro: 'This is a sensitive action: sign in again to go ahead.',
    password: 'Password',
    code: 'Authentication code',
    submit: 'Confirm',
    microsoftIntro:
      'This is a sensitive action: sign in again with your Microsoft account. A window opens for it; the action goes ahead when you are done.',
    microsoft: 'Continue with Microsoft',
    waiting: 'Waiting for the Microsoft window… Finish signing in there.',
    done: 'Done. You can close this window.',
    failed: 'The sign-in again did not go through. You can close this window and try again.',
    errors: {
      reauth_not_fresh:
        'Microsoft did not ask for your credentials again. Try again; if it keeps happening, ask your administrator to add the auth_time claim to the WanSurvey app registration.',
      reauth_wrong_account: 'You signed in with another Microsoft account than this session’s.',
      reauth_session_changed: 'Your session changed meanwhile. Reload the page and try again.',
      mfa_required:
        'Microsoft did not report multi-factor authentication, which your role needs. Ask your organisation to require it.',
      generic: 'The sign-in again did not go through. Try again.',
    },
  },
};
