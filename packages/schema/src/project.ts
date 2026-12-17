import { SetupProgress } from './setup.js';
import { z } from 'zod';
import { CatiSettings } from './cati.js';
import { EarlyExitSettings } from './exit-reasons.js';
import { CaseExpiry, caseExpiryOf } from './case-expiry.js';

/** How cases reach interviewers: handed out by a supervisor or rules, or claimed from a pool. */
export const ASSIGNMENT_MODES = ['assigned', 'pool'] as const;
export type AssignmentMode = (typeof ASSIGNMENT_MODES)[number];

export const CapiSettings = z.object({
  /** Record the device's location at the start and end of each interview. */
  gps: z.enum(['off', 'start_end']).default('off'),
  /** Shown to interviewers before the location is recorded. */
  gpsNotice: z.string().max(1000).default(''),
  /**
   * Personal sample fields needed to reach the household (its address): shown to the
   * interviewer in face-to-face interviews and kept in the device's copy. Any other personal
   * field reaches an interviewer only where the questionnaire shows it (`{{case.first_name}}`).
   */
  fieldworkFields: z.array(z.string().min(1).max(64)).max(50).default([]),
  /** The case's addresses (contacts of type address), likewise. */
  fieldworkAddress: z.boolean().default(false),
  /**
   * Visits without an interview a case may have: the one that reaches it closes the case with
   * the final disposition of its history, unless the household asked for an appointment (as the
   * telephone's `maxAttempts`, counted apart from the calls).
   */
  maxVisits: z.number().int().min(1).max(20).default(3),
});
export type CapiSettings = z.infer<typeof CapiSettings>;

/**
 * Recording of interviews for quality review (ADR 0001, decision 5). Off by default: nothing is
 * recorded until a project turns it on, and then only with the respondent's consent, asked at
 * the start of each interview with this text.
 */
export const AudioSettings = z.object({
  enabled: z.boolean().default(false),
  /** Share of the interviews recorded, drawn on the server for each interview. */
  samplePercent: z.number().int().min(1).max(100).default(10),
  /** What the respondent is told and asked; required to turn recording on. */
  consentText: z.string().max(2000).default(''),
  /** Raised whenever the wording changes, and kept with each consent given. */
  consentVersion: z.number().int().min(1).max(10_000).default(1),
  /** Days the recordings are kept after the interview is approved or rejected. */
  retentionDays: z.number().int().min(1).max(3650).default(90),
});
/** What is accepted when a project changes its recording settings. */
export const AudioSettingsInput = AudioSettings.refine(
  (a) => !a.enabled || a.consentText.trim().length >= 20,
  { message: 'The consent wording is needed to turn recording on', path: ['consentText'] },
);
export type AudioSettings = z.infer<typeof AudioSettings>;

/**
 * Whether a questionnaire must carry an information notice before it can be published: a text with
 * the role "consent" (who answers for the data, what it is for, that taking part is voluntary,
 * how to use one's rights) followed by the question that accepts or refuses, which ends the
 * interview as a refusal. The notice is an ordinary part of the questionnaire, so it is
 * translated, previewed, printed on paper and exported as any other item.
 */
export const NoticeSettings = z.object({
  required: z.boolean().default(false),
  /**
   * The age under which people do not take part: when set, every questionnaire must screen by age
   * (a question about age that ends the interview as not eligible) before it can be published.
   * Null: no age screening is required.
   */
  minAge: z.number().int().min(5).max(30).nullable().default(null),
});
export type NoticeSettings = z.infer<typeof NoticeSettings>;

/** Legal grounds for e-mailing a sample (W4); nothing is sent until one is declared. */
export const LAWFUL_BASES = ['consent', 'legitimate_interest', 'contract', 'public_task'] as const;
export type LawfulBasis = (typeof LAWFUL_BASES)[number];

/**
 * The lawful basis on which the project contacts the sample by telephone and visits it in person
 * (e-mail and SMS have theirs in the web settings). Nothing is called or downloaded to a device
 * until the one for that channel is declared; null is "not declared".
 */
