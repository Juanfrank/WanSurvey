/**
 * The checks of the `email` and `phone` text formats, shared by the engine, the case import and
 * the link builder so that they cannot drift apart.
 */

/** Linear: the labels of the domain cannot hold dots, so they cannot overlap. */
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

/**
 * Digits with the separators people write: spaces, hyphens, dots, slashes and brackets, after an
 * optional leading +. "809-555-1234", "(809) 555 1234" and "+1 809.555.1234" all pass.
 */
const PHONE_CHARS = /^\+?[\d\s\-()./]{1,25}$/;
/** From a short local number to the longest international one (E.164: 15 digits). */
const PHONE_DIGITS = { min: 6, max: 15 };

function isPhone(text: string): boolean {
  if (!PHONE_CHARS.test(text)) return false;
  const digits = text.replace(/\D/g, '').length;
  return digits >= PHONE_DIGITS.min && digits <= PHONE_DIGITS.max;
}

/** Whether a text fits the given format (`email` or `phone`). */
export function matchesTextFormat(format: 'email' | 'phone', text: string): boolean {
  return format === 'email' ? EMAIL_PATTERN.test(text) : isPhone(text.trim());
}
