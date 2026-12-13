import i18next from 'i18next';

/**
 * Dates, times and numbers in the organisation's regional format (a BCP 47 locale such as
 * es-PE or en-GB: decimal and thousands separators, day before or after the month, 24 or 12
 * hours), apart from the interface language. With none chosen they follow the interface
 * language (not the browser's), as they always did.
 */
const lang = (): string => {
  // `language` is unset until i18next has started, whatever its type says.
  const started: { resolvedLanguage?: string; language?: string } = i18next;
  return started.resolvedLanguage ?? started.language ?? 'es';
};

let regional: string | null = null;

/** The organisation's regional format, from the session (AppLayout); null: none. */
export function setFormatLocale(locale: string | null | undefined) {
  regional = locale || null;
}

/** The chosen regional format, or null when dates and numbers follow the language. */
export const chosenFormatLocale = () => regional;

/**
 * The locale numbers and dates written in figures (31/12/2026, 14:05, 1.234,5) are written in;
 * `ui`, the language they follow when no format is chosen (the interface's by default).
 */
export const locale = (ui: string = lang()) => regional ?? ui;

/**
 * The locale of dates written with words (jueves, 26 de noviembre): the interface language,
 * with the region and the clock (24 or 12 hours) of the regional format. Month and day names
 * stay in the language people read; the regional format alone would put them in its own.
 */
export function wordsLocale(ui: string = lang()): string {
  if (!regional) return ui;
  try {
    const r = new Intl.Locale(regional);
    if (r.language === new Intl.Locale(ui).language) return regional;
    const { hourCycle } = new Intl.DateTimeFormat(regional, { hour: 'numeric' }).resolvedOptions();
    return new Intl.Locale(ui, {
      ...(r.region ? { region: r.region } : {}),
      ...(hourCycle ? { hourCycle } : {}),
    }).toString();
  } catch {
    return ui;
  }
}

export const dateTime = (d: string | number | Date, timeZone?: string) =>
  new Date(d).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short', timeZone });

/** A day in figures: 31/12/2026 (es-PE), 12/31/2026 (en-US). */
export const dateOnly = (d: string | number | Date, timeZone?: string) =>
  new Date(d).toLocaleDateString(locale(), { dateStyle: 'short', timeZone });

/**
 * A moment written out in full, in a given time zone: «jueves, 26 de noviembre de 2026, 20:24».
 * Next to a native date or time picker, whose format follows the browser's locale (11/26/2026,
 * 08:24 PM in an English browser) rather than the interface language, so the day, the month
 * and the hour are never in doubt.
 */
export const dateTimeFull = (d: string | number | Date, timeZone?: string) =>
  new Date(d).toLocaleString(wordsLocale(), { dateStyle: 'full', timeStyle: 'short', timeZone });

export const timeOnly = (d: string | number | Date) =>
  new Date(d).toLocaleTimeString(locale(), { timeStyle: 'short' });

/** The time with its seconds (14:05:09): for what can happen twice in a minute. */
export const timeSeconds = (d: string | number | Date) =>
  new Date(d).toLocaleTimeString(locale(), { timeStyle: 'medium' });

export const number = (n: number, digits = 0) =>
  n.toLocaleString(locale(), { maximumFractionDigits: digits, minimumFractionDigits: digits });

/** A file size in the regional format: 12,3 KB / 1.5 MB / 2.1 GB. */
export function fileSize(bytes: number) {
  if (bytes < 1024) return `${number(bytes)} B`;
  if (bytes < 1024 * 1024) return `${number(bytes / 1024, 1)} KB`;
  if (bytes < 1024 ** 3) return `${number(bytes / (1024 * 1024), 1)} MB`;
  return `${number(bytes / 1024 ** 3, 1)} GB`;
}

/** A day as the platform writes it by default (8/12/2026), in the regional format. */
export const dayPlain = (d: string | number | Date) => new Date(d).toLocaleDateString(locale());

/** A moment as the platform writes it by default (8/12/2026, 14:05:09), in the regional format. */
export const dateTimePlain = (d: string | number | Date) => new Date(d).toLocaleString(locale());

/**
 * A calendar day written as YYYY-MM-DD (no time zone of its own) in the regional format. Read
 * at noon UTC and written in UTC, so it never slips to the day before or after.
 */
export const calendarDay = (d: string) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString(locale(), { timeZone: 'UTC' });

/** A calendar day (YYYY-MM-DD) as day and month in words (28 nov), in the interface language. */
export const dayMonth = (d: string) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString(wordsLocale(), {
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  });