export const ContactBasisSettings = z.object({
  phone: z.enum(LAWFUL_BASES).nullable().default(null),
  visit: z.enum(LAWFUL_BASES).nullable().default(null),
});
export type ContactBasisSettings = z.infer<typeof ContactBasisSettings>;

/** The channel a mode of interviewing contacts people through, when it contacts them at all. */
export const contactChannelOf = (mode: string): 'phone' | 'visit' | null =>
  mode === 'CATI' ? 'phone' : mode === 'CAPI' ? 'visit' : null;

const Hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);

/** How the web survey looks to respondents: colours, type, corners and the project logo. */
export const CawiTheme = z.object({
  /** Buttons, selected answers and links; shades are derived from it. */
  primary: Hex.default('#0050dd'),
  /** The page behind the questions. */
  background: Hex.default('#f8fafc'),
  font: z.enum(['sans', 'system', 'serif']).default('sans'),
  corners: z.enum(['rounded', 'square', 'pill']).default('rounded'),
  /** Where the project logo goes in the header, or not shown. */
  logo: z.enum(['left', 'center', 'hidden']).default('left'),
  /** What screen readers say for the logo (the organisation); empty when it is named beside it. */
  logoAlt: z.string().trim().max(150).default(''),
});
export type CawiTheme = z.infer<typeof CawiTheme>;

export const CawiSettings = z.object({
  lawfulBasis: z.enum(LAWFUL_BASES).nullable().default(null),
  /**
   * Whether e-mails carry an invisible image that tells when a message was opened. Off: the funnel
   * shows no opens (the personal link still counts the click and the start). Off by default
   * (privacy by default): some laws ask for consent or another lawful basis for it.
   */
  trackOpens: z.boolean().default(false),
  /** Shown as the sender of invitations ("Encuesta de hogares <…>"). */
  senderName: z.string().max(100).default(''),
  /** Shown when a respondent finishes; a default message when empty. */
  completionMessage: z.string().max(2000).default(''),
  /** Where respondents go after finishing (optional). */
  redirectUrl: z.union([z.literal(''), z.url({ protocol: /^https?$/ })]).default(''),
  theme: CawiTheme.default(CawiTheme.parse({})),
});
export type CawiSettings = z.infer<typeof CawiSettings>;

export const PapiSettings = z.object({
  /** Every paper form is keyed twice, by different clerks, and differences are resolved (P3). */
  doubleEntry: z.boolean().default(false),
});
export type PapiSettings = z.infer<typeof PapiSettings>;

/** Fraud-risk signals (ADR 0001): thresholds and the weight each fired flag adds to the score. */
export const RiskSettings = z.object({
  /** A question answered in less than this share of the project's median time is "short". */
  shortPageFraction: z.number().min(0.01).max(1).default(0.25),
  /** An interview is flagged when at least this share of its timed questions were short. */
  shortPageShare: z.number().min(0.05).max(1).default(0.5),
  /** Interviews of one interviewer started within this many metres of each other... */
  clusterMetres: z.number().int().min(5).max(5000).default(50),
  /** ...at least this many (this one included) are a position cluster. */
  clusterMinInterviews: z.number().int().min(2).max(100).default(4),
  /** Farther than this from the case's geocoded address is flagged; null: not checked. */
  farFromAddressMetres: z.number().int().min(50).max(100_000).nullable().default(null),
  /**
   * A face-to-face interview whose end is farther than this from its start (beyond the fixes'
   * accuracy) is flagged; null: not checked.
   */
  movedMetres: z.number().int().min(50).max(100_000).nullable().default(500),
  /**
   * An interview whose answers match one of the same interviewer's other interviews (same
   * questionnaire version) on more than this share (%) of the questions is a near duplicate
   * (Kuriakose and Robbins: 85); 100: not checked.
   */
  nearDuplicatePercent: z.number().int().min(50).max(100).default(85),
  weights: z
    .object({
      speeding: z.number().int().min(0).max(100).default(30),
      straightlining: z.number().int().min(0).max(100).default(20),
      shortPages: z.number().int().min(0).max(100).default(25),
      positionCluster: z.number().int().min(0).max(100).default(35),
      farFromAddress: z.number().int().min(0).max(100).default(30),
      positionMoved: z.number().int().min(0).max(100).default(20),
      nearDuplicate: z.number().int().min(0).max(100).default(35),
    })
    .prefault({}),
});
export type RiskSettings = z.infer<typeof RiskSettings>;

