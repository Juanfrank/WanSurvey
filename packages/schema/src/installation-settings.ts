import { z } from 'zod';

/**
 * Settings of the installation that used to be environment variables only and are now edited in
 * the app (Administración › Ajustes de la instalación). The environment variable stays as the
 * default and, for the limits marked `ceiling`, as the most the app may set. A saved value
 * overrides it within a minute in the API and the worker, without a restart.
 */
export const INSTALLATION_GROUPS = [
  'organisation',
  'messaging',
  'data',
  'sessions',
  'limits',
  'contacts',
] as const;
export type InstallationGroup = (typeof INSTALLATION_GROUPS)[number];

/** `text`: free text; `int` and `number`: within `min`..`max` (`max` the env value with `ceiling`). */
export interface InstallationSettingSpec {
  /** The environment variable that gives the default. */
  env: string;
  group: InstallationGroup;
  kind: 'text' | 'int' | 'number';
  min?: number;
  max?: number;
  /** The environment variable is also the most the app may set. */
  ceiling?: boolean;
}

/** A sender as SMTP takes it: an address, or a name with the address in angle brackets. */
const MAIL_FROM_RE =
  /^(?:[^<>]*<\s*[^<>@\s]+@[^<>@\s]+\.[^<>@\s]+\s*>|[^<>@\s]+@[^<>@\s]+\.[^<>@\s]+)$/;

export const INSTALLATION_SETTINGS = {
  orgName: { env: 'ORG_NAME', group: 'organisation', kind: 'text', max: 200 },
  privacyContact: { env: 'PRIVACY_CONTACT', group: 'organisation', kind: 'text', max: 200 },
  appHolder: { env: 'APP_HOLDER', group: 'organisation', kind: 'text', max: 200 },
  mailFrom: { env: 'MAIL_FROM', group: 'messaging', kind: 'text', max: 200 },
  smsFrom: { env: 'SMS_FROM', group: 'messaging', kind: 'text', max: 50 },
  smsPricePerSegment: {
    env: 'SMS_PRICE_PER_SEGMENT',
    group: 'messaging',
    kind: 'number',
    min: 0,
    max: 1_000_000,
  },
  smsConfirmAbove: {
    env: 'SMS_CONFIRM_ABOVE',
    group: 'messaging',
    kind: 'int',
    min: 0,
    max: 10_000_000,
  },
  exportRetentionDays: {
    env: 'EXPORT_RETENTION_DAYS',
    group: 'data',
    kind: 'int',
    min: 1,
    max: 3650,
  },
  sessionIdleMinutes: {
    env: 'SESSION_IDLE_MINUTES',
    group: 'sessions',
    kind: 'int',
    min: 5,
    max: 720,
  },
  sessionAbsoluteHours: {
    env: 'SESSION_ABSOLUTE_HOURS',
    group: 'sessions',
    kind: 'int',
    min: 1,
    max: 168,
  },
  reauthMaxAgeMinutes: {
    env: 'REAUTH_MAX_AGE_MINUTES',
    group: 'sessions',
    kind: 'int',
    min: 1,
    max: 60,
  },
  loginLockAfter: { env: 'LOGIN_LOCK_AFTER', group: 'sessions', kind: 'int', min: 3, max: 20 },
  loginLockMinutes: {
    env: 'LOGIN_LOCK_MINUTES',
    group: 'sessions',
    kind: 'int',
    min: 1,
    max: 1440,
  },
  offlineSigninDays: {
    env: 'OFFLINE_SIGNIN_DAYS',
    group: 'sessions',
    kind: 'int',
    min: 1,
    max: 30,
  },
  openLinkDailyStarts: {
    env: 'OPEN_LINK_DAILY_STARTS',
    group: 'limits',
    kind: 'int',
    min: 1,
    ceiling: true,
  },
  importMaxRows: { env: 'IMPORT_MAX_ROWS', group: 'limits', kind: 'int', min: 1, ceiling: true },
  importMaxMb: { env: 'IMPORT_MAX_MB', group: 'limits', kind: 'int', min: 1, ceiling: true },
  geocodeMax: { env: 'GEOCODE_MAX', group: 'limits', kind: 'int', min: 1, ceiling: true },
  geocoderEmail: { env: 'GEOCODER_EMAIL', group: 'contacts', kind: 'text', max: 200 },
  vapidSubject: { env: 'VAPID_SUBJECT', group: 'contacts', kind: 'text', max: 200 },
} as const satisfies Record<string, InstallationSettingSpec>;

export type InstallationKey = keyof typeof INSTALLATION_SETTINGS;
export const INSTALLATION_KEYS = Object.keys(INSTALLATION_SETTINGS) as InstallationKey[];

/** Whether the key is one of the installation's settings (and not, say, `__proto__`). */
export const isInstallationKey = (k: string): k is InstallationKey =>
  Object.prototype.hasOwnProperty.call(INSTALLATION_SETTINGS, k);

const text = (max: number) => z.string().trim().min(1).max(max);
const int = (min: number, max?: number) => {
  const n = z.number().int().min(min);
  return max === undefined ? n.max(Number.MAX_SAFE_INTEGER) : n.max(max);
};

/** Each setting's own rule (the ceilings are checked by the server against the environment). */
export const InstallationValueSchemas = {
  orgName: text(200),
  privacyContact: text(200),
  appHolder: text(200),
  mailFrom: text(200).regex(MAIL_FROM_RE, 'An address, or a name and <address>'),
  smsFrom: text(50),
  smsPricePerSegment: z.number().min(0).max(1_000_000),
  smsConfirmAbove: int(0, 10_000_000),
  exportRetentionDays: int(1, 3650),
  sessionIdleMinutes: int(5, 720),
  sessionAbsoluteHours: int(1, 168),
  reauthMaxAgeMinutes: int(1, 60),
  loginLockAfter: int(3, 20),
  loginLockMinutes: int(1, 1440),
  offlineSigninDays: int(1, 30),
  openLinkDailyStarts: int(1),
  importMaxRows: int(1),
  importMaxMb: int(1),
  geocodeMax: int(1),
  geocoderEmail: z.string().trim().max(200).pipe(z.email()),
  vapidSubject: text(200).regex(/^(mailto:|https:)/, 'Starts with mailto: or https:'),
} satisfies Record<InstallationKey, z.ZodType>;

/** The values saved in the app: only those set. */
export type InstallationValues = {
  [K in InstallationKey]?: z.output<(typeof InstallationValueSchemas)[K]>;
};

/** Empty text counts as not set: the default of the deployment applies again. */
const clearable = <T extends z.ZodType>(s: T) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? null : v), s.nullable());

/**
 * A change of the settings: only the keys given change; `null` (or empty text) clears the value
 * saved, so the environment's default applies again. Any other key is refused.
 */
export const InstallationSettingsPatch = z.strictObject(
  Object.fromEntries(
    INSTALLATION_KEYS.map((k) => [k, clearable(InstallationValueSchemas[k]).optional()]),
  ),
) as unknown as z.ZodType<InstallationSettingsPatch, Record<string, unknown>>;
export type InstallationSettingsPatch = {
  [K in InstallationKey]?: InstallationValues[K] | null;
};
