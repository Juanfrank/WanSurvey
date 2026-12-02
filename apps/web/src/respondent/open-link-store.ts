/**
 * What the browser keeps of the open links it has started (`/o/$slug`): the token of the interview
 * under way, so coming back continues it (W6), and once it is sent only that it was answered.
 */
const PREFIX = 'wansurvey.open.';
export const openLinkKey = (slug: string) => `${PREFIX}${slug}`;
/** Kept instead of the token once the interview is sent: this browser answered, nothing to resume. */
export const OPEN_LINK_DONE = 'completed';

/**
 * The interview of `token` is over: the browser forgets its token (the survey's credential, which
 * would otherwise stay in storage for good) and keeps only that this open link was answered, so
 * coming back says so instead of starting another interview.
 */
export function forgetOpenLinkToken(token: string): void {
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k?.startsWith(PREFIX) && localStorage.getItem(k) === token)
        localStorage.setItem(k, OPEN_LINK_DONE);
    }
  } catch {
    // Without storage there is nothing kept.
  }
}