export const ReviewSettings = z.object({
  risk: RiskSettings.default(RiskSettings.parse({})),
  /** Share of each interviewer's completes picked at random for review (R2). */
  samplePercent: z.number().int().min(0).max(100).default(10),
  /**
   * Interviews of each interviewer in the review sample at least: their first submissions
   * join it until they have this many there, so nobody goes unreviewed because the random
   * share missed their few interviews; 0: the random share only.
   */
  sampleMinPerInterviewer: z.number().int().min(0).max(100).default(2),
  /** Faster than this per answered question is flagged as speeding. */
  speedingMsPerQuestion: z.number().int().min(0).max(600_000).default(1500),
  /**
   * A complete interview shorter than this share (%) of the median length of the same version
   * and mode is flagged as speeding, once there are enough completes to compare with (the
   * time per question above counts until then, and for other results); 0: only the time per question.
   */
  speedingMedianPercent: z.number().int().min(0).max(100).default(40),
  /** The same answer on at least this many grid rows (or consecutive items) is straight-lining. */
  straightlineMinItems: z.number().int().min(2).max(100).default(5),
  /** A rejected interview sends its case back to be interviewed again. */
  rejectReopensCase: z.boolean().default(true),
});
export type ReviewSettings = z.infer<typeof ReviewSettings>;

export const FieldworkSettings = z.object({
  /** Completed interviews the project aims for; the dashboard shows progress against it. */
  targetCompletes: z.number().int().min(0).max(10_000_000).nullable().default(null),
  /**
   * Days a case may stay with an interviewer after assignment; when they pass without a
   * final result the case closes as EXPIRED. Null: cases do not expire.
   */
  caseExpiryDays: z.number().int().min(1).max(3650).nullable().default(null),
  /**
   * The same deadline in hours (the area's 48 hours). When set it is the one that counts; the
   * days setting is kept for projects that already use it.
   */
  caseExpiryHours: z.number().int().min(1).max(87_600).nullable().default(null),
  /**
   * The deadline with its starting point, business days and time of day (`case-expiry.ts`).
   * When set it is the one that counts, and the two above are kept only for projects set up
   * before it; read the deadline with `caseExpiryOf`.
   */
  caseExpiry: CaseExpiry.nullable().default(null),
  /** Planned first and last day of fieldwork (project time zone): the dashboard's pace. */
  startsOn: z.iso.date().nullable().default(null),
  endsOn: z.iso.date().nullable().default(null),
});
export type FieldworkSettings = z.infer<typeof FieldworkSettings>;

/**
 * The deadline as plain hours from the assignment, for clients that only know that (older
 * device apps, the integration API); null when cases do not expire or the deadline is not one.
 */
export const caseExpiryHours = (
  f: Pick<FieldworkSettings, 'caseExpiryDays' | 'caseExpiryHours'> &
    Partial<Pick<FieldworkSettings, 'caseExpiry'>>,
) => {
  const e = caseExpiryOf(f);
  return e && e.from === 'assigned' && e.unit === 'hours' && e.dayKind === 'calendar'
    ? e.amount
    : null;
};

/** Channels a person can be contacted through (the modes of a questionnaire). */
export const CONTACT_CHANNELS = ['CATI', 'CAPI', 'CAWI', 'PAPI'] as const;

