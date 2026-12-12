import { twoStepRequired } from '@wansurvey/schema';
import type { AppConfig } from '../config.js';

/**
 * Proof of multi-factor authentication in a Microsoft sign-in (NIST SP 800-63B-4, AAL2), and who
 * must bring it (ENTRA_REQUIRE_MFA). Microsoft says what it did in the ID token: `amr` (the
 * methods used) holds `mfa` when a second factor was used, and `acrs` holds the Conditional Access
 * authentication contexts the sign-in satisfied, when the app asked for one (ENTRA_AUTH_CONTEXT,
 * through the `claims` parameter). Neither is there unless the directory asked for MFA: WanSurvey
 * cannot make Microsoft ask, only refuse a sign-in that did not.
 */

/** The `claims` request parameter that asks Microsoft for an authentication context. */
export function authContextClaims(context: string | undefined): string | null {
  return context
    ? JSON.stringify({ id_token: { acrs: { essential: true, value: context } } })
    : null;
}

/** Whether the claims prove MFA: `amr` holds `mfa`, or `acrs` holds the context asked for. */
export function mfaProven(
  claims: { amr?: unknown; acrs?: unknown },
  context: string | undefined,
): boolean {
  if (Array.isArray(claims.amr) && claims.amr.includes('mfa')) return true;
  if (!context) return false;
  // One context is a string in some tokens, several an array.
  const acrs = typeof claims.acrs === 'string' ? [claims.acrs] : claims.acrs;
  return Array.isArray(acrs) && acrs.includes(context);
}

/** Whether a person with these roles must bring proof of MFA to sign in with Microsoft. */
export function entraMfaRequired(
  policy: AppConfig['ENTRA_REQUIRE_MFA'],
  roles: readonly string[],
): boolean {
  // The same people as must enter a code with a password: owners and administrators, or all.
  return policy !== 'off' && twoStepRequired(roles, policy === 'all');
}
