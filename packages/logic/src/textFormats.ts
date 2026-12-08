/**
 * The checks of the `email` and `phone` text formats, shared by the engine, the case import and
 * the link builder so that they cannot drift apart.
 */

/** Linear: the labels of the domain cannot hold dots, so they cannot overlap. */
export const EMAIL_PATTERN = /^[^\s@]+@[^\s@.]+(?:\.[^\s@.]+)+$/;

export const PHONE_PATTERN = /^\+?[\d\s\-().]{6,20}$/;

/** Whether a text fits the given format (`email` or `phone`). */
export function matchesTextFormat(format: 'email' | 'phone', text: string): boolean {
  return (format === 'email' ? EMAIL_PATTERN : PHONE_PATTERN).test(text);
}