/** Rules about contacting people again (ADR 0002). */
export const ContactRules = z.object({
  exclusion: z
    .object({
      /** A person with a participation in the last N days is not loaded or called; null: off. */
      days: z.number().int().min(1).max(3650).nullable().default(null),
      /** Which channels' participations count; a person surveyed in another one is not excluded. */
      channels: z
        .array(z.enum(CONTACT_CHANNELS))
        .max(4)
        .default([...CONTACT_CHANNELS]),
    })
    .default({ days: null, channels: [...CONTACT_CHANNELS] }),
  noContact: z
    .object({
      /** How long a "do not contact" entry made in a call lasts; null: permanent. */
      defaultDays: z.number().int().min(1).max(36_500).nullable().default(null),
    })
    .default({ defaultDays: null }),
});
export type ContactRules = z.infer<typeof ContactRules>;

/** Approval before a questionnaire is published (who approves and in how many steps comes later). */
export const PublishApprovalSettings = z.object({
  /** A draft needs to be approved, by someone other than who asks, before it can be published. */
  required: z.boolean().default(false),
});
export type PublishApprovalSettings = z.infer<typeof PublishApprovalSettings>;

/** A saved rule that leaves out rows when a list is loaded: an expression over the row's data. */
export const CleaningRule = z.object({
  id: z.string().regex(/^[a-z0-9_-]{1,40}$/),
  name: z.string().trim().min(1).max(100),
  /** Over `case.*` (the columns of the file), like the assignment rules; true leaves the row out. */
  expression: z.string().trim().min(1).max(500),
  enabled: z.boolean().default(true),
});
export type CleaningRule = z.infer<typeof CleaningRule>;

/** What is done to a list as it is loaded, before its rows become cases (or frame units). */
export const CleaningSettings = z.object({
  rules: z.array(CleaningRule).max(50).default([]),
  /** Fields (sample fields, or `phone` / `email`) that identify the same person twice in a file. */
  duplicateFields: z.array(z.string().trim().min(1).max(64)).max(5).default([]),
  /** `warn` reports the repeats; `exclude` also leaves them out (the first one is kept). */
  duplicateAction: z.enum(['warn', 'exclude']).default('warn'),
  normalize: z
    .object({
      /** Text columns: no double spaces, no spaces at the ends, no invisible characters. */
      spaces: z.boolean().default(true),
      /** And no symbols other than letters, digits, spaces and . , ' - (names, mostly). */
      symbols: z.boolean().default(false),
    })
    .default({ spaces: true, symbols: false }),
});
export type CleaningSettings = z.infer<typeof CleaningSettings>;

/**
 * How interviews and cases are classified for the AAPOR outcome rates (`finalDisposition`,
 * `interviewOutcome`) and the rates report.
 */
export const OutcomeSettings = z
  .object({
    /**
     * An interview that reached its end with at least this share of its applicable questions
     * answered is complete (1.1).
     */
    completeShare: z.number().min(0.01).max(1).default(0.8),
    /** With at least this share it is partial (1.2); below it, a break-off (2.12). */
    partialShare: z.number().min(0).max(1).default(0.5),
    /**
     * e: the share of the cases of unknown eligibility (3.x) estimated to be eligible, for RR3,
     * RR4, REF2 and CON2. Null: estimated from the resolved cases, eligible / (eligible +
     * not eligible).
     */
    eligibilityRate: z.number().min(0).max(1).nullable().default(null),
  })
  .refine((o) => o.partialShare <= o.completeShare, {
    message: 'The partial threshold cannot be above the complete one',
    path: ['partialShare'],
  });
export type OutcomeSettings = z.infer<typeof OutcomeSettings>;

export const RetentionSettings = z.object({
  /**
   * Days after a case is finished (or withdrawn) when its personal data is removed: personal
   * sample fields, contacts, personal answers, notes and e-mail addresses. Null keeps it.
   */
  anonymiseAfterDays: z.number().int().min(1).max(3650).nullable().default(null),
});
export type RetentionSettings = z.infer<typeof RetentionSettings>;

