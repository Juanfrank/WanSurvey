import type { CookieOptions, Request, Response } from 'express';
import type { AppConfig } from '../config.js';
import { rememberCredential } from './known-credentials.js';

export const SESSION_COOKIE = 'ws_sid';
export const CSRF_COOKIE = 'ws_csrf';
export const CSRF_HEADER = 'x-csrf-token';

/**
 * A cookie the request sent, as cookie-parser read it: text, or an object for a `j:` cookie.
 * Nothing when the parser did not run on this request (it is set up in `createApp`).
 */
export const requestCookie = (req: Request, name: string): unknown =>
  (req.cookies as Record<string, unknown> | undefined)?.[name];

/**
 * Sets the cookies of a new session. The session counts as accepted from now on (its requests
 * count against itself, not its address: `rememberCredential`).
 */
export function setSessionCookies(res: Response, config: AppConfig, sid: string, csrf: string) {
  rememberCredential(sid);
  const base: CookieOptions = {
    sameSite: 'lax',
    secure: config.NODE_ENV === 'production',
    path: '/',
    maxAge: config.SESSION_ABSOLUTE_HOURS * 3600_000,
  };
  res.cookie(SESSION_COOKIE, sid, { ...base, httpOnly: true });
  // Readable by the web app, which echoes it in the X-CSRF-Token header.
  res.cookie(CSRF_COOKIE, csrf, { ...base, httpOnly: false });
}

export function clearSessionCookies(res: Response) {
  res.clearCookie(SESSION_COOKIE, { path: '/' });
  res.clearCookie(CSRF_COOKIE, { path: '/' });
}