export const FUNCTION_KEYS = ['F1', 'F2', 'F3', 'F4', 'F6', 'F7', 'F8', 'F9', 'F10'] as const;
/** Ctrl+N, Ctrl+T and Ctrl+W belong to the browser: a page cannot take them over. */
export const RESERVED_LETTERS = ['n', 't', 'w'] as const;
const Letter = z
  .string()
  .regex(/^[a-z]$/)
  .refine((l) => !(RESERVED_LETTERS as readonly string[]).includes(l), {
    message: 'The browser keeps this key',
  });

/**
 * Interviewer keyboard shortcuts (A11): the keys for don't know and refused, and the letters
 * used with Ctrl (⌘ on Mac) for a note, the section navigator and pause.
 */
export const ShortcutSettings = z
  .object({
    dontKnow: z.enum(FUNCTION_KEYS).default('F7'),
    refused: z.enum(FUNCTION_KEYS).default('F8'),
    note: Letter.default('m'),
    navigator: Letter.default('g'),
    pause: Letter.default('p'),
  })
  .refine((s) => s.dontKnow !== s.refused, { message: 'Use different keys', path: ['refused'] })
  .refine((s) => new Set([s.note, s.navigator, s.pause]).size === 3, {
    message: 'Use different letters',
    path: ['pause'],
  });
export type ShortcutSettings = z.infer<typeof ShortcutSettings>;
export const DEFAULT_SHORTCUTS: ShortcutSettings = ShortcutSettings.parse({});

/** Per-project settings, stored as jsonb on `projects.settings`. Missing keys take defaults. */
export const ProjectSettings = z.object({
  /**
   * Interviewers with `pii.view` see the personal data of their own cases without asking;
   * the first view of each case is recorded in the audit log.
   */
  revealToInterviewers: z.boolean().default(true),
  /** `pool`: unassigned cases are open to every interviewer, and the first to claim one holds it. */
  assignmentMode: z.enum(ASSIGNMENT_MODES).default('assigned'),
  /** Telephone interviewing: calling hours, attempts and retry delays. */
  cati: CatiSettings.default(CatiSettings.parse({})),
  earlyExit: EarlyExitSettings.default(EarlyExitSettings.parse({})),
  publishApproval: PublishApprovalSettings.default(PublishApprovalSettings.parse({})),
  cleaning: CleaningSettings.default(CleaningSettings.parse({})),
  contactRules: ContactRules.default(ContactRules.parse({})),
  /** Face-to-face interviewing on devices. */
  capi: CapiSettings.default(CapiSettings.parse({})),
  audio: AudioSettings.default(AudioSettings.parse({})),
  /** Lawful basis for calling and visiting the sample. */
  contactBasis: ContactBasisSettings.default(ContactBasisSettings.parse({})),
  /** Information notice before the first question (all channels). */
  notice: NoticeSettings.default(NoticeSettings.parse({})),
  /** Web surveys by e-mail. */
  cawi: CawiSettings.default(CawiSettings.parse({})),
  /** Paper forms keyed by data-entry clerks. */
  papi: PapiSettings.default(PapiSettings.parse({})),
  /** Answer review (slice 11). */
  review: ReviewSettings.default(ReviewSettings.parse({})),
  /** Targets for the dashboard (slice 12). */
  fieldwork: FieldworkSettings.default(FieldworkSettings.parse({})),
  /** Personal data retention (slice 13). */
  retention: RetentionSettings.default(RetentionSettings.parse({})),
  /** Thresholds of complete and partial interviews, and the eligibility rate of the outcome rates. */
  outcomes: OutcomeSettings.default(OutcomeSettings.parse({})),
  /** Interviewer keyboard shortcuts (slice 13). */
  shortcuts: ShortcutSettings.default(DEFAULT_SHORTCUTS),
  /** The setup wizard's confirmations and skipped steps (ADR 0003). */
  setup: SetupProgress.default(SetupProgress.parse({})),
});
export type ProjectSettings = z.infer<typeof ProjectSettings>;

/** Settings with defaults filled in, from whatever is stored. */
export function projectSettings(stored: unknown): ProjectSettings {
  const parsed = ProjectSettings.safeParse(stored ?? {});
  return parsed.success ? parsed.data : ProjectSettings.parse({});
}
